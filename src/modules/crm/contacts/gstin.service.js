/**
 * Reusable GSTIN lookup service backed by GSTINAPI.in.
 * Reads configuration from CRM Settings (`CrmSetting` key: `integrations.gstinapi`) with
 * AES-256-GCM encrypted API key storage via `secretBox`, falling back to environment variables.
 * Never hardcodes or logs API keys or credentials.
 */
const { crm } = require('../../../database');
const { logger } = require('../../../common/logging');
const { encrypt, decrypt, mask } = require('../../../common/security/secretBox');
const { ApiError, badRequest, notFound } = require('../../../common/http/errors');

const SETTING_KEY = 'integrations.gstinapi';
const SAMPLE_GSTIN = '00AAAAA0000A1ZT';
const DEFAULT_BASE_URL = 'https://www.gstinapi.in';
const DEFAULT_TIMEOUT = 15000;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

const GST_STATE_CODES = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

function cleanGstin(raw) {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) throw badRequest('Please enter a GSTIN.');
  if (!GSTIN_RE.test(value)) {
    throw badRequest('Invalid GSTIN format. Expected 15-character GSTIN (e.g. 33AAACC1206D1ZN).');
  }
  return value;
}

function buildAddress(data) {
  if (typeof data.address === 'string' && data.address.trim()) return data.address.trim();
  const addr = data.pradr?.addr || data.principal_address || null;
  if (!addr || typeof addr !== 'object') return '';
  return [addr.bno, addr.flno, addr.bnm, addr.st, addr.loc, addr.dst, addr.stcd]
    .map((x) => (x === null || x === undefined ? '' : String(x).trim()))
    .filter(Boolean)
    .join(', ');
}

function normalizeProviderResponse(gstin, payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload || {};
  const addr = data.pradr?.addr && typeof data.pradr.addr === 'object' ? data.pradr.addr : {};

  const stateCode = String(data.state_code || gstin.slice(0, 2) || '').trim();
  const stateName = String(
    data.state || addr.stcd || GST_STATE_CODES[stateCode] || ''
  ).trim();
  const status = String(data.status || data.sts || 'Unknown').trim();
  const isActive = status.toLowerCase() === 'active';

  return {
    gstin: String(data.gstin || payload?.gstin || gstin).trim().toUpperCase(),
    legalName: String(data.legal_name || data.lgnm || '').trim(),
    tradeName: String(data.trade_name || data.tradeNam || '').trim(),
    businessType: String(data.taxpayer_type || data.constitution_of_business || data.ctb || '').trim(),
    registrationStatus: status,
    isActive,
    registrationDate: String(data.registration_date || data.rgdt || '').trim(),
    address: buildAddress(data),
    city: String(data.city || addr.loc || '').trim(),
    district: String(data.district || addr.dst || '').trim(),
    state: stateName,
    stateCode,
    pincode: String(data.pincode || addr.pncd || '').trim(),
  };
}

function clampTimeout(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT;
  return Math.max(3000, Math.min(30000, Math.round(n)));
}

async function readStoredRow() {
  try {
    const row = await crm.crmSetting.findUnique({ where: { key: SETTING_KEY } });
    return row?.value && typeof row.value === 'object' ? row.value : {};
  } catch {
    return {};
  }
}

async function resolveRuntimeConfig() {
  const stored = await readStoredRow();
  const savedKey = stored.apiKeyEncrypted ? decrypt(stored.apiKeyEncrypted) : null;
  const envKey = String(process.env.GST_API_KEY || '').trim() || null;

  const baseUrl = String(
    stored.baseUrl || process.env.GST_API_BASE_URL || DEFAULT_BASE_URL
  ).trim().replace(/\/+$/, '');
  const timeoutMs = clampTimeout(stored.timeoutMs ?? process.env.GST_API_TIMEOUT ?? DEFAULT_TIMEOUT);
  const apiKey = savedKey || envKey || '';
  const source = savedKey ? 'settings' : envKey ? 'env' : 'none';
  // Distinguish "explicitly disabled" from "configuration missing" (not set up yet).
  const explicitlyDisabled = stored.enabled === false;
  const enabled = !explicitlyDisabled;

  return { stored, baseUrl, timeoutMs, apiKey, source, enabled, explicitlyDisabled };
}

