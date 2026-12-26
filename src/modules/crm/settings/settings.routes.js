const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const gstinService = require('../contacts/gstin.service');
const messagingService = require('./messaging.service');

const PROTECTED_KEYS = new Set([
  gstinService.SETTING_KEY,
  messagingService.WHATSAPP_KEY,
  messagingService.MSG91_KEY,
]);

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('settings', action);
const keyOf = (req) => {
  if (!/^[\w.-]{1,60}$/.test(req.params.key)) throw badRequest('Unknown setting.');
  return req.params.key;
};

// Dedicated GSTINAPI.in integration endpoints (encrypted API key, never returned raw)
router.get('/integrations/gstinapi', can('canView'), handle(async (_req, res) => {
  const config = await gstinService.getGstIntegrationConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/gstinapi', can('canEdit'), handle(async (req, res) => {
  const config = await gstinService.saveGstIntegrationConfig(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: gstinService.SETTING_KEY,
    description: `Updated GSTINAPI.in integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/gstinapi/test', can('canEdit'), handle(async (req, res) => {
  const result = await gstinService.testGstConnection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: gstinService.SETTING_KEY,
    description: 'Tested GSTINAPI.in connection successfully using sample GSTIN',
  });
  return res.json(result);
}));

// Dedicated WhatsApp Business integration endpoints
router.get('/integrations/whatsapp', can('canView'), handle(async (_req, res) => {
  const config = await messagingService.getWhatsAppConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/whatsapp', can('canEdit'), handle(async (req, res) => {
  const config = await messagingService.saveWhatsAppConfig(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: `Updated WhatsApp Business integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/whatsapp/test', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.testWhatsAppConnection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: 'Tested WhatsApp Business connection successfully',
  });
  return res.json(result);
}));

// Dedicated MSG91 SMS integration endpoints
router.get('/integrations/msg91', can('canView'), handle(async (_req, res) => {
  const config = await messagingService.getMsg91ConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/msg91', can('canEdit'), handle(async (req, res) => {
  const config = await messagingService.saveMsg91Config(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.MSG91_KEY,
    description: `Updated MSG91 SMS integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/msg91/test', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.testMsg91Connection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.MSG91_KEY,
    description: 'Tested MSG91 SMS connection successfully',
  });
  return res.json(result);
}));

router.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmSetting.findMany();
  const safe = rows.filter((r) => !PROTECTED_KEYS.has(r.key));
  return res.json({ settings: Object.fromEntries(safe.map((r) => [r.key, r.value])) });
}));
router.get('/:key', can('canView'), handle(async (req, res) => {
  const key = keyOf(req);
  if (PROTECTED_KEYS.has(key)) throw badRequest('Use the dedicated /settings/integrations/* endpoint for this configuration.');
  return res.json({ key, value: (await crm.crmSetting.findUnique({ where: { key } }))?.value || {} });
}));
router.put('/:key', can('canEdit'), handle(async (req, res) => {
  const key = keyOf(req);
  if (PROTECTED_KEYS.has(key)) throw badRequest('Use the dedicated /settings/integrations/* endpoint for this configuration.');
  const value = req.body?.value ?? req.body ?? {};
  const item = await crm.crmSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Settings', entityType: 'CrmSetting', entityId: key, description: `Updated setting ${key}` });
  return res.json({ item });
}));

module.exports = router;
