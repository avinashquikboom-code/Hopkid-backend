const express = require('express');
const { ok, created, handle } = require('../../../common/http/respond');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { f, idOf } = require('../../../common/validators/fields');
const { requirePermission } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const store = require('../../settings/store.service');
const payments = require('../../settings/payment.service');
const shipping = require('../../settings/shippingAdmin.service');
const { checkGateway } = require('../../settings/gatewayCheck');

const router = express.Router();
const view = requirePermission('store_settings.view');
const manage = requirePermission('store_settings.manage');
const id = (req) => idOf(req.params.id);
// Requests here can hold gateway keys and courier passwords.
router.use(auditChanges('Store Settings', { logBody: false }));

for (const key of ['general', 'gst']) {
  router.get(`/${key}`, view, handle(async (_req, res) => ok(res, await store.getSettings(key))));
  router.put(`/${key}`, manage, handle(async (req, res) => ok(res, await store.updateSettings(key, req.body))));
}
const logoField = (req) => (f.oneOf(['logo', 'favicon']).convert(req.query.type || 'logo', 'type') === 'favicon' ? 'faviconUrl' : 'logoUrl');
router.post('/general/logo', manage, singleImage, handle(async (req, res) => {
  const { url } = await saveImage(req);
  return ok(res, { ...(await store.saveSettings('general', { [logoField(req)]: url })), url });
}));
router.delete('/general/logo', manage, handle(async (req, res) => ok(res, await store.saveSettings('general', { [logoField(req)]: null }))));

router.get('/payments', view, handle(async (_req, res) => ok(res, await payments.overview())));
router.put('/payments', manage, handle(async (req, res) => ok(res, await payments.updateGateway(req.body))));
router.put('/payments/methods/:id', manage, handle(async (req, res) => ok(res, await payments.updateMethod(id(req), req.body))));
router.post('/payments/gateways/:id/test', manage, handle(async (req, res) => {
  const result = await checkGateway(await payments.getGateway(req.params.id));
  return ok(res, { ...result, success: result.ok }, { message: result.message });
}));

router.get('/shipping/zones', view, handle(async (req, res) => ok(res, await shipping.listZones(req.query))));
router.post('/shipping/zones', manage, handle(async (req, res) => created(res, await shipping.createZone(req.body))));
router.put('/shipping/zones/:id', manage, handle(async (req, res) => ok(res, await shipping.updateZone(id(req), req.body))));
router.patch('/shipping/zones/:id/status', manage, handle(async (req, res) => ok(res, await shipping.updateZone(id(req), { isActive: req.body?.isActive }))));
router.delete('/shipping/zones/:id', manage, handle(async (req, res) => {
  await shipping.deleteZone(id(req));
  return ok(res, null, { message: 'Shipping zone deleted' });
}));
router.get('/shipping/methods', view, handle(async (_req, res) => ok(res, await shipping.listMethods())));
router.put('/shipping/methods/:id', manage, handle(async (req, res) => ok(res, await shipping.updateMethod(id(req), req.body))));
router.get('/shipping/courier-partners', view, handle(async (_req, res) => ok(res, await shipping.listCouriers())));
router.put('/shipping/courier-partners/:id', manage, handle(async (req, res) => ok(res, await shipping.updateCourier(id(req), req.body))));
router.post('/shipping/calculate', view, handle(async (req, res) => ok(res, await shipping.calculate(req.body))));

module.exports = router;
