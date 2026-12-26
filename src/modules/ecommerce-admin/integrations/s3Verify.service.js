/**
 * Server-side Amazon S3 connection verification using standard AWS SigV4 (Node crypto + fetch).
 * Checks: HeadBucket -> PutObject (temp probe) -> GetObject -> DeleteObject (cleanup).
 * Never logs or returns secret keys.
 */
const crypto = require('crypto');

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function encodeS3Path(key) {
  if (!key) return '/';
  return `/${key.split('/').map(encodeURIComponent).join('/')}`;
}

function signS3Request({ method, bucket, region, accessKeyId, secretAccessKey, key = '', body = '', contentType = '' }) {
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const canonicalUri = encodeS3Path(key);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body || '');

  const headers = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) headers['content-type'] = contentType;

  const sortedNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedNames.map((k) => `${k}:${String(headers[k]).trim()}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = getSigningKey(secretAccessKey, dateStamp, region, 's3');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const fetchHeaders = { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
  delete fetchHeaders.host;

  return {
    url: `https://${host}${canonicalUri}`,
    headers: fetchHeaders,
  };
}

async function s3Call(opts, timeoutMs = 10000) {
  const { url, headers } = signS3Request(opts);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: opts.method,
      headers,
      body: opts.method === 'PUT' ? opts.body : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = opts.method === 'HEAD' ? '' : await res.text().catch(() => '');
    return { status: res.status, headers: res.headers, text };
  } finally {
    clearTimeout(timer);
  }
}

function classifyS3Failure(step, status, headers, bodyText, configuredRegion) {
  const bucketRegion = headers?.get?.('x-amz-bucket-region');
  const codeMatch = String(bodyText || '').match(/<Code>([^<]+)<\/Code>/);
  const errorCode = codeMatch ? codeMatch[1] : '';

  if (status === 301 || errorCode === 'PermanentRedirect' || errorCode === 'AuthorizationHeaderMalformed' || (bucketRegion && bucketRegion !== configuredRegion)) {
    return {
      verified: false,
      error: true,
      code: 'INCORRECT_REGION',
      message: `Incorrect region${bucketRegion ? ` (bucket is in "${bucketRegion}", configured "${configuredRegion}")` : ''}.`,
    };
  }
  if (errorCode === 'InvalidAccessKeyId' || errorCode === 'SignatureDoesNotMatch' || errorCode === 'InvalidToken') {
    return {
      verified: false,
      error: true,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials: AWS Access Key ID or Secret Access Key was rejected.',
    };
  }
  if (status === 404 || errorCode === 'NoSuchBucket') {
    return {
      verified: false,
      error: true,
      code: 'BUCKET_NOT_FOUND',
      message: 'Bucket not found in the configured AWS region.',
    };
  }
  if (status === 403 || errorCode === 'AccessDenied') {
    return {
      verified: false,
      error: true,
      code: 'ACCESS_DENIED',
      message: `Access denied during ${step}. Check IAM credentials and bucket policy permissions.`,
    };
  }
  return {
    verified: false,
    error: true,
    code: 'CONNECTION_FAILED',
    message: `Connection failed during ${step} (HTTP ${status}${errorCode ? ` - ${errorCode}` : ''}).`,
  };
}

async function verifyS3Connection({ bucket, region, accessKeyId, secretAccessKey }) {
  const cleanBucket = String(bucket || '').trim();
  const cleanRegion = String(region || '').trim();
  const cleanAccessKey = String(accessKeyId || '').trim();
  const cleanSecret = String(secretAccessKey || '').trim();

  if (!cleanBucket || !cleanRegion || !cleanAccessKey || !cleanSecret) {
    return {
      verified: false,
      error: true,
      code: 'INVALID_CREDENTIALS',
      message: 'Bucket, Region, Access Key ID, and Secret Access Key are required for verification.',
    };
  }

  const probeKey = `_hopkid_healthcheck/${crypto.randomUUID()}.txt`;
  const probeBody = `hopkid-s3-check-${Date.now()}`;
  let uploaded = false;

  try {
    // 1. HeadBucket
    const head = await s3Call({ method: 'HEAD', bucket: cleanBucket, region: cleanRegion, accessKeyId: cleanAccessKey, secretAccessKey: cleanSecret });
    if (head.status !== 200) {
      return classifyS3Failure('HeadBucket', head.status, head.headers, head.text, cleanRegion);
    }

    // 2. PutObject (upload permission)
    const put = await s3Call({
      method: 'PUT',
      bucket: cleanBucket,
      region: cleanRegion,
      accessKeyId: cleanAccessKey,
      secretAccessKey: cleanSecret,
      key: probeKey,
      body: probeBody,
      contentType: 'text/plain',
    });
    if (put.status < 200 || put.status >= 300) {
      return classifyS3Failure('PutObject (upload)', put.status, put.headers, put.text, cleanRegion);
    }
    uploaded = true;

    // 3. GetObject (read permission)
    const get = await s3Call({
      method: 'GET',
      bucket: cleanBucket,
      region: cleanRegion,
      accessKeyId: cleanAccessKey,
      secretAccessKey: cleanSecret,
      key: probeKey,
    });
    if (get.status < 200 || get.status >= 300 || get.text !== probeBody) {
      return classifyS3Failure('GetObject (read)', get.status, get.headers, get.text, cleanRegion);
    }

    // 4. DeleteObject (cleanup)
    const del = await s3Call({
      method: 'DELETE',
      bucket: cleanBucket,
      region: cleanRegion,
      accessKeyId: cleanAccessKey,
      secretAccessKey: cleanSecret,
      key: probeKey,
    });
    uploaded = false;
    if (del.status !== 204 && (del.status < 200 || del.status >= 300)) {
      return classifyS3Failure('DeleteObject (cleanup)', del.status, del.headers, del.text, cleanRegion);
    }

    return {
      verified: true,
      error: false,
      code: 'CONNECTED',
      message: `Connected to Amazon S3 bucket "${cleanBucket}" (${cleanRegion}). Verified HeadBucket, upload, read, and delete permissions.`,
    };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      verified: false,
      error: true,
      code: 'CONNECTION_FAILED',
      message: isTimeout
        ? 'Connection failed: Amazon S3 request timed out.'
        : `Connection failed: ${err?.message || 'Unable to reach Amazon S3.'}`,
    };
  } finally {
    if (uploaded) {
      // Best-effort cleanup if GetObject failed after upload succeeded
      await s3Call({
        method: 'DELETE',
        bucket: cleanBucket,
        region: cleanRegion,
        accessKeyId: cleanAccessKey,
        secretAccessKey: cleanSecret,
        key: probeKey,
      }).catch(() => {});
    }
  }
}

module.exports = { verifyS3Connection };
