/** Admin routes for dynamic Size Guide / Size Chart Management. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const sizeGuides = require('../../catalog/sizeGuides.service');

const router = express.Router();
router.use(auditChanges('Size Guides'));
const id = (req) => idOf(req.params.id);

router.get('/', can('categories.view', 'products.view'), handle(async (req, res) =>
  okPage(res, await sizeGuides.listAdmin(req.query))));
router.get('/:id', can('categories.view', 'products.view'), handle(async (req, res) =>
  ok(res, await sizeGuides.getById(id(req)))));
router.post('/', can('categories.create'), handle(async (req, res) =>
  created(res, await sizeGuides.create(req.body || {}))));
router.put('/:id', can('categories.update'), handle(async (req, res) =>
  ok(res, await sizeGuides.update(id(req), req.body || {}))));
router.patch('/:id/status', can('categories.update'), handle(async (req, res) =>
  ok(res, await sizeGuides.setStatus(id(req), req.body?.isActive))));
router.post('/:id/image', can('categories.update'), singleImage, handle(async (req, res) => {
  await sizeGuides.getById(id(req));
  const file = await saveImage(req);
  return ok(res, { ...(await sizeGuides.setImage(id(req), file.url, 'desktop')), url: file.url });
}));
router.post('/:id/mobile-image', can('categories.update'), singleImage, handle(async (req, res) => {
  await sizeGuides.getById(id(req));
  const file = await saveImage(req);
  return ok(res, { ...(await sizeGuides.setImage(id(req), file.url, 'mobile')), url: file.url });
}));
router.delete('/:id/image', can('categories.update'), handle(async (req, res) => {
  const target = String(req.query.target || 'desktop').toLowerCase() === 'mobile' ? 'mobile' : 'desktop';
  return ok(res, await sizeGuides.setImage(id(req), null, target));
}));
router.post('/:id/assign-category', can('categories.update'), handle(async (req, res) =>
  ok(res, await sizeGuides.assignCategory(id(req), req.body?.categoryId, Boolean(req.body?.isSubcategory)))));
router.post('/:id/assign-product', can('categories.update'), handle(async (req, res) =>
  ok(res, await sizeGuides.assignProduct(id(req), req.body?.productId))));
router.delete('/:id', can('categories.delete'), handle(async (req, res) => {
  await sizeGuides.remove(id(req), { force: req.query.force === 'true' });
  return ok(res, null, { message: 'Size guide deleted.' });
}));

module.exports = router;
