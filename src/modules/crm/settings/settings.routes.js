const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const gstinService = require('../contacts/gstin.service');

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

router.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmSetting.findMany();
  const safe = rows.filter((r) => r.key !== gstinService.SETTING_KEY);
  return res.json({ settings: Object.fromEntries(safe.map((r) => [r.key, r.value])) });
}));
router.get('/:key', can('canView'), handle(async (req, res) => {
  const key = keyOf(req);
  if (key === gstinService.SETTING_KEY) throw badRequest('Use /settings/integrations/gstinapi for GSTINAPI configuration.');
  return res.json({ key, value: (await crm.crmSetting.findUnique({ where: { key } }))?.value || {} });
}));
router.put('/:key', can('canEdit'), handle(async (req, res) => {
  const key = keyOf(req);
  if (key === gstinService.SETTING_KEY) throw badRequest('Use /settings/integrations/gstinapi for GSTINAPI configuration.');
  const value = req.body?.value ?? req.body ?? {};
  const item = await crm.crmSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Settings', entityType: 'CrmSetting', entityId: key, description: `Updated setting ${key}` });
  return res.json({ item });
}));

module.exports = router;
