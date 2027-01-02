const express = require('express');
const { main } = require('../../../database');
const { ok, handle } = require('../../../common/http/respond');
const { badRequest, notFound } = require('../../../common/http/errors');
const { f, parseFields, isBlank } = require('../../../common/validators/fields');
const { encrypt, decrypt, mask } = require('../../../common/security/secretBox');
const { requirePermission } = require('../../auth/authenticate');
const { recordAdminAudit } = require('../audit/audit.service');
const { CATEGORIES, PROVIDERS } = require('./integrations.catalog');
const { verifyS3Connection } = require('./s3Verify.service');
const messagingService = require('../../crm/settings/messaging.service');
const gstinService = require('../../crm/contacts/gstin.service');
const razorpayService = require('../../crm/settings/razorpay.service');
const fcm = require('../../../common/push/fcm');
const { verifyAiKey } = require('../../crm/ai-assistant/ai.providers');
const { CODE } = require('../../crm/ai-assistant/ai.settings');

const router = express.Router();
const view = requirePermission('integrations.view');
const manage = requirePermission('integrations.manage');
const MODULE = 'Integrations';

function findProvider(code) {
  const provider = PROVIDERS.find((p) => p.provider === code);
  if (!provider) throw notFound('Integration not found.');
  return provider;
}

const EMPTY = { environment: 'test', isEnabled: false, status: 'NOT_CONFIGURED', publicConfig: {}, secretsEnc: {}, lastCheckedAt: null, lastSuccessAt: null, lastError: null, updatedAt: null };

function present({ idPattern, checkOnSave, ...provider }, row) {
  const { secretsEnc, status, ...saved } = row || EMPTY;
  const secrets = provider.fields.filter((field) => field.secret).map((field) => [field.key, secretsEnc[field.key]]);
  return {
    ...provider,
    ...saved,
    status: row && !row.isEnabled ? 'DISABLED' : status,
    source: row ? 'DATABASE' : 'NONE',
    secretMasks: Object.fromEntries(secrets.filter(([, value]) => value).map(([key, value]) => [key, mask(value)])),
    hasSecrets: Object.fromEntries(secrets.map(([key, value]) => [key, Boolean(value)])),
  };
}

const findRow = (provider) => main.ecomIntegration.findUnique({ where: { provider } });
const audit = (req, { provider, displayName }, action, description) =>
  recordAdminAudit({ req, action, module: MODULE, entityType: 'Integration', entityId: provider, description: `${description} ${displayName}` });

router.get('/', view, handle(async (_req, res) => {
  const rows = new Map((await main.ecomIntegration.findMany()).map((row) => [row.provider, row]));
  return ok(res, { categories: CATEGORIES, items: PROVIDERS.map((p) => present(p, rows.get(p.provider))) });
}));

// Shared WhatsApp Business configuration (single source of truth with CRM Admin)
router.get('/whatsapp', view, handle(async (_req, res) => {
  const config = await messagingService.getWhatsAppConfigPublic();
  return ok(res, { config });
}));

router.put('/whatsapp', manage, handle(async (req, res) => {
  const config = await messagingService.saveWhatsAppConfig(req.body || {});
  await recordAdminAudit({
    req,
    action: 'UPDATE',
    module: MODULE,
    entityType: 'Integration',
    entityId: 'whatsapp',
    description: 'Updated shared WhatsApp Business configuration',
  });
  return ok(res, { config });
}));

router.post('/whatsapp/test', manage, handle(async (req, res) => {
  const result = await messagingService.testWhatsAppConnection({ requestId: req.requestId });
  return ok(res, result);
}));

router.post('/whatsapp/send-test', manage, handle(async (req, res) => {
  const result = await messagingService.sendTestWhatsAppMessage({
    countryCode: req.body?.countryCode,
    mobile: req.body?.mobile ?? req.body?.mobileNumber,
    requestId: req.requestId,
  });
  return ok(res, result);
}));

router.post('/whatsapp/reveal', manage, handle(async (req, res) => {
  const field = req.body?.field === 'webhookVerifyToken' ? 'webhookVerifyToken' : 'accessToken';
  const result = await messagingService.revealWhatsAppSecret(field);
  await recordAdminAudit({
    req,
    action: 'VIEW',
    module: MODULE,
    entityType: 'Integration',
    entityId: 'whatsapp',
    description: `Authorized admin revealed/copied WhatsApp ${field}`,
  });
  return ok(res, { value: result.value, field, source: result.source });
}));

