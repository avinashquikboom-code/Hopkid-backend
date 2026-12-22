/** Categories and brands. Both have the same routes. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const taxonomy = require('../../catalog/taxonomy.service');

const url = f.string({ max: 1000, nullable: true });
const SHARED = {
  name: f.string({ required: true, max: 120 }),
  code: f.string({ max: 60 }),
  slug: f.string({ max: 160 }),
  description: f.string({ max: 5000, nullable: true }),
  displayOrder: f.int(),
  isActive: f.bool(),
  isFeatured: f.bool(),
};
const FIELDS = {
  categories: { ...SHARED, parentId: f.int({ min: 1, nullable: true }), showOnWebsite: f.bool(), showOnCustomerApp: f.bool(), imageUrl: url },
  brands: { ...SHARED, websiteUrl: url, logoUrl: url, bannerUrl: url },
};

function createTaxonomyRouter(collection, imagePath) {
  const router = express.Router();
  router.use(auditChanges(collection === 'brands' ? 'Brands' : 'Categories'));
  const id = (req) => idOf(req.params.id);
  const read = (body, options) => {
    const { isActive, ...input } = parseFields(body, FIELDS[collection], options);
    return { ...input, ...(isActive === undefined ? {} : { active: Number(isActive) }) };
  };

  router.get('/', can('categories.view', 'products.view'), handle(async (req, res) => okPage(res, await taxonomy.adminList(collection, req.query))));
  router.get('/stats', can('categories.view'), handle(async (_req, res) => ok(res, await taxonomy.stats(collection))));
  router.post('/', can('categories.create'), handle(async (req, res) => created(res, await taxonomy.create(collection, read(req.body)))));
  router.put('/:id', can('categories.update'), handle(async (req, res) => ok(res, await taxonomy.update(collection, id(req), read(req.body, { partial: true })))));
  router.patch('/:id/status', can('categories.update'), handle(async (req, res) =>
    ok(res, await taxonomy.update(collection, id(req), { active: Number(f.bool().convert(req.body?.isActive)) }))));
  router.post(`/:id/${imagePath}`, can('categories.update'), singleImage, handle(async (req, res) => {
    await taxonomy.getRow(collection, id(req));
    const file = await saveImage(req);
    return ok(res, { ...(await taxonomy.setImage(collection, id(req), file.url)), url: file.url });
  }));
  router.delete('/:id', can('categories.delete'), handle(async (req, res) => {
    await taxonomy.remove(collection, id(req));
    return ok(res, null, { message: 'Deleted' });
  }));
  return router;
}

module.exports = { categoriesRouter: createTaxonomyRouter('categories', 'image'), brandsRouter: createTaxonomyRouter('brands', 'logo') };
