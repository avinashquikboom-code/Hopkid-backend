/**
 * Reusable GSTIN lookup service backed by GSTINAPI.in.
 * Strictly reads credentials from backend environment variables (never hardcoded or logged).
 */
const { logger } = require('../../../common/logging');
const { ApiError, badRequest, notFound } = require('../../../common/http/errors');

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

async function lookupGstin(rawGstin, { requestId = null } = {}) {
  const gstin = cleanGstin(rawGstin);
  const baseUrl = String(process.env.GST_API_BASE_URL || 'https://www.gstinapi.in').replace(/\/+$/, '');
  const apiKey = String(process.env.GST_API_KEY || '').trim();
  const timeoutMs = Math.max(3000, Math.min(30000, Number(process.env.GST_API_TIMEOUT) || 15000));

  if (!apiKey) {
    throw new ApiError(503, 'GST verification service is not configured. Please enter supplier details manually.');
  }

  const url = `${baseUrl}/v1/gstin/${encodeURIComponent(gstin)}`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  logger.info('GSTIN lookup initiated', { category: 'GST_LOOKUP', requestId, gstin });

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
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
      providerStatus: res.status,
      durationMs,
      success: res.ok && body?.success !== false,
    });

    if (res.status === 401 || res.status === 403) {
      throw new ApiError(502, 'GST verification authentication failed. Please contact the administrator.');
    }
    if (res.status === 404) {
      throw notFound(`GSTIN "${gstin}" was not found.`);
    }
    if (res.status === 429) {
      throw new ApiError(429, 'GST verification rate limit reached. Please try again shortly.');
    }
    if (!res.ok) {
      throw new ApiError(502, 'GST verification service returned an error. Please try again or enter details manually.');
    }
    if (body?.success === false) {
      const msg = String(body?.message || body?.error || '').trim();
      if (/not found/i.test(msg)) throw notFound(`GSTIN "${gstin}" was not found.`);
      throw new ApiError(502, msg || 'Unable to verify GSTIN at this time.');
    }

    return normalizeProviderResponse(gstin, body);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError') {
      logger.warn('GSTIN lookup timed out', { category: 'GST_LOOKUP', requestId, gstin, durationMs });
      throw new ApiError(504, 'GST verification service timed out. Please try again or enter details manually.');
    }
    logger.error('GSTIN lookup network failure', {
      category: 'GST_LOOKUP',
      requestId,
      gstin,
      durationMs,
      errorMessage: err?.message,
    });
    throw new ApiError(502, 'Unable to reach GST verification service. Please try again or enter details manually.');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { lookupGstin, cleanGstin, normalizeProviderResponse };
