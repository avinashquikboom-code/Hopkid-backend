const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('settings', action);
const keyOf = (req) => {
  if (!/^[\w.-]{1,60}$/.test(req.params.key)) throw badRequest('Unknown setting.');
  return req.params.key;
};

router.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmSetting.findMany();
  return res.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}));
router.get('/:key', can('canView'), handle(async (req, res) => {
  const key = keyOf(req);
  return res.json({ key, value: (await crm.crmSetting.findUnique({ where: { key } }))?.value || {} });
}));
router.put('/:key', can('canEdit'), handle(async (req, res) => {
  const key = keyOf(req);
  const value = req.body?.value ?? req.body ?? {};
  const item = await crm.crmSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Settings', entityType: 'CrmSetting', entityId: key, description: `Updated setting ${key}` });
  return res.json({ item });
}));

module.exports = router;
