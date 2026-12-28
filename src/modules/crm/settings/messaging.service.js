/**
 * CRM Messaging Integrations service: WhatsApp Business & MSG91 SMS.
 * Stores encrypted credentials in `CrmSetting` (`integrations.whatsapp`, `integrations.msg91`)
 * via AES-256-GCM `secretBox`, with environment variable fallback.
 * Never logs or exposes raw access tokens / auth keys.
 */
const { crm } = require('../../../database');
const { logger } = require('../../../common/logging');
const { encrypt, decrypt, mask } = require('../../../common/security/secretBox');
const { ApiError, badRequest } = require('../../../common/http/errors');

const WHATSAPP_KEY = 'integrations.whatsapp';
const MSG91_KEY = 'integrations.msg91';
const DEFAULT_WA_BASE_URL = 'https://graph.facebook.com/v20.0';
const DEFAULT_MSG91_BASE_URL = 'https://control.msg91.com/api/v5';
const DEFAULT_TIMEOUT = 15000;

function normalizeAccessToken(raw) {
  return String(raw || '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/\s+/g, '');
}

function classifyMetaError(httpStatus, metaErr) {
  const code = Number(metaErr?.code);
  const subcode = Number(metaErr?.error_subcode);
  const rawMsg = metaErr?.message ? String(metaErr.message).trim() : '';
  const fbtraceId = metaErr?.fbtrace_id || null;
  const errorData = metaErr?.error_data || null;

  if (code === 131070) {
    return {
      status: 'THREAD_CONTROL_CONFLICT',
      kind: 'THREAD_CONTROLLED_BY_OTHER_APP',
      code,
      subcode: Number.isFinite(subcode) ? subcode : null,
      errorData,
      fbtraceId,
      message:
        'Another connected WhatsApp app/BSP or the WhatsApp Business App currently controls this recipient thread (#131070). Check Meta Business Suite → WhatsApp Manager / Connected Apps (Handover Protocol) or release thread control for this conversation before retrying.',
    };
  }

  if (code === 190 && subcode === 463) {
    return {
      status: 'AUTH_FAILED',
      kind: 'EXPIRED_TOKEN',
      code,
      subcode,
      fbtraceId,
      message: 'WhatsApp access token has expired. Generate a permanent System User token in Meta Business Settings and update it here.',
    };
  }
  if (code === 190 && [458, 460, 467].includes(subcode)) {
    return {
      status: 'AUTH_FAILED',
      kind: 'REVOKED_TOKEN',
      code,
      subcode,
      fbtraceId,
      message: 'WhatsApp access token has been revoked or invalidated. Generate a new System User token and save it.',
    };
  }
  if (code === 190 || httpStatus === 401) {
    return {
      status: 'AUTH_FAILED',
      kind: 'INVALID_TOKEN',
      code: Number.isFinite(code) ? code : null,
      subcode: Number.isFinite(subcode) ? subcode : null,
      fbtraceId,
      message: rawMsg
        ? `Invalid WhatsApp access token: ${rawMsg}`
        : 'Invalid WhatsApp access token. Paste a valid Meta System User token (without "Bearer ").',
    };
  }
  if (code === 10 || code === 200 || httpStatus === 403) {
    return {
      status: 'AUTH_FAILED',
      kind: 'MISSING_PERMISSION',
      code: Number.isFinite(code) ? code : null,
      subcode: Number.isFinite(subcode) ? subcode : null,
      fbtraceId,
      message: `Missing required WhatsApp API permissions (whatsapp_business_messaging / whatsapp_business_management).${rawMsg ? ` (${rawMsg})` : ''}`,
    };
  }
  if (code === 100 && /nonexisting field.*display_phone_number/i.test(rawMsg)) {
    return {
      status: 'CONFIGURATION_ERROR',
      kind: 'INVALID_PHONE_NUMBER_ID',
      code,
      subcode: Number.isFinite(subcode) ? subcode : null,
      fbtraceId,
      message:
        'The ID entered in "Phone Number ID" is not a WhatsApp Business Phone Number ID (it appears to be a Business Account ID or App ID). Copy the numeric "Phone number ID" from Meta Developer App → WhatsApp → API Setup.',
    };
  }
  return {
    status: 'PROVIDER_UNAVAILABLE',
    kind: 'META_ERROR',
    code: Number.isFinite(code) ? code : null,
    subcode: Number.isFinite(subcode) ? subcode : null,
    fbtraceId,
    message: rawMsg || `WhatsApp API returned HTTP ${httpStatus}.`,
  };
}

function clampTimeout(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT;
  return Math.max(3000, Math.min(30000, Math.round(n)));
}

function cleanBaseUrl(raw, fallback) {
  const cleaned = String(raw ?? fallback).trim().replace(/\/+$/, '');
  if (!cleaned || !/^https?:\/\/[^\s/]+/i.test(cleaned)) {
    throw badRequest(`Please enter a valid API Base URL (e.g. ${fallback}).`);
  }
  return cleaned;
}

function maskPlain(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return `••••${s.length > 8 ? s.slice(-4) : ''}`;
}

async function readSetting(key) {
  try {
    const row = await crm.crmSetting.findUnique({ where: { key } });
    return row?.value && typeof row.value === 'object' ? row.value : {};
  } catch {
    return {};
  }
}

async function writeSetting(key, value) {
  await crm.crmSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
}

async function recordTelemetry(key, { ok, status = null, errorMessage = null }) {
  try {
    const existing = await readSetting(key);
    const now = new Date().toISOString();
    const next = {
      ...existing,
      lastTestAt: now,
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
    await writeSetting(key, next);
  } catch {
    // Telemetry failure must never break the test response
  }
}

function deriveStatus({ explicitlyDisabled, hasRequiredSecret, stored }) {
  if (explicitlyDisabled) return 'DISABLED';
  if (!hasRequiredSecret) return 'CONFIGURATION_MISSING';
  if (stored.connectionStatus === 'AUTH_FAILED') return 'AUTH_FAILED';
  if (stored.connectionStatus === 'PROVIDER_UNAVAILABLE' || stored.connectionStatus === 'ERROR') {
    return 'PROVIDER_UNAVAILABLE';
  }
  if (stored.connectionStatus === 'CONNECTED' || stored.lastSuccessAt) return 'CONNECTED';
  return 'CONFIGURATION_MISSING';
}

// ---------------------------------------------------------------------------
// WhatsApp Business Integration
// ---------------------------------------------------------------------------

async function resolveWhatsAppRuntime() {
  const stored = await readSetting(WHATSAPP_KEY);
  const savedToken = stored.accessTokenEncrypted ? decrypt(stored.accessTokenEncrypted) : null;
  const envToken = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim() || null;

  const savedWebhookToken = stored.webhookVerifyTokenEncrypted ? decrypt(stored.webhookVerifyTokenEncrypted) : null;
  const envWebhookToken = String(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim() || null;

  const apiBaseUrl = String(
    stored.apiBaseUrl || process.env.WHATSAPP_API_BASE_URL || DEFAULT_WA_BASE_URL
  ).trim().replace(/\/+$/, '');
  const phoneNumberId = String(stored.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const businessAccountId = String(stored.businessAccountId || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
  const metaAppId = String(stored.metaAppId || process.env.WHATSAPP_META_APP_ID || '').trim();
  const versionMatch = apiBaseUrl.match(/\/(v\d+\.\d+)$/i);
  const apiVersion = String(stored.apiVersion || (versionMatch ? versionMatch[1] : 'v20.0')).trim() || 'v20.0';
  const defaultTemplateName = String(stored.defaultTemplateName || '').trim();
  const defaultLanguageCode = String(stored.defaultLanguageCode || 'en').trim() || 'en';
  const timeoutMs = clampTimeout(stored.timeoutMs ?? DEFAULT_TIMEOUT);
  const accessToken = normalizeAccessToken(savedToken || envToken || '');
  const webhookVerifyToken = savedWebhookToken || envWebhookToken || '';
  const source = savedToken ? 'settings' : envToken ? 'env' : 'none';
  const explicitlyDisabled = stored.enabled === false;
  const enabled = !explicitlyDisabled && Boolean(accessToken);

  return {
    stored,
    apiBaseUrl,
    apiVersion,
    phoneNumberId,
    businessAccountId,
    metaAppId,
    defaultTemplateName,
    defaultLanguageCode,
    timeoutMs,
    accessToken,
    webhookVerifyToken,
    source,
    explicitlyDisabled,
    enabled,
  };
}

function toPublicWhatsApp(stored, runtime) {
  const tokenMasked =
    (stored.accessTokenEncrypted ? mask(stored.accessTokenEncrypted) : null) ||
    maskPlain(process.env.WHATSAPP_ACCESS_TOKEN);
  const webhookMasked =
    (stored.webhookVerifyTokenEncrypted ? mask(stored.webhookVerifyTokenEncrypted) : null) ||
    maskPlain(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN);
  const hasAccessToken = Boolean(tokenMasked);
  const hasRequired = hasAccessToken && Boolean(runtime.phoneNumberId);

  const envBase = (
    process.env.PUBLIC_API_BASE_URL ||
    process.env.BACKEND_URL ||
    process.env.API_BASE_URL ||
    ''
  ).trim().replace(/\/+$/, '').replace(/\/api(\/v\d+)?(\/crm)?$/i, '');
  const webhookCallbackUrl = envBase
    ? `${envBase}/api/v1/webhooks/whatsapp`
    : '';

  return {
    provider: stored.providerName || 'Meta Cloud API',
    category: 'WhatsApp Messaging',
    apiBaseUrl: runtime.apiBaseUrl,
    apiVersion: runtime.apiVersion,
    phoneNumberId: runtime.phoneNumberId,
    businessAccountId: runtime.businessAccountId,
    metaAppId: runtime.metaAppId,
    webhookCallbackUrl,
    defaultTemplateName: runtime.defaultTemplateName,
    defaultLanguageCode: runtime.defaultLanguageCode,
    timeoutMs: runtime.timeoutMs,
    enabled: !runtime.explicitlyDisabled && stored.enabled !== undefined ? Boolean(stored.enabled) : hasRequired,
    hasAccessToken,
    accessTokenMasked: tokenMasked,
    hasWebhookVerifyToken: Boolean(webhookMasked),
    webhookVerifyTokenMasked: webhookMasked,
    source: runtime.source,
    connectionStatus: deriveStatus({
      explicitlyDisabled: runtime.explicitlyDisabled,
      hasRequiredSecret: hasRequired,
      stored,
    }),
    lastSuccessAt: stored.lastSuccessAt || null,
    lastTestAt: stored.lastTestAt || null,
    lastErrorAt: stored.lastErrorAt || null,
    lastError: stored.lastError || null,
    successCount: Number(stored.successCount || 0),
    failureCount: Number(stored.failureCount || 0),
    displayPhoneNumber: stored.displayPhoneNumber || null,
    verifiedName: stored.verifiedName || null,
    qualityRating: stored.qualityRating || null,
  };
}

async function getWhatsAppConfigPublic() {
  const runtime = await resolveWhatsAppRuntime();
  return toPublicWhatsApp(runtime.stored, runtime);
}

async function saveWhatsAppConfig(body = {}) {
  const existing = await readSetting(WHATSAPP_KEY);
  const next = { ...existing };

  if (body.providerName !== undefined) {
    next.providerName = String(body.providerName || 'Meta Cloud API').trim().slice(0, 80) || 'Meta Cloud API';
  }
  if (body.apiVersion !== undefined) {
    const cleanedVer = String(body.apiVersion || 'v20.0').trim();
    if (!/^v\d+\.\d+$/i.test(cleanedVer)) {
      throw badRequest('API Version must match format v20.0.');
    }
    next.apiVersion = cleanedVer;
    next.apiBaseUrl = `https://graph.facebook.com/${cleanedVer}`;
  } else if (body.apiBaseUrl !== undefined) {
    next.apiBaseUrl = cleanBaseUrl(body.apiBaseUrl, DEFAULT_WA_BASE_URL);
  } else if (!next.apiBaseUrl) {
    next.apiBaseUrl = DEFAULT_WA_BASE_URL;
  }
  if (body.phoneNumberId !== undefined) {
    const cleanedPhoneId = String(body.phoneNumberId || '').trim().slice(0, 80);
    if (cleanedPhoneId !== String(existing.phoneNumberId || '').trim()) {
      next.displayPhoneNumber = null;
      next.verifiedName = null;
      next.qualityRating = null;
      next.connectionStatus = 'NOT_TESTED';
      next.lastSuccessAt = null;
    }
    next.phoneNumberId = cleanedPhoneId;
  }
  if (body.businessAccountId !== undefined) {
    next.businessAccountId = String(body.businessAccountId || '').trim().slice(0, 80);
  }
  if (body.metaAppId !== undefined) {
    next.metaAppId = String(body.metaAppId || '').trim().slice(0, 80);
  }
  if (body.defaultTemplateName !== undefined) {
    next.defaultTemplateName = String(body.defaultTemplateName || '').trim().slice(0, 120);
  }
  if (body.defaultLanguageCode !== undefined) {
    next.defaultLanguageCode = String(body.defaultLanguageCode || 'en').trim().slice(0, 16) || 'en';
  }
  if (body.timeoutMs !== undefined) {
    next.timeoutMs = clampTimeout(body.timeoutMs);
  } else if (!next.timeoutMs) {
    next.timeoutMs = DEFAULT_TIMEOUT;
  }

  const settingNewToken = typeof body.accessToken === 'string' && body.accessToken.trim().length > 0;
  if (settingNewToken) {
    const cleanedToken = normalizeAccessToken(body.accessToken);
    if (cleanedToken.length < 20) {
      throw badRequest('Invalid WhatsApp access token format. Please paste the complete Meta System User token.');
    }
    next.accessTokenEncrypted = encrypt(cleanedToken);
    next.connectionStatus = 'NOT_TESTED';
    next.lastSuccessAt = null;
    next.lastError = null;
  }
  if (typeof body.webhookVerifyToken === 'string' && body.webhookVerifyToken.trim().length > 0) {
    next.webhookVerifyTokenEncrypted = encrypt(body.webhookVerifyToken.trim());
  }

  if (body.enabled !== undefined) {
    next.enabled = Boolean(body.enabled);
  } else if (next.enabled === undefined) {
    next.enabled = Boolean(settingNewToken || next.accessTokenEncrypted || String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim());
  }

  next.updatedAt = new Date().toISOString();
  await writeSetting(WHATSAPP_KEY, next);
  const runtime = await resolveWhatsAppRuntime();
  return toPublicWhatsApp(next, runtime);
}

async function testWhatsAppConnection({ requestId = null } = {}) {
  const runtime = await resolveWhatsAppRuntime();
  if (!runtime.accessToken || !runtime.phoneNumberId) {
    throw badRequest('Configuration missing: Please enter and save both Phone Number ID and Access Token before testing.');
  }
  if (!/^\d+$/.test(runtime.phoneNumberId)) {
    throw badRequest('Invalid Phone Number ID: It must be the numeric WhatsApp Phone Number ID from Meta → WhatsApp → API Setup.');
  }
  if (runtime.businessAccountId && runtime.phoneNumberId === runtime.businessAccountId) {
    throw badRequest('Phone Number ID and Business Account ID cannot be the same. Use the Phone number ID (not the WhatsApp Business Account ID) in the Phone Number ID field.');
  }

  const url = `${runtime.apiBaseUrl}/${encodeURIComponent(runtime.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);

  logger.info('WhatsApp connection test initiated', { category: 'WHATSAPP_INTEGRATION', requestId });
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${runtime.accessToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const body = await res.json().catch(() => null);

    if (!res.ok) {
      const diag = classifyMetaError(res.status, body?.error);
      logger.warn('WhatsApp connection test failed', {
        category: 'WHATSAPP_INTEGRATION',
        requestId,
        httpStatus: res.status,
        errorKind: diag.kind,
        errorCode: diag.code,
        errorSubcode: diag.subcode,
        fbtraceId: diag.fbtraceId,
      });
      await recordTelemetry(WHATSAPP_KEY, { ok: false, status: diag.status, errorMessage: diag.message });
      const config = await getWhatsAppConfigPublic();
      throw new ApiError(502, diag.message, { config, diagnostic: { kind: diag.kind, code: diag.code, subcode: diag.subcode, fbtraceId: diag.fbtraceId } });
    }

    // Optional Business Account ID verification when configured
    let wabaDetails = null;
    if (runtime.businessAccountId) {
      const wabaUrl = `${runtime.apiBaseUrl}/${encodeURIComponent(runtime.businessAccountId)}?fields=id,name,message_template_namespace`;
      const wabaRes = await fetch(wabaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${runtime.accessToken}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      const wabaBody = await wabaRes.json().catch(() => null);
      if (!wabaRes.ok) {
        const diag = classifyMetaError(wabaRes.status, wabaBody?.error);
        const wabaMsg = `Phone Number ID verified, but Business Account ID check failed: ${diag.message}`;
        logger.warn('WhatsApp Business Account check failed', {
          category: 'WHATSAPP_INTEGRATION',
          requestId,
          httpStatus: wabaRes.status,
          errorKind: diag.kind,
          errorCode: diag.code,
          errorSubcode: diag.subcode,
          fbtraceId: diag.fbtraceId,
        });
        await recordTelemetry(WHATSAPP_KEY, { ok: false, status: diag.status, errorMessage: wabaMsg });
        const config = await getWhatsAppConfigPublic();
        throw new ApiError(502, wabaMsg, { config });
      }
      wabaDetails = wabaBody;
    }

    await recordTelemetry(WHATSAPP_KEY, { ok: true });
    const latest = await readSetting(WHATSAPP_KEY);
    await writeSetting(WHATSAPP_KEY, {
      ...latest,
      displayPhoneNumber: body?.display_phone_number ? String(body.display_phone_number) : null,
      verifiedName: body?.verified_name ? String(body.verified_name) : null,
      qualityRating: body?.quality_rating ? String(body.quality_rating) : null,
    });
    const config = await getWhatsAppConfigPublic();
    return {
      success: true,
      message: `WhatsApp connected${body?.display_phone_number ? ` (${body.display_phone_number})` : ''}${wabaDetails?.name ? ` · ${wabaDetails.name}` : ''}.`,
      details: { ...(body || {}), ...(wabaDetails ? { businessAccount: wabaDetails } : {}) },
      config,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const msg = err?.name === 'AbortError'
      ? 'WhatsApp connection test timed out.'
      : 'Unable to reach WhatsApp API. Check API Base URL and network connectivity.';
    await recordTelemetry(WHATSAPP_KEY, { ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: msg });
    const config = await getWhatsAppConfigPublic();
    throw new ApiError(err?.name === 'AbortError' ? 504 : 502, msg, { config });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// MSG91 SMS Integration
// ---------------------------------------------------------------------------

async function resolveMsg91Runtime() {
  const stored = await readSetting(MSG91_KEY);
  const savedKey = stored.authKeyEncrypted ? decrypt(stored.authKeyEncrypted) : null;
  const envKey = String(process.env.MSG91_AUTH_KEY || '').trim() || null;

  const apiBaseUrl = String(
    stored.apiBaseUrl || process.env.MSG91_API_BASE_URL || DEFAULT_MSG91_BASE_URL
  ).trim().replace(/\/+$/, '');
  const senderId = String(stored.senderId || process.env.MSG91_SENDER_ID || '').trim();
  const otpTemplateId = String(stored.otpTemplateId || process.env.MSG91_OTP_TEMPLATE_ID || '').trim();
  const invoiceTemplateId = String(stored.invoiceTemplateId || process.env.MSG91_INVOICE_TEMPLATE_ID || '').trim();
  const route = String(stored.route || '4').trim() || '4';
  const timeoutMs = clampTimeout(stored.timeoutMs ?? DEFAULT_TIMEOUT);
  const authKey = savedKey || envKey || '';
  const source = savedKey ? 'settings' : envKey ? 'env' : 'none';
  const explicitlyDisabled = stored.enabled === false;
  const enabled = !explicitlyDisabled && Boolean(authKey);

  return {
    stored,
    apiBaseUrl,
    senderId,
    otpTemplateId,
    invoiceTemplateId,
    route,
    timeoutMs,
    authKey,
    source,
    explicitlyDisabled,
    enabled,
  };
}

function toPublicMsg91(stored, runtime) {
  const keyMasked =
    (stored.authKeyEncrypted ? mask(stored.authKeyEncrypted) : null) ||
    maskPlain(process.env.MSG91_AUTH_KEY);
  const hasAuthKey = Boolean(keyMasked);
  const hasRequired = hasAuthKey && Boolean(runtime.senderId);

  return {
    provider: 'MSG91',
    category: 'SMS & OTP',
    apiBaseUrl: runtime.apiBaseUrl,
    senderId: runtime.senderId,
    otpTemplateId: runtime.otpTemplateId,
    invoiceTemplateId: runtime.invoiceTemplateId,
    route: runtime.route,
    timeoutMs: runtime.timeoutMs,
    enabled: !runtime.explicitlyDisabled && stored.enabled !== undefined ? Boolean(stored.enabled) : hasRequired,
    hasAuthKey,
    authKeyMasked: keyMasked,
    source: runtime.source,
    connectionStatus: deriveStatus({
      explicitlyDisabled: runtime.explicitlyDisabled,
      hasRequiredSecret: hasRequired,
      stored,
    }),
    lastSuccessAt: stored.lastSuccessAt || null,
    lastTestAt: stored.lastTestAt || null,
    lastErrorAt: stored.lastErrorAt || null,
    lastError: stored.lastError || null,
    successCount: Number(stored.successCount || 0),
    failureCount: Number(stored.failureCount || 0),
    displayPhoneNumber: stored.displayPhoneNumber || null,
    verifiedName: stored.verifiedName || null,
    qualityRating: stored.qualityRating || null,
  };
}

async function getMsg91ConfigPublic() {
  const runtime = await resolveMsg91Runtime();
  return toPublicMsg91(runtime.stored, runtime);
}

async function saveMsg91Config(body = {}) {
  const existing = await readSetting(MSG91_KEY);
  const next = { ...existing };

  if (body.apiBaseUrl !== undefined) {
    next.apiBaseUrl = cleanBaseUrl(body.apiBaseUrl, DEFAULT_MSG91_BASE_URL);
  } else if (!next.apiBaseUrl) {
    next.apiBaseUrl = DEFAULT_MSG91_BASE_URL;
  }
  if (body.senderId !== undefined) {
    next.senderId = String(body.senderId || '').trim().toUpperCase().slice(0, 20);
  }
  if (body.otpTemplateId !== undefined) {
    next.otpTemplateId = String(body.otpTemplateId || '').trim().slice(0, 80);
  }
  if (body.invoiceTemplateId !== undefined) {
    next.invoiceTemplateId = String(body.invoiceTemplateId || '').trim().slice(0, 80);
  }
  if (body.route !== undefined) {
    const r = String(body.route || '4').trim();
    next.route = ['1', '4'].includes(r) ? r : '4';
  }
  if (body.timeoutMs !== undefined) {
    next.timeoutMs = clampTimeout(body.timeoutMs);
  } else if (!next.timeoutMs) {
    next.timeoutMs = DEFAULT_TIMEOUT;
  }

  const settingNewKey = typeof body.authKey === 'string' && body.authKey.trim().length > 0;
  if (settingNewKey) {
    next.authKeyEncrypted = encrypt(body.authKey.trim());
    next.connectionStatus = 'NOT_TESTED';
    next.lastError = null;
  }

  if (body.enabled !== undefined) {
    next.enabled = Boolean(body.enabled);
  } else if (next.enabled === undefined) {
    next.enabled = Boolean(settingNewKey || next.authKeyEncrypted || String(process.env.MSG91_AUTH_KEY || '').trim());
  }

  next.updatedAt = new Date().toISOString();
  await writeSetting(MSG91_KEY, next);
  const runtime = await resolveMsg91Runtime();
  return toPublicMsg91(next, runtime);
}

async function testMsg91Connection({ requestId = null } = {}) {
  const runtime = await resolveMsg91Runtime();
  if (!runtime.authKey) {
    throw badRequest('Configuration missing: Please enter and save a MSG91 Auth Key before testing.');
  }

  const url = `https://control.msg91.com/api/balance.php?authkey=${encodeURIComponent(runtime.authKey)}&type=${encodeURIComponent(runtime.route)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);

  logger.info('MSG91 connection test initiated', { category: 'MSG91_INTEGRATION', requestId });
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain' },
      signal: controller.signal,
    });
    const rawText = (await res.text()).trim();

    if (res.status === 401 || res.status === 403 || /invalid.*auth|auth.*key.*invalid|207/i.test(rawText)) {
      await recordTelemetry(MSG91_KEY, { ok: false, status: 'AUTH_FAILED', errorMessage: 'Authentication failed: Invalid MSG91 Auth Key.' });
      const config = await getMsg91ConfigPublic();
      throw new ApiError(502, 'Authentication failed: Invalid MSG91 Auth Key.', { config });
    }
    if (!res.ok) {
      const msg = `MSG91 returned HTTP ${res.status}.`;
      await recordTelemetry(MSG91_KEY, { ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: msg });
      const config = await getMsg91ConfigPublic();
      throw new ApiError(502, msg, { config });
    }

    await recordTelemetry(MSG91_KEY, { ok: true });
    const config = await getMsg91ConfigPublic();
    return {
      success: true,
      message: `MSG91 connection successful.${rawText ? ` Balance: ${rawText}` : ''}`,
      balance: rawText || undefined,
      config,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const msg = err?.name === 'AbortError'
      ? 'MSG91 connection test timed out.'
      : 'Unable to reach MSG91 API. Please check network connectivity.';
    await recordTelemetry(MSG91_KEY, { ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: msg });
    const config = await getMsg91ConfigPublic();
    throw new ApiError(err?.name === 'AbortError' ? 504 : 502, msg, { config });
  } finally {
    clearTimeout(timer);
  }
}

async function sendTestWhatsAppMessage({ countryCode = '+91', mobile = '', requestId = null } = {}) {
  const runtime = await resolveWhatsAppRuntime();
  if (!runtime.accessToken || !runtime.phoneNumberId) {
    throw badRequest('Configuration missing: Please enter and save both Phone Number ID and Access Token before sending a test message.');
  }
  if (!/^\d+$/.test(runtime.phoneNumberId)) {
    throw badRequest('Invalid Phone Number ID: It must be the numeric WhatsApp Phone Number ID from Meta → WhatsApp → API Setup.');
  }

  const ccDigits = String(countryCode || '+91').replace(/\D/g, '') || '91';
  const mobDigits = String(mobile || '').replace(/\D/g, '');
  if (!mobDigits || mobDigits.length < 7 || mobDigits.length > 12) {
    throw badRequest('Please enter a valid mobile number (7–12 digits).');
  }
  // If user already typed the country code prefix, avoid doubling it.
  const to = mobDigits.startsWith(ccDigits) && mobDigits.length > 10 ? mobDigits : `${ccDigits}${mobDigits}`;
  if (to.length < 8 || to.length > 15) {
    throw badRequest('Invalid recipient mobile number format.');
  }

  const messageText = 'Hello! This is a test message from Hopkid WhatsApp Business Integration.';
  const url = `${runtime.apiBaseUrl}/${encodeURIComponent(runtime.phoneNumberId)}/messages`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);

  logger.info('WhatsApp test message initiated', { category: 'WHATSAPP_INTEGRATION', requestId });
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtime.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: messageText },
      }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => null);

    if (!res.ok) {
      const diag = classifyMetaError(res.status, body?.error);
      logger.warn('WhatsApp test message failed', {
        category: 'WHATSAPP_INTEGRATION',
        requestId,
        httpStatus: res.status,
        errorKind: diag.kind,
        errorCode: diag.code,
        errorSubcode: diag.subcode,
        errorData: diag.errorData || undefined,
        fbtraceId: diag.fbtraceId,
      });
      // Do not mark valid credentials as disconnected on a per-recipient thread control conflict (#131070).
      if (diag.kind === 'THREAD_CONTROLLED_BY_OTHER_APP') {
        const existing = await readSetting(WHATSAPP_KEY);
        await writeSetting(WHATSAPP_KEY, {
          ...existing,
          lastTestAt: new Date().toISOString(),
          lastErrorAt: new Date().toISOString(),
          lastError: diag.message.slice(0, 240),
          failureCount: Number(existing.failureCount || 0) + 1,
        });
      } else {
        await recordTelemetry(WHATSAPP_KEY, { ok: false, status: diag.status, errorMessage: diag.message });
      }
      const config = await getWhatsAppConfigPublic();
      throw new ApiError(diag.kind === 'THREAD_CONTROLLED_BY_OTHER_APP' ? 409 : 502, diag.message, {
        config,
        diagnostic: {
          kind: diag.kind,
          code: diag.code,
          subcode: diag.subcode,
          errorData: diag.errorData || null,
          fbtraceId: diag.fbtraceId,
        },
      });
    }

    const messageId = body?.messages?.[0]?.id || null;
    await recordTelemetry(WHATSAPP_KEY, { ok: true });
    const config = await getWhatsAppConfigPublic();
    return {
      success: true,
      message: 'Test WhatsApp message sent successfully.',
      messageId,
      to: `+${to}`,
      config,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const msg = err?.name === 'AbortError'
      ? 'WhatsApp test message request timed out.'
      : 'Unable to reach Meta WhatsApp Cloud API. Check network connectivity and API version.';
    await recordTelemetry(WHATSAPP_KEY, { ok: false, status: 'PROVIDER_UNAVAILABLE', errorMessage: msg });
    const config = await getWhatsAppConfigPublic();
    throw new ApiError(err?.name === 'AbortError' ? 504 : 502, msg, { config });
  } finally {
    clearTimeout(timer);
  }
}

async function revealWhatsAppSecret(field = 'accessToken') {
  const runtime = await resolveWhatsAppRuntime();
  if (field === 'webhookVerifyToken') {
    if (!runtime.webhookVerifyToken) throw badRequest('No WhatsApp Webhook Verify Token is configured.');
    return { value: runtime.webhookVerifyToken, source: runtime.source };
  }
  if (!runtime.accessToken) throw badRequest('No WhatsApp Access Token is configured.');
  return { value: runtime.accessToken, source: runtime.source };
}

async function revealMsg91AuthKey() {
  const runtime = await resolveMsg91Runtime();
  if (!runtime.authKey) throw badRequest('No MSG91 Auth Key is configured.');
  return { value: runtime.authKey, source: runtime.source };
}

module.exports = {
  WHATSAPP_KEY,
  MSG91_KEY,
  normalizeAccessToken,
  classifyMetaError,
  getWhatsAppConfigPublic,
  saveWhatsAppConfig,
  testWhatsAppConnection,
  sendTestWhatsAppMessage,
  revealWhatsAppSecret,
  revealMsg91AuthKey,
  getMsg91ConfigPublic,
  saveMsg91Config,
  testMsg91Connection,
};
