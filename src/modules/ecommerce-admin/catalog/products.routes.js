const express = require('express');
const { crm } = require('../../../database');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { sendCsv } = require('../../../common/http/csv');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { f, idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const catalog = require('../../catalog/product.service');
const productCodes = require('../../catalog/productCodes.service');
const products = require('./products.service');
const attributesRoutes = require('./attributes.routes');

const router = express.Router();
router.use(auditChanges('Products'));
const productId = (req) => idOf(req.params.id, 'product ID');
const imageId = (req) => idOf(req.params.imageId, 'image ID');

router.use('/attributes', attributesRoutes);

router.get('/', can('products.view'), handle(async (req, res) => okPage(res, await products.list(req.query))));
router.get('/next-codes', can('products.view'), handle(async (_req, res) => ok(res, await productCodes.previewNextCodes())));
router.get('/stats', can('products.view'), handle(async (_req, res) => ok(res, await products.stats())));
router.get('/export', can('products.view'), handle(async (req, res) =>
  sendCsv(res, 'products', [
    ['Name', (p) => p.name], ['SKU', (p) => p.primarySku], ['Barcode', (p) => p.primaryBarcode], ['Category', (p) => p.category?.name], ['Brand', (p) => p.brand?.name],
    ['MRP', (p) => p.mrp], ['Selling price', (p) => p.basePrice], ['Stock', (p) => p.totalStock], ['Variants', (p) => p.variantCount], ['Status', (p) => p.status],
  ], await products.exportRows(req.query))));

router.post('/', can('products.create'), handle(async (req, res) => created(res, await products.create(req.body, req.admin))));
router.post('/bulk-archive', can('products.delete'), handle(async (req, res) => {
  const ids = f.list().convert(req.body?.ids ?? [], 'ids').map((id) => idOf(id, 'product ID'));
  if (!ids.length) throw badRequest('Select at least one product.');
  const { count } = await catalog.archiveProducts(ids);
  return ok(res, { archivedCount: count }, { message: `${count} products archived` });
}));

router.get('/:id', can('products.view'), handle(async (req, res) => ok(res, await products.get(productId(req)))));
router.put('/:id', can('products.update'), handle(async (req, res) => ok(res, await products.update(productId(req), req.body, req.admin))));
router.delete('/:id', can('products.delete'), handle(async (req, res) => {
  await catalog.getProduct(productId(req));
  await catalog.archiveProducts([productId(req)]);
  return ok(res, null, { message: 'Product archived' });
}));
router.post('/:id/duplicate', can('products.create'), handle(async (req, res) => {
  const copy = await catalog.duplicateProduct(productId(req), req.admin.name);
  return created(res, await products.get(copy.id));
}));

router.post('/:id/images', can('products.update'), singleImage, handle(async (req, res) => {
  const id = productId(req);
  await catalog.getProduct(id);
  const image = await catalog.addImage(id, await saveImage(req), req.body?.isPrimary === 'true');
  return created(res, products.toImage(image));
}));
router.patch('/:id/images/reorder', can('products.update'), handle(async (req, res) => {
  const ids = f.list().convert(req.body?.imageIds ?? [], 'imageIds').map((id) => idOf(id, 'image ID'));
  return ok(res, (await catalog.reorderImages(productId(req), ids)).map(products.toImage));
}));
router.patch('/:id/images/:imageId/primary', can('products.update'), handle(async (req, res) => {
  await catalog.findImage(productId(req), imageId(req));
  return ok(res, (await catalog.reorderImages(productId(req), [imageId(req)])).map(products.toImage));
}));
router.patch('/:id/images/:imageId', can('products.update'), singleImage, handle(async (req, res) => {
  await catalog.findImage(productId(req), imageId(req));
  const file = await saveImage(req);
  return ok(res, products.toImage(await crm.productImage.update({ where: { id: imageId(req) }, data: { url: file.url, file_name: file.fileName } })));
}));
router.delete('/:id/images/:imageId', can('products.update'), handle(async (req, res) => {
  await catalog.removeImage(productId(req), imageId(req));
  return ok(res, null, { message: 'Image removed' });
}));

module.exports = router;
