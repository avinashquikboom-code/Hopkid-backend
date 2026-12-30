/**
 * Delivery Management API routes (CRM Admin master control + read-only Ecom Admin monitoring).
 */
const express = require('express');
const { handle } = require('../../common/http/respond');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../crm/middleware/crmAuth');
const delivery = require('./delivery.service');

const router = express.Router();
router.use(authenticateCrm);

const canView = requireCrmPermission('online_orders', 'canView');
const canEdit = requireCrmPermission('online_orders', 'canEdit');

router.get('/dashboard', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.getDashboardStats()) })));
router.get('/agents', canView, handle(async (req, res) => res.json({ success: true, ...(await delivery.listAgents(req.query)) })));
router.post('/agents', canEdit, handle(async (req, res) => {
  const item = await delivery.createAgent(req.body || {});
  await recordCrmAudit({ req, action: 'CREATE', module: 'Delivery', entityType: 'DeliveryAgent', entityId: item.id, description: `Created delivery agent ${item.name}` });
  return res.status(201).json({ success: true, item });
}));
router.put('/agents/:id', canEdit, handle(async (req, res) => {
  const item = await delivery.updateAgent(req.params.id, req.body || {});
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Delivery', entityType: 'DeliveryAgent', entityId: item.id, description: `Updated delivery agent ${item.name}` });
  return res.json({ success: true, item });
}));
router.post('/agents/:id/location', canEdit, handle(async (req, res) => {
  return res.json({ success: true, ...(await delivery.updateAgentLocation(req.params.id, req.body || {})) });
}));

router.get('/partners', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.listPartners()) })));
router.post('/partners', canEdit, handle(async (req, res) => {
  const item = await delivery.createPartner(req.body || {});
  await recordCrmAudit({ req, action: 'CREATE', module: 'Delivery', entityType: 'DeliveryPartner', entityId: item.id, description: `Created delivery partner ${item.name}` });
  return res.status(201).json({ success: true, item });
}));

router.get('/orders', canView, handle(async (req, res) => res.json({ success: true, ...(await delivery.listOrdersByBucket(req.query.bucket || 'all', req.query)) })));
router.post('/orders/:id/assign', canEdit, handle(async (req, res) => {
  const data = await delivery.assignOrder(req.params.id, req.body?.agentId, { actor: req.crmUser, requestId: req.requestId });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Delivery', entityType: 'OnlineOrder', entityId: req.params.id, description: `Assigned order #${req.params.id} to ${data.agentName}` });
  return res.json({ success: true, ...data });
}));
router.post('/orders/:id/auto-assign', canEdit, handle(async (req, res) => {
  const data = await delivery.autoAssignOrder(req.params.id, { actor: req.crmUser, requestId: req.requestId });
  return res.json({ success: true, ...data });
}));
router.post('/orders/:id/status', canEdit, handle(async (req, res) => {
  const data = await delivery.transitionDelivery(req.params.id, { ...(req.body || {}), actor: req.crmUser, requestId: req.requestId });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Delivery', entityType: 'OnlineOrder', entityId: req.params.id, description: `Updated delivery status to ${req.body?.status}` });
  return res.json({ success: true, ...data });
}));

router.get('/tracking', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.listLiveTracking()) })));
router.get('/cod', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.listCodSettlements()) })));
router.post('/cod/settlements', canEdit, handle(async (req, res) => {
  const item = await delivery.createCodSettlement(req.body || {}, req.crmUser);
  return res.status(201).json({ success: true, item });
}));
router.post('/cod/settlements/:id/approve', canEdit, handle(async (req, res) => {
  return res.json({ success: true, ...(await delivery.approveCodSettlement(req.params.id, req.crmUser)) });
}));

router.get('/charges', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.listCharges()) })));
router.post('/charges', canEdit, handle(async (req, res) => res.status(201).json({ success: true, item: await delivery.saveCharge(req.body || {}) })));
router.get('/reports', canView, handle(async (_req, res) => res.json({ success: true, ...(await delivery.getReports()) })));
router.get('/settings', canView, handle(async (_req, res) => res.json({ success: true, settings: await delivery.getSettings() })));
router.put('/settings', canEdit, handle(async (req, res) => res.json({ success: true, settings: await delivery.saveSettings(req.body || {}) })));

module.exports = router;
