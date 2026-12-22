/** Banner management of the ecommerce admin. Customers read banners at /storefront/banners. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../common/http/respond');
const { idOf } = require('../../common/validators/fields');
const { singleImage, saveImage } = require('../../common/http/upload');
const { authenticateAdmin, requirePermission } = require('../auth/authenticate');
const banners = require('../marketing/banner.service');

const router = express.Router();
const view = requirePermission('marketing.view');
const manage = requirePermission('marketing.manage');
const bannerId = (req) => idOf(req.params.id, 'banner ID');

router.use(authenticateAdmin);
router.get('/', view, handle(async (req, res) => okPage(res, await banners.listAdmin(req.query))));
router.get('/stats', view, handle(async (_req, res) => ok(res, await banners.stats())));
router.post('/upload', manage, singleImage, handle(async (req, res) => created(res, await saveImage(req))));
router.patch('/reorder', manage, handle(async (req, res) => {
  await banners.reorder(req.body?.bannerIds);
  return ok(res, null, { message: 'Banner order updated' });
}));
router.post('/', manage, handle(async (req, res) => created(res, await banners.create(req.body))));
router.put('/:id', manage, handle(async (req, res) => ok(res, await banners.update(bannerId(req), req.body))));
router.patch('/:id/status', manage, handle(async (req, res) => ok(res, await banners.setStatus(bannerId(req), req.body))));
router.post('/:id/duplicate', manage, handle(async (req, res) => created(res, await banners.duplicate(bannerId(req)))));
router.delete('/:id', manage, handle(async (req, res) => {
  await banners.remove(bannerId(req));
  return ok(res, null, { message: 'Banner deleted' });
}));

module.exports = router;
