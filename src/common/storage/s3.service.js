/**
 * Reusable Amazon S3 storage service powered by AWS SDK for JavaScript v3.
 * Uses `@aws-sdk/client-s3`, `@aws-sdk/lib-storage`, and `@aws-sdk/s3-request-presigner`.
 *
 * Credentials are stored encrypted at rest in `CrmSetting` (`integrations.aws_s3`) via `secretBox`
 * (AES-256-GCM), falling back to environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
 * `AWS_REGION`, `AWS_S3_BUCKET`, `AWS_S3_ENDPOINT`, `AWS_S3_CDN_BASE_URL`, `AWS_S3_BASE_PATH`).
 * Never logs or returns raw AWS secret keys.
 */
const crypto = require('crypto');
const path = require('path');
const {
  S3Client,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { crm } = require('../../database');
const { logger } = require('../logging');
const { encrypt, decrypt, mask } = require('../security/secretBox');
const { ApiError, badRequest } = require('../http/errors');

const SETTING_KEY = 'integrations.aws_s3';
const DEFAULT_REGION = 'ap-south-1';
const DEFAULT_BASE_PATH = 'hopkid';
const DEFAULT_TIMEOUT = 15000;
const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const ALLOWED_MODULES = new Set([
  'crm/products',
  'crm/categories',
  'crm/brands',
  'crm/purchases',
  'crm/sales',
  'crm/suppliers',
  'crm/customers',
  'crm/employees',
  'crm/stock-management',
  'ecommerce/banners',
  'ecommerce/categories',
  'ecommerce/products',
  'uploads',
]);

const ALLOWED_MIME_PREFIXES = [
  'image/',
  'application/pdf',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.',
  'text/csv',
  'text/plain',
];

function clampTimeout(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT;
  return Math.max(3000, Math.min(30000, Math.round(n)));
}

function sanitizeBasePath(raw) {
  const cleaned = String(raw ?? DEFAULT_BASE_PATH)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.{2,}/g, '')
    .replace(/[^a-zA-Z0-9/_-]/g, '');
  return cleaned || DEFAULT_BASE_PATH;
}

function sanitizeFilename(raw) {
  const base = path.basename(String(raw || 'file')).toLowerCase();
  const ext = path.extname(base).replace(/[^a-z0-9.]/g, '').slice(0, 12);
  const nameOnly = base
    .slice(0, ext ? base.length - ext.length : base.length)
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'file';
  return `${nameOnly}${ext}`;
}

function sanitizeModule(raw) {
  const mod = String(raw || 'uploads').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  return ALLOWED_MODULES.has(mod) ? mod : 'uploads';
}

function validateObjectKey(rawKey) {
  const key = String(rawKey || '').trim().replace(/^\/+/, '');
  if (!key || key.includes('..') || key.includes('\\')) {
    throw badRequest('Invalid S3 object key.');
  }
  return key;
}

function maskPlain(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return `••••${s.length > 8 ? s.slice(-4) : ''}`;
}

function cleanOptionalUrl(raw) {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\/[^\s/]+/i.test(s)) {
    throw badRequest('Please enter a valid http(s) URL.');
  }
  return s;
}

async function readSetting() {
  try {
    const row = await crm.crmSetting.findUnique({ where: { key: SETTING_KEY } });
    return row?.value && typeof row.value === 'object' ? row.value : {};
  } catch {
    return {};
  }
}

async function writeSetting(value) {
  await crm.crmSetting.upsert({
    where: { key: SETTING_KEY },
    create: { key: SETTING_KEY, value },
    update: { value },
  });
}

