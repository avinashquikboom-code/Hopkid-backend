/** Sizes, colours and custom attributes (Products > Attributes). */
const express = require('express');
const { crm } = require('../../../database');
const { ok, created, handle } = require('../../../common/http/respond');
const { conflict } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const taxonomy = require('../../catalog/taxonomy.service');

const router = express.Router();

const FIELDS = {
  label: f.string({ required: true, max: 60 }),
  displayOrder: f.int(),
  isActive: f.bool(),
  colorHex: f.string({ pattern: /^#[0-9a-f]{3,8}$/i, message: 'Please enter a colour like #3C9F89.' }),
};

/** Products store the label itself, so label and value are always the same text. */
const read = (body, options) => {
  const { label, displayOrder, isActive, colorHex } = parseFields({ ...body, label: body?.label ?? body?.value }, FIELDS, options);
  const columns = {
    name: label,
    active: isActive === undefined ? undefined : Number(isActive),
    ...(displayOrder === undefined ? {} : { sort_order: displayOrder }),
    ...(colorHex ? { hex_code: colorHex } : {}),
  };
  return columns;
};

for (const collection of ['sizes', 'colors']) {
  router.get(`/${collection}`, can('products.view'), handle(async (_req, res) =>
    ok(res, (await taxonomy.listAll(collection)).sort((a, b) => a.displayOrder - b.displayOrder || a.label.localeCompare(b.label)))));
  router.post(`/${collection}`, can('products.create'), handle(async (req, res) => created(res, await taxonomy.create(collection, read(req.body)))));
  router.put(`/${collection}/:id`, can('products.update'), handle(async (req, res) =>
    ok(res, await taxonomy.update(collection, idOf(req.params.id), read(req.body, { partial: true })))));
  router.delete(`/${collection}/:id`, can('products.delete'), handle(async (req, res) => {
    await taxonomy.remove(collection, idOf(req.params.id));
    return ok(res, null, { message: 'Deleted' });
  }));
}

const collection = 'product-attributes';
const toAttribute = (row) => ({ id: String(row.id), name: row.name, code: row.code, type: row.data?.type || 'TEXT', isActive: row.active === 1, values: row.data?.values || [], createdAt: row.createdAt });

router.get('/', can('products.view'), handle(async (_req, res) =>
  ok(res, (await crm.crmMasterRecord.findMany({ where: { collection }, orderBy: { name: 'asc' } })).map(toAttribute))));
router.post('/', can('products.create'), handle(async (req, res) => {
  const { name, type } = parseFields(req.body, { name: f.string({ required: true, max: 80 }), type: f.oneOf(['TEXT', 'NUMBER', 'SELECT', 'BOOLEAN'], { default: 'TEXT' }) });
  if (await crm.crmMasterRecord.findFirst({ where: { collection, name: { equals: name, mode: 'insensitive' } } })) throw conflict(`"${name}" already exists.`);
  const code = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return created(res, toAttribute(await crm.crmMasterRecord.create({ data: { collection, name, code, data: { type } } })));
}));

module.exports = router;