// Shared GSTINAPI.in configuration (single source of truth with CRM Admin)
router.get('/gstinapi', view, handle(async (_req, res) => {
  const config = await gstinService.getGstIntegrationConfigPublic();
  return ok(res, { config });
}));

router.put('/gstinapi', manage, handle(async (req, res) => {
  const config = await gstinService.saveGstIntegrationConfig(req.body || {});
  await recordAdminAudit({
    req,
    action: 'UPDATE',
    module: MODULE,
    entityType: 'Integration',
    entityId: gstinService.SETTING_KEY,
    description: 'Updated shared GSTINAPI.in configuration',
  });
  return ok(res, { config });
}));

router.post('/gstinapi/test', manage, handle(async (req, res) => {
  const result = await gstinService.testGstConnection({ requestId: req.requestId });
  return ok(res, result);
}));

router.post('/gstinapi/reveal', manage, handle(async (req, res) => {
  const result = await gstinService.revealGstApiKey();
  await recordAdminAudit({
    req,
    action: 'VIEW',
    module: MODULE,
    entityType: 'Integration',
    entityId: gstinService.SETTING_KEY,
    description: 'Authorized admin revealed/copied GSTINAPI.in API key',
  });
  return ok(res, { apiKey: result.apiKey, source: result.source });
}));

// Shared Razorpay configuration (single source of truth with CRM Admin — Test & Live Mode)
router.get('/razorpay', view, handle(async (_req, res) => {
  const config = await razorpayService.getRazorpayConfigPublic();
  return ok(res, { config });
}));

router.put('/razorpay', manage, handle(async (req, res) => {
  const config = await razorpayService.saveRazorpayConfig(req.body || {});
  await recordAdminAudit({
    req,
    action: 'UPDATE',
    module: MODULE,
    entityType: 'Integration',
    entityId: razorpayService.SETTING_KEY,
    description: `Updated shared Razorpay configuration (env=${config.environment}, enabled=${config.enabled})`,
  });
  return ok(res, { config });
}));

router.post('/razorpay/test', manage, handle(async (req, res) => {
  const result = await razorpayService.testRazorpayConnection({ environment: req.body?.environment });
  await recordAdminAudit({
    req,
    action: 'TEST',
    module: MODULE,
    entityType: 'Integration',
    entityId: razorpayService.SETTING_KEY,
    description: `Verified shared Razorpay ${result.environment} mode connection`,
  });
  return ok(res, result);
}));

router.post('/razorpay/switch-environment', manage, handle(async (req, res) => {
  const config = await razorpayService.switchRazorpayEnvironment({
    environment: req.body?.environment,
    confirmed: Boolean(req.body?.confirmed),
  });
  await recordAdminAudit({
    req,
    action: 'UPDATE',
    module: MODULE,
    entityType: 'Integration',
    entityId: razorpayService.SETTING_KEY,
    description: `Switched shared Razorpay environment to ${config.environment.toUpperCase()} MODE`,
  });
  return ok(res, { config });
}));

// Generic authorized reveal for any Ecommerce integration secret (kept after all static routes)
router.post('/:provider/reveal', manage, handle(async (req, res) => {
  const provider = findProvider(req.params.provider);
  const fieldKey = String(req.body?.field || '').trim();
  const fieldDef = provider.fields.find((f) => f.key === fieldKey && f.secret);
  if (!fieldDef) throw badRequest('Secret field not found for this integration.');
  const row = await findRow(provider.provider);
  const encrypted = row?.secretsEnc?.[fieldKey];
  if (!encrypted) throw badRequest(`${fieldDef.label} is not configured.`);
  const value = decrypt(encrypted);
  if (!value) throw badRequest(`Unable to decrypt ${fieldDef.label}.`);
  await audit(req, provider, 'VIEW', `Authorized admin revealed/copied ${fieldDef.label} of`);
  return ok(res, { value, field: fieldKey });
}));

router.get('/:provider', view, handle(async (req, res) => {
  const provider = findProvider(req.params.provider);
  const auditLogs = await main.ecomAuditLog.findMany({
    where: { module: MODULE, entityId: provider.provider },
    select: { id: true, action: true, description: true, actorName: true, status: true, createdAt: true },
    orderBy: { id: 'desc' },
    take: 20,
  });
  return ok(res, { ...present(provider, await findRow(provider.provider)), auditLogs });
}));