async function resolveRuntimeConfig() {
  const stored = await readSetting();
  const savedAccessKey = stored.accessKeyIdEncrypted ? decrypt(stored.accessKeyIdEncrypted) : null;
  const savedSecretKey = stored.secretAccessKeyEncrypted ? decrypt(stored.secretAccessKeyEncrypted) : null;
  const envAccessKey = String(process.env.AWS_ACCESS_KEY_ID || '').trim() || null;
  const envSecretKey = String(process.env.AWS_SECRET_ACCESS_KEY || '').trim() || null;

  const accessKeyId = savedAccessKey || envAccessKey || '';
  const secretAccessKey = savedSecretKey || envSecretKey || '';
  const region = String(stored.region || process.env.AWS_REGION || DEFAULT_REGION).trim() || DEFAULT_REGION;
  const bucket = String(stored.bucket || process.env.AWS_S3_BUCKET || '').trim();
  const endpoint = String(stored.endpoint || process.env.AWS_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const cdnBaseUrl = String(stored.cdnBaseUrl || process.env.AWS_S3_CDN_BASE_URL || '').trim().replace(/\/+$/, '');
  const basePath = sanitizeBasePath(stored.basePath ?? process.env.AWS_S3_BASE_PATH ?? DEFAULT_BASE_PATH);
  const timeoutMs = clampTimeout(stored.timeoutMs ?? DEFAULT_TIMEOUT);
  const explicitlyDisabled = stored.enabled === false;
  const source = (savedAccessKey || savedSecretKey) ? 'settings' : (envAccessKey || envSecretKey) ? 'env' : 'none';
  const hasCredentials = Boolean(accessKeyId && secretAccessKey);
  const enabled = !explicitlyDisabled && Boolean(bucket);

  return {
    stored,
    accessKeyId,
    secretAccessKey,
    region,
    bucket,
    endpoint,
    cdnBaseUrl,
    basePath,
    timeoutMs,
    explicitlyDisabled,
    source,
    hasCredentials,
    enabled,
  };
}

function buildClient(runtime) {
  const opts = {
    region: runtime.region,
    maxAttempts: 2,
    requestHandler: undefined,
  };
  if (runtime.accessKeyId && runtime.secretAccessKey) {
    opts.credentials = {
      accessKeyId: runtime.accessKeyId,
      secretAccessKey: runtime.secretAccessKey,
    };
  }
  if (runtime.endpoint) {
    opts.endpoint = runtime.endpoint;
    opts.forcePathStyle = true;
  }
  return new S3Client(opts);
}

function toPublicConfig(stored, runtime) {
  const accessKeyMasked =
    (stored.accessKeyIdEncrypted ? mask(stored.accessKeyIdEncrypted) : null) ||
    maskPlain(process.env.AWS_ACCESS_KEY_ID);
  const secretMasked =
    (stored.secretAccessKeyEncrypted ? mask(stored.secretAccessKeyEncrypted) : null) ||
    maskPlain(process.env.AWS_SECRET_ACCESS_KEY);

  let connectionStatus = 'NOT_CONNECTED';
  if (runtime.explicitlyDisabled) {
    connectionStatus = 'DISABLED';
  } else if (!runtime.bucket || !runtime.region || !runtime.hasCredentials) {
    connectionStatus = 'CONFIGURATION_ERROR';
  } else if (stored.connectionStatus === 'CONNECTED' || stored.lastSuccessAt) {
    connectionStatus = 'CONNECTED';
  } else if (stored.connectionStatus === 'CONFIGURATION_ERROR' || stored.connectionStatus === 'ERROR') {
    connectionStatus = 'CONFIGURATION_ERROR';
  }

  return {
    provider: 'Amazon S3',
    category: 'Cloud Storage',
    region: runtime.region,
    bucket: runtime.bucket,
    endpoint: runtime.endpoint,
    cdnBaseUrl: runtime.cdnBaseUrl,
    basePath: runtime.basePath,
    timeoutMs: runtime.timeoutMs,
    enabled: !runtime.explicitlyDisabled && stored.enabled !== undefined ? Boolean(stored.enabled) : Boolean(runtime.bucket && runtime.hasCredentials),
    hasAccessKeyId: Boolean(accessKeyMasked),
    accessKeyIdMasked: accessKeyMasked,
    hasSecretAccessKey: Boolean(secretMasked),
    secretAccessKeyMasked: secretMasked,
    source: runtime.source,
    connectionStatus,
    lastSuccessAt: stored.lastSuccessAt || null,
    lastTestAt: stored.lastTestAt || null,
    lastErrorAt: stored.lastErrorAt || null,
    lastError: stored.lastError || null,
    lastErrorCode: stored.lastErrorCode || null,
    successCount: Number(stored.successCount || 0),
    failureCount: Number(stored.failureCount || 0),
  };
}

async function recordTelemetry({ ok, status = null, errorCode = null, errorMessage = null }) {
  try {
    const existing = await readSetting();
    const now = new Date().toISOString();
    const next = {
      ...existing,
      lastTestAt: now,
      ...(ok
        ? {
            lastSuccessAt: now,
            connectionStatus: 'CONNECTED',
            lastError: null,
            lastErrorCode: null,
            successCount: Number(existing.successCount || 0) + 1,
          }
        : {
            lastErrorAt: now,
            connectionStatus: status || 'CONFIGURATION_ERROR',
            lastErrorCode: errorCode || 'CONNECTION_FAILED',
            lastError: errorMessage ? String(errorMessage).slice(0, 240) : 'Connection test failed.',
            failureCount: Number(existing.failureCount || 0) + 1,
          }),
    };
    await writeSetting(next);
  } catch {
    // Telemetry failure must never break the response
  }
}

function classifyAwsError(err, step, configuredRegion) {
  const code = String(err?.name || err?.Code || err?.code || '').trim();
  const httpStatus = err?.$metadata?.httpStatusCode || 0;
  const bucketRegion = err?.$response?.headers?.['x-amz-bucket-region'];

  if (
    code === 'InvalidAccessKeyId' ||
    code === 'SignatureDoesNotMatch' ||
    code === 'InvalidToken' ||
    code === 'UnrecognizedClientException'
  ) {
    return {
      status: 502,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials: AWS Access Key ID or Secret Access Key was rejected.',
    };
  }
  if (
    code === 'PermanentRedirect' ||
    code === 'AuthorizationHeaderMalformed' ||
    httpStatus === 301 ||
    (bucketRegion && bucketRegion !== configuredRegion)
  ) {
    return {
      status: 502,
      code: 'INVALID_REGION',
      message: `Invalid region${bucketRegion ? ` (bucket is in "${bucketRegion}", configured "${configuredRegion}")` : ''}.`,
    };
  }
  if (code === 'NoSuchBucket' || code === 'NotFound' || httpStatus === 404) {
    return {
      status: 502,
      code: 'BUCKET_NOT_FOUND',
      message: 'Bucket not found in the configured AWS region.',
    };
  }
  if (code === 'AccessDenied' || code === 'Forbidden' || httpStatus === 403) {
    return {
      status: 502,
      code: 'ACCESS_DENIED',
      message: `Access denied during ${step}. Verify IAM permissions for this S3 bucket.`,
    };
  }
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'TimeoutError', 'NetworkingError'].includes(code)) {
    return {
      status: 504,
      code: 'NETWORK_FAILURE',
      message: 'Network failure: Unable to reach Amazon S3 endpoint.',
    };
  }
  return {
    status: 502,
    code: code || 'CONNECTION_FAILED',
    message: `S3 error during ${step}: ${err?.message || 'Unknown error'}`,
  };
}