function toPublicConfig(stored, { baseUrl, timeoutMs, source, enabled, explicitlyDisabled }) {
  const maskedFromDb = stored.apiKeyEncrypted ? mask(stored.apiKeyEncrypted) : null;
  const envKey = String(process.env.GST_API_KEY || '').trim();
  const maskedFromEnv = envKey ? `••••${envKey.length > 8 ? envKey.slice(-4) : ''}` : null;
  const apiKeyMasked = maskedFromDb || maskedFromEnv || null;
  const hasApiKey = Boolean(apiKeyMasked);

  let connectionStatus = 'CONFIGURATION_MISSING';
  if (explicitlyDisabled) {
    connectionStatus = 'DISABLED';
  } else if (!hasApiKey) {
    connectionStatus = 'CONFIGURATION_MISSING';
  } else if (stored.connectionStatus === 'AUTH_FAILED') {
    connectionStatus = 'AUTH_FAILED';
  } else if (stored.connectionStatus === 'PROVIDER_UNAVAILABLE' || stored.connectionStatus === 'ERROR') {
    connectionStatus = 'PROVIDER_UNAVAILABLE';
  } else if (stored.connectionStatus === 'CONNECTED' || stored.lastSuccessAt) {
    connectionStatus = 'CONNECTED';
  }

  return {
    provider: 'GSTINAPI.in',
    category: 'GST Verification',
    baseUrl,
    timeoutMs,
    enabled,
    hasApiKey,
    apiKeyMasked,
    source,
    connectionStatus,
    lastSuccessAt: stored.lastSuccessAt || null,
    lastTestAt: stored.lastTestAt || null,
    lastLookupAt: stored.lastLookupAt || null,
    lastErrorAt: stored.lastErrorAt || null,
    lastError: stored.lastError || null,
    successCount: Number(stored.successCount || 0),
    failureCount: Number(stored.failureCount || 0),
  };
}

async function getGstIntegrationConfigPublic() {
  const runtime = await resolveRuntimeConfig();
  return toPublicConfig(runtime.stored, runtime);
}

async function saveGstIntegrationConfig(body = {}) {
  const existing = await readStoredRow();
  const next = { ...existing };

  if (body.baseUrl !== undefined) {
    const cleaned = String(body.baseUrl || '').trim().replace(/\/+$/, '');
    if (!cleaned || !/^https?:\/\/[^\s/]+/i.test(cleaned)) {
      throw badRequest('Please enter a valid API Base URL (e.g. https://www.gstinapi.in).');
    }
    next.baseUrl = cleaned;
  } else if (!next.baseUrl) {
    next.baseUrl = DEFAULT_BASE_URL;
  }

  if (body.timeoutMs !== undefined) {
    next.timeoutMs = clampTimeout(body.timeoutMs);
  } else if (!next.timeoutMs) {
    next.timeoutMs = DEFAULT_TIMEOUT;
  }

  const settingNewKey = typeof body.apiKey === 'string' && body.apiKey.trim().length > 0;
  if (settingNewKey) {
    next.apiKeyEncrypted = encrypt(body.apiKey.trim());
    next.connectionStatus = 'NOT_TESTED';
    next.lastError = null;
  }

  if (body.enabled !== undefined) {
    next.enabled = Boolean(body.enabled);
  } else if (next.enabled === undefined) {
    next.enabled = Boolean(settingNewKey || next.apiKeyEncrypted || String(process.env.GST_API_KEY || '').trim());
  }

  next.updatedAt = new Date().toISOString();

  await crm.crmSetting.upsert({
    where: { key: SETTING_KEY },
    create: { key: SETTING_KEY, value: next },
    update: { value: next },
  });

  const runtime = await resolveRuntimeConfig();
  return toPublicConfig(next, runtime);
}

async function recordTelemetry({ ok, status = null, errorMessage = null, isTest = false }) {
  try {
    const existing = await readStoredRow();
    const now = new Date().toISOString();
    const next = {
      ...existing,
      ...(isTest ? { lastTestAt: now } : { lastLookupAt: now }),
      ...(ok
        ? {
            lastSuccessAt: now,
            connectionStatus: 'CONNECTED',
            lastError: null,
            successCount: Number(existing.successCount || 0) + 1,
          }
        : {
            lastErrorAt: now,
            connectionStatus: status || 'PROVIDER_UNAVAILABLE',
            lastError: errorMessage ? String(errorMessage).slice(0, 240) : 'Connection failed.',
            failureCount: Number(existing.failureCount || 0) + 1,
          }),
    };
    await crm.crmSetting.upsert({
      where: { key: SETTING_KEY },
      create: { key: SETTING_KEY, value: next },
      update: { value: next },
    });
  } catch {
    // Telemetry failure must never break the lookup/test response
  }
}