/** Secrets left blank on the form keep their saved value. */
router.put('/:provider', manage, handle(async (req, res) => {
  const provider = findProvider(req.params.provider);
  const { environment, isEnabled = true, config } = parseFields(req.body, { environment: f.oneOf(['test', 'live']), isEnabled: f.bool(), config: f.object({ required: true }) });
  const current = (await findRow(provider.provider)) || EMPTY;
  const [publicConfig, secretsEnc] = [{ ...current.publicConfig }, { ...current.secretsEnc }];
  for (const field of provider.fields) {
    const value = config[field.key];
    if (field.secret) {
      if (!isBlank(value)) secretsEnc[field.key] = encrypt(f.string({ max: 20000 }).convert(value, field.key));
    } else if (value !== undefined) {
      publicConfig[field.key] = f.string({ max: 1000 }).convert(value ?? '', field.key);
    }
    if (isEnabled && field.required && isBlank(field.secret ? secretsEnc[field.key] : publicConfig[field.key])) throw badRequest(`${field.label} is required.`);
  }
  const checked = Boolean(provider.checkOnSave && isEnabled);
  if (checked) {
    const { verified, message } = await checkConfig(provider, { publicConfig });
    if (!verified) throw badRequest(message);
  }
  const data = { environment, isEnabled, publicConfig, secretsEnc, status: checked ? 'CONNECTED' : 'DISCONNECTED', lastError: null };
  const row = await main.ecomIntegration.upsert({ where: { provider: provider.provider }, create: { provider: provider.provider, ...data }, update: data });
  await audit(req, provider, 'UPDATE', 'Changed the settings of');
  return ok(res, present(provider, row));
}));

router.patch('/:provider/status', manage, handle(async (req, res) => {
  const provider = findProvider(req.params.provider);
  if (!(await findRow(provider.provider))) throw badRequest(`Set up ${provider.displayName} first.`);
  const isEnabled = f.bool().convert(req.body?.isEnabled);
  const row = await main.ecomIntegration.update({ where: { provider: provider.provider }, data: { isEnabled } });
  await audit(req, provider, 'UPDATE', isEnabled ? 'Turned on' : 'Turned off');
  return ok(res, present(provider, row));
}));

/** Real verification for Amazon S3; regex form check for public-id providers. */
async function checkConfig(provider, row) {
  if (CODE[provider.provider]) return verifyAiKey(CODE[provider.provider], { apiKey: decrypt(row.secretsEnc?.apiKey) || '' });
  if (provider.provider === 'fcm') return fcm.checkConnection(row);
  if (provider.provider === 'aws_s3') {
    const secretAccessKey = decrypt(row.secretsEnc?.secretAccessKey);
    return verifyS3Connection({
      bucket: row.publicConfig?.bucket,
      region: row.publicConfig?.region,
      accessKeyId: row.publicConfig?.accessKeyId,
      secretAccessKey,
    });
  }
  const { displayName, idPattern } = provider;
  if (!idPattern) return { verified: false, message: `The settings of ${displayName} are saved. This server cannot check them automatically yet.` };
  const [key, pattern] = idPattern;
  const valid = pattern.test(row.publicConfig[key] || '');
  return { verified: valid, error: !valid, message: valid ? `The ${displayName} ID has the right form.` : `This does not look like a ${displayName} ID.` };
}

router.post('/:provider/test', manage, handle(async (req, res) => {
  const provider = findProvider(req.params.provider);
  const saved = await findRow(provider.provider);
  if (!saved) throw badRequest(`Set up ${provider.displayName} first.`);
  const result = await checkConfig(provider, saved);
  const now = new Date();
  const row = await main.ecomIntegration.update({
    where: { provider: provider.provider },
    data: {
      lastCheckedAt: now, lastSuccessAt: result.verified ? now : undefined, lastError: result.error ? result.message : null, status: result.verified ? 'CONNECTED' : result.error ? 'ERROR' : 'DISCONNECTED',
    },
  });
  await audit(req, provider, 'TEST', result.verified ? 'Verified connection for' : 'Failed connection test for');
  return ok(res, { ok: result.verified, code: result.code || null, message: result.message, integration: present(provider, row) });
}));

module.exports = router;