function buildPublicUrl(runtime, key) {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  if (runtime.cdnBaseUrl) return `${runtime.cdnBaseUrl}/${encodedKey}`;
  if (runtime.endpoint) return `${runtime.endpoint}/${encodeURIComponent(runtime.bucket)}/${encodedKey}`;
  return `https://${runtime.bucket}.s3.${runtime.region}.amazonaws.com/${encodedKey}`;
}

function generateObjectKey(runtime, moduleName, originalFilename) {
  const mod = sanitizeModule(moduleName);
  const safeName = sanitizeFilename(originalFilename);
  return `${runtime.basePath}/${mod}/${crypto.randomUUID()}-${safeName}`;
}

async function getS3ConfigPublic() {
  const runtime = await resolveRuntimeConfig();
  return toPublicConfig(runtime.stored, runtime);
}

async function saveS3Config(body = {}) {
  const existing = await readSetting();
  const next = { ...existing };

  if (body.region !== undefined) {
    const r = String(body.region || DEFAULT_REGION).trim();
    if (!r || !/^[a-z0-9-]{2,32}$/i.test(r)) {
      throw badRequest('Please enter a valid AWS Region (e.g. ap-south-1).');
    }
    next.region = r.toLowerCase();
  } else if (!next.region) {
    next.region = DEFAULT_REGION;
  }

  if (body.bucket !== undefined) {
    const b = String(body.bucket || '').trim().toLowerCase();
    if (b && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b)) {
      throw badRequest('Please enter a valid S3 bucket name.');
    }
    next.bucket = b;
  }

  if (body.endpoint !== undefined) {
    next.endpoint = cleanOptionalUrl(body.endpoint);
  }
  if (body.cdnBaseUrl !== undefined) {
    next.cdnBaseUrl = cleanOptionalUrl(body.cdnBaseUrl);
  }
  if (body.basePath !== undefined) {
    next.basePath = sanitizeBasePath(body.basePath);
  } else if (!next.basePath) {
    next.basePath = DEFAULT_BASE_PATH;
  }
  if (body.timeoutMs !== undefined) {
    next.timeoutMs = clampTimeout(body.timeoutMs);
  } else if (!next.timeoutMs) {
    next.timeoutMs = DEFAULT_TIMEOUT;
  }

  const settingAccessKey = typeof body.accessKeyId === 'string' && body.accessKeyId.trim().length > 0;
  const settingSecretKey = typeof body.secretAccessKey === 'string' && body.secretAccessKey.trim().length > 0;

  if (settingAccessKey) {
    next.accessKeyIdEncrypted = encrypt(body.accessKeyId.trim());
    next.connectionStatus = 'NOT_CONNECTED';
    next.lastError = null;
    next.lastErrorCode = null;
  }
  if (settingSecretKey) {
    next.secretAccessKeyEncrypted = encrypt(body.secretAccessKey.trim());
    next.connectionStatus = 'NOT_CONNECTED';
    next.lastError = null;
    next.lastErrorCode = null;
  }

  if (body.enabled !== undefined) {
    next.enabled = Boolean(body.enabled);
  } else if (next.enabled === undefined) {
    next.enabled = Boolean(next.bucket);
  }

  next.updatedAt = new Date().toISOString();
  await writeSetting(next);
  const runtime = await resolveRuntimeConfig();
  return toPublicConfig(next, runtime);
}