async function executeProviderCall(gstin, runtime, { requestId = null, isTest = false } = {}) {
  const url = `${runtime.baseUrl}/v1/gstin/${encodeURIComponent(gstin)}`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);

  logger.info(isTest ? 'GSTINAPI connection test initiated' : 'GSTIN lookup initiated', {
    category: 'GST_LOOKUP',
    requestId,
    gstin,
    isTest,
  });

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'x-api-key': runtime.apiKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const durationMs = Date.now() - startedAt;
    const body = await res.json().catch(() => null);

    logger.info('GSTIN lookup response received', {
      category: 'GST_LOOKUP',
      requestId,
      gstin,
      isTest,
      providerStatus: res.status,
      durationMs,
      success: res.ok && body?.success !== false,
    });

    if (res.status === 401 || res.status === 403) {
      await recordTelemetry({ ok: false, status: 'AUTH_FAILED', errorMessage: 'Authentication failed (invalid API key).', isTest });
      throw new ApiError(502, 'Authentication failed: Invalid GSTINAPI.in API key. Please update it in Settings → Integrations.');
    }
    if (res.status === 404) {
      await recordTelemetry({ ok: false, status: 'CONNECTED', errorMessage: 'GSTIN not found.', isTest });
      throw notFound(`GSTIN "${gstin}" was not found.`);
    }
    if (res.status === 429) {
      await recordTelemetry({ ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: 'Rate limit reached.', isTest });
      throw new ApiError(429, 'GST verification rate limit reached. Please try again shortly.');
    }
    if (!res.ok) {
      await recordTelemetry({ ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: `Provider returned HTTP ${res.status}.`, isTest });
      throw new ApiError(502, `GST provider unavailable (HTTP ${res.status}). Please try again or enter details manually.`);
    }
    if (body?.success === false) {
      const msg = String(body?.message || body?.error || '').trim();
      await recordTelemetry({ ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: msg || 'Provider returned unsuccessful status.', isTest });
      if (/not found/i.test(msg)) throw notFound(`GSTIN "${gstin}" was not found.`);
      throw new ApiError(502, msg || 'Unable to verify GSTIN at this time.');
    }

    await recordTelemetry({ ok: true, isTest });
    return normalizeProviderResponse(gstin, body);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError') {
      await recordTelemetry({ ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: 'Request timed out.', isTest });
      logger.warn('GSTIN lookup timed out', { category: 'GST_LOOKUP', requestId, gstin, durationMs, isTest });
      throw new ApiError(504, 'GST verification service timed out. Please try again or enter details manually.');
    }
    await recordTelemetry({ ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: 'Unable to reach provider.', isTest });
    logger.error('GSTIN lookup network failure', {
      category: 'GST_LOOKUP',
      requestId,
      gstin,
      durationMs,
      isTest,
      errorMessage: err?.message,
    });
    throw new ApiError(502, 'Provider unavailable: Unable to reach GSTINAPI.in. Please try again or enter details manually.');
  } finally {
    clearTimeout(timer);
  }
}

async function lookupGstin(rawGstin, { requestId = null } = {}) {
  const gstin = cleanGstin(rawGstin);
  const runtime = await resolveRuntimeConfig();

  if (runtime.explicitlyDisabled) {
    throw new ApiError(403, 'GST Verification integration is disabled.');
  }
  if (!runtime.apiKey) {
    throw new ApiError(503, 'GSTINAPI.in API key is not configured yet. Please configure it under Settings → Integrations.');
  }

  return executeProviderCall(gstin, runtime, { requestId, isTest: false });
}

async function testGstConnection({ requestId = null } = {}) {
  const runtime = await resolveRuntimeConfig();
  if (!runtime.apiKey) {
    throw badRequest('Configuration missing: Please enter and save a GSTINAPI.in API key before testing the connection.');
  }
  try {
    const sample = await executeProviderCall(SAMPLE_GSTIN, runtime, { requestId, isTest: true });
    const config = await getGstIntegrationConfigPublic();
    return {
      success: true,
      message: 'GSTINAPI connection successful.',
      sample,
      config,
    };
  } catch (err) {
    const config = await getGstIntegrationConfigPublic();
    throw new ApiError(
      err.status || 502,
      err.message || 'Unable to connect to GSTINAPI. Please verify API configuration.',
      { config }
    );
  }
}

async function revealGstApiKey() {
  const runtime = await resolveRuntimeConfig();
  if (!runtime.apiKey) {
    throw badRequest('No GSTINAPI.in API key is currently configured.');
  }
  return {
    apiKey: runtime.apiKey,
    source: runtime.source,
  };
}

module.exports = {
  SETTING_KEY,
  SAMPLE_GSTIN,
  lookupGstin,
  cleanGstin,
  normalizeProviderResponse,
  getGstIntegrationConfigPublic,
  saveGstIntegrationConfig,
  testGstConnection,
  revealGstApiKey,
};
