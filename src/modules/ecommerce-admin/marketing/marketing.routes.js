const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const campaigns = require('../../marketing/campaign.service');
const notifications = require('./notifications.service');

const router = express.Router();
const view = requirePermission('marketing.view');
const manage = requirePermission('marketing.manage');
const id = (req) => idOf(req.params.id);
router.use(auditChanges('Marketing'));

router.get('/campaigns', view, handle(async (req, res) => okPage(res, await campaigns.listAdmin(req.query))));
router.get('/campaigns/stats', view, handle(async (_req, res) => ok(res, await campaigns.stats())));
router.post('/campaigns/upload', manage, singleImage, handle(async (req, res) => {
  const file = await saveImage(req);
  return created(res, { ...file, imageUrl: file.url });
}));
router.post('/campaigns', manage, handle(async (req, res) => created(res, await campaigns.create(req.body))));
router.put('/campaigns/:id', manage, handle(async (req, res) => ok(res, await campaigns.update(id(req), req.body))));
router.patch('/campaigns/:id/publish', manage, handle(async (req, res) => ok(res, await campaigns.publish(id(req)))));
router.patch('/campaigns/:id/pause', manage, handle(async (req, res) => ok(res, await campaigns.pause(id(req)))));
router.patch('/campaigns/:id/archive', manage, handle(async (req, res) => ok(res, await campaigns.archive(id(req)))));
router.post('/campaigns/:id/duplicate', manage, handle(async (req, res) => created(res, await campaigns.duplicate(id(req)))));
router.delete('/campaigns/:id', manage, handle(async (req, res) => {
  await campaigns.remove(id(req));
  return ok(res, null, { message: 'Campaign deleted' });
}));

router.get('/notifications', view, handle(async (req, res) => okPage(res, await notifications.list(req.query))));
router.get('/notifications/stats', view, handle(async (_req, res) => ok(res, await notifications.stats())));
router.get('/notifications/export', view, handle(async (req, res) =>
  sendCsv(res, 'notifications', [
    ['Name', (n) => n.name], ['Channel', (n) => n.channelType], ['Audience', (n) => n.audienceType], ['Status', (n) => n.status], ['Sent', (n) => n.sentCount], ['Delivered', (n) => n.deliveredCount],
    ['Failed', (n) => n.failedCount], ['Created', (n) => n.createdAt],
  ], await notifications.exportRows(req.query))));
router.post('/notifications', manage, handle(async (req, res) => created(res, await notifications.create(req.body))));
router.post('/notifications/:id/send', manage, handle(async (req, res) => ok(res, await notifications.send(id(req)))));
// Sending later needs the same provider as sending now.
router.post('/notifications/:id/schedule', manage, handle(async (req, res) => ok(res, await notifications.send(id(req)))));
router.patch('/notifications/:id/cancel', manage, handle(async (req, res) => ok(res, await notifications.cancel(id(req)))));
router.post('/notifications/:id/duplicate', manage, handle(async (req, res) => created(res, await notifications.duplicate(id(req)))));
router.get('/notifications/:id/analytics', view, handle(async (req, res) => ok(res, await notifications.analytics(id(req)))));
router.get('/notifications/:id/delivery-logs', view, handle(async (req, res) => okPage(res, await notifications.deliveryLogs(id(req), req.query))));

router.get('/templates', view, handle(async (_req, res) => ok(res, await notifications.listTemplates())));
router.post('/templates', manage, handle(async (req, res) => created(res, await notifications.createTemplate(req.body))));

module.exports = router;