async function testS3Connection({ requestId = null } = {}) {
  const runtime = await resolveRuntimeConfig();
  if (!runtime.bucket || !runtime.region) {
    throw badRequest('Configuration missing: Please enter and save S3 Bucket Name and AWS Region before testing.');
  }
  if (!runtime.hasCredentials) {
    throw badRequest('Configuration missing: Please enter and save both AWS Access Key ID and Secret Access Key before testing.');
  }

  const client = buildClient(runtime);
  const probeKey = `${runtime.basePath}/_healthcheck/${crypto.randomUUID()}.txt`;
  const probeBody = Buffer.from(`hopkid-s3-check-${Date.now()}`, 'utf8');
  let uploaded = false;

  logger.info('Amazon S3 connection test initiated', {
    category: 'S3_INTEGRATION',
    requestId,
    bucket: runtime.bucket,
    region: runtime.region,
  });

  try {
    // 1. HeadBucket
    try {
      await client.send(new HeadBucketCommand({ Bucket: runtime.bucket }));
    } catch (err) {
      const info = classifyAwsError(err, 'HeadBucket', runtime.region);
      await recordTelemetry({ ok: false, status: 'CONFIGURATION_ERROR', errorCode: info.code, errorMessage: info.message });
      logger.warn('Amazon S3 HeadBucket failed', { category: 'S3_INTEGRATION', requestId, code: info.code });
      const config = await getS3ConfigPublic();
      throw new ApiError(info.status, info.message, { code: info.code, config });
    }

    // 2. PutObject (upload permission)
    try {
      await client.send(new PutObjectCommand({
        Bucket: runtime.bucket,
        Key: probeKey,
        Body: probeBody,
        ContentType: 'text/plain',
      }));
      uploaded = true;
    } catch (err) {
      const info = classifyAwsError(err, 'PutObject (upload)', runtime.region);
      await recordTelemetry({ ok: false, status: 'CONFIGURATION_ERROR', errorCode: info.code, errorMessage: info.message });
      logger.warn('Amazon S3 PutObject probe failed', { category: 'S3_INTEGRATION', requestId, code: info.code });
      const config = await getS3ConfigPublic();
      throw new ApiError(info.status, info.message, { code: info.code, config });
    }

    // 3. GetObject (read permission)
    try {
      const got = await client.send(new GetObjectCommand({ Bucket: runtime.bucket, Key: probeKey }));
      const text = await got.Body.transformToString();
      if (text !== probeBody.toString('utf8')) {
        throw new Error('Probe object content mismatch.');
      }
    } catch (err) {
      const info = classifyAwsError(err, 'GetObject (read)', runtime.region);
      await recordTelemetry({ ok: false, status: 'CONFIGURATION_ERROR', errorCode: info.code, errorMessage: info.message });
      logger.warn('Amazon S3 GetObject probe failed', { category: 'S3_INTEGRATION', requestId, code: info.code });
      const config = await getS3ConfigPublic();
      throw new ApiError(info.status, info.message, { code: info.code, config });
    }

    // 4. DeleteObject (cleanup)
    try {
      await client.send(new DeleteObjectCommand({ Bucket: runtime.bucket, Key: probeKey }));
      uploaded = false;
    } catch (err) {
      const info = classifyAwsError(err, 'DeleteObject (cleanup)', runtime.region);
      await recordTelemetry({ ok: false, status: 'CONFIGURATION_ERROR', errorCode: info.code, errorMessage: info.message });
      logger.warn('Amazon S3 DeleteObject probe failed', { category: 'S3_INTEGRATION', requestId, code: info.code });
      const config = await getS3ConfigPublic();
      throw new ApiError(info.status, info.message, { code: info.code, config });
    }

    await recordTelemetry({ ok: true });
    const config = await getS3ConfigPublic();
    logger.info('Amazon S3 connection test succeeded', {
      category: 'S3_INTEGRATION',
      requestId,
      bucket: runtime.bucket,
      region: runtime.region,
    });
    return {
      success: true,
      message: `Connected to Amazon S3 bucket "${runtime.bucket}" (${runtime.region}). Verified HeadBucket, upload, read, and delete permissions.`,
      config,
    };
  } finally {
    if (uploaded) {
      await client.send(new DeleteObjectCommand({ Bucket: runtime.bucket, Key: probeKey })).catch(() => {});
    }
  }
}

async function uploadFile({
  buffer,
  fileName,
  contentType = 'application/octet-stream',
  module: moduleName = 'uploads',
  access = 'public',
  requestId = null,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw badRequest('File buffer is empty.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw badRequest(`File exceeds maximum allowed size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`);
  }
  const mime = String(contentType || 'application/octet-stream').toLowerCase();
  const mimeAllowed = ALLOWED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
  if (!mimeAllowed) {
    throw badRequest(`Unsupported file type: ${mime}`);
  }

  const runtime = await resolveRuntimeConfig();
  if (!runtime.enabled || !runtime.bucket) {
    throw new ApiError(503, 'Amazon S3 integration is disabled or not configured.');
  }

  const client = buildClient(runtime);
  const key = generateObjectKey(runtime, moduleName, fileName);
  const isPrivate = String(access).toLowerCase() === 'private';

  logger.info('Amazon S3 upload initiated', {
    category: 'S3_UPLOAD',
    requestId,
    module: sanitizeModule(moduleName),
    size: buffer.length,
    isPrivate,
  });

  try {
    let eTag = null;
    if (buffer.length >= MULTIPART_THRESHOLD_BYTES) {
      const upload = new Upload({
        client,
        params: {
          Bucket: runtime.bucket,
          Key: key,
          Body: buffer,
          ContentType: mime,
          CacheControl: isPrivate ? 'private, max-age=0' : 'public, max-age=31536000, immutable',
        },
      });
      const result = await upload.done();
      eTag = result?.ETag || null;
    } else {
      const result = await client.send(new PutObjectCommand({
        Bucket: runtime.bucket,
        Key: key,
        Body: buffer,
        ContentType: mime,
        CacheControl: isPrivate ? 'private, max-age=0' : 'public, max-age=31536000, immutable',
      }));
      eTag = result?.ETag || null;
    }

    const url = isPrivate ? null : buildPublicUrl(runtime, key);
    logger.info('Amazon S3 upload succeeded', {
      category: 'S3_UPLOAD',
      requestId,
      key,
      size: buffer.length,
      isPrivate,
    });
    return {
      provider: 'aws_s3',
      key,
      bucket: runtime.bucket,
      region: runtime.region,
      url,
      isPrivate,
      size: buffer.length,
      contentType: mime,
      fileName: sanitizeFilename(fileName),
      eTag,
    };
  } catch (err) {
    const info = classifyAwsError(err, 'PutObject', runtime.region);
    logger.error('Amazon S3 upload failed', { category: 'S3_UPLOAD', requestId, code: info.code });
    throw new ApiError(info.status, info.message, { code: info.code });
  }
}

async function getObjectMetadata(rawKey, { requestId = null } = {}) {
  const key = validateObjectKey(rawKey);
  const runtime = await resolveRuntimeConfig();
  if (!runtime.bucket) {
    throw new ApiError(503, 'Amazon S3 bucket is not configured.');
  }
  const client = buildClient(runtime);
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: runtime.bucket, Key: key }));
    return {
      key,
      bucket: runtime.bucket,
      contentType: head.ContentType || null,
      contentLength: head.ContentLength ?? null,
      eTag: head.ETag || null,
      lastModified: head.LastModified ? head.LastModified.toISOString() : null,
      cacheControl: head.CacheControl || null,
    };
  } catch (err) {
    const info = classifyAwsError(err, 'HeadObject', runtime.region);
    logger.warn('Amazon S3 metadata lookup failed', { category: 'S3_INTEGRATION', requestId, code: info.code });
    throw new ApiError(info.status, info.message, { code: info.code });
  }
}

async function getSignedDownloadUrl(rawKey, expiresIn = 300) {
  const key = validateObjectKey(rawKey);
  const runtime = await resolveRuntimeConfig();
  if (!runtime.bucket) {
    throw new ApiError(503, 'Amazon S3 bucket is not configured.');
  }
  const ttl = Math.max(60, Math.min(3600, Number(expiresIn) || 300));
  const client = buildClient(runtime);
  const command = new GetObjectCommand({ Bucket: runtime.bucket, Key: key });
  const url = await getSignedUrl(client, command, { expiresIn: ttl });
  return { key, url, expiresIn: ttl };
}

async function deleteFile(rawKey, { requestId = null } = {}) {
  const key = validateObjectKey(rawKey);
  const runtime = await resolveRuntimeConfig();
  if (!runtime.bucket) {
    throw new ApiError(503, 'Amazon S3 bucket is not configured.');
  }
  const client = buildClient(runtime);
  try {
    await client.send(new DeleteObjectCommand({ Bucket: runtime.bucket, Key: key }));
    logger.info('Amazon S3 object deleted', { category: 'S3_DELETE', requestId, key });
    return { deleted: true, key };
  } catch (err) {
    const info = classifyAwsError(err, 'DeleteObject', runtime.region);
    logger.error('Amazon S3 delete failed', { category: 'S3_DELETE', requestId, code: info.code });
    throw new ApiError(info.status, info.message, { code: info.code });
  }
}

async function revealS3Secret(field = 'secretAccessKey') {
  const key = field === 'accessKeyId' ? 'accessKeyId' : 'secretAccessKey';
  const runtime = await resolveS3Runtime();
  const value = runtime[key];
  if (!value) {
    throw badRequest(
      key === 'accessKeyId'
        ? 'No AWS Access Key ID is configured.'
        : 'No AWS Secret Access Key is configured.'
    );
  }
  return { value, field: key, source: runtime.source };
}

module.exports = {
  SETTING_KEY,
  ALLOWED_MODULES,
  getS3ConfigPublic,
  saveS3Config,
  testS3Connection,
  revealS3Secret,
  uploadFile,
  getObjectMetadata,
  getSignedDownloadUrl,
  deleteFile,
  generateObjectKey,
  sanitizeFilename,
};
