/** Sizes, size groups, colours and custom attributes (Products > Attributes). */
const express = require('express');
const { crm } = require('../../../database');
const { ok, created, handle } = require('../../../common/http/respond');
const { conflict, notFound } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const taxonomy = require('../../catalog/taxonomy.service');

const router = express.Router();

const FIELDS = {
  label: f.string({ required: true, max: 60 }),
  code: f.string({ max: 40, nullable: true }),
  displayOrder: f.int(),
  isActive: f.bool(),
  colorHex: f.string({ pattern: /^#[0-9a-f]{3,8}$/i, message: 'Please enter a colour like #3C9F89.' }),
  swatchUrl: f.string({ max: 500, nullable: true }),
  sizeGroupId: f.string({ max: 40, nullable: true }),
  sizeGroupName: f.string({ max: 100, nullable: true }),
};

/** Products store the label itself, so label and value are always the same text. */
const read = (body, options) => {
  const { label, code, displayOrder, isActive, colorHex, swatchUrl, sizeGroupId, sizeGroupName } = parseFields(
    { ...body, label: body?.label ?? body?.value ?? body?.name },
    FIELDS,
    options
  );
  return {
    name: label,
    ...(code !== undefined ? { code: code ? code.trim().toUpperCase() : null } : {}),
    active: isActive === undefined ? undefined : Number(isActive),
    ...(displayOrder === undefined ? {} : { sort_order: displayOrder }),
    ...(colorHex ? { hex_code: colorHex } : {}),
    ...(swatchUrl !== undefined ? { swatchUrl } : {}),
    ...(sizeGroupId !== undefined ? { sizeGroupId } : {}),
    ...(sizeGroupName !== undefined ? { sizeGroupName } : {}),
  };
};

for (const collection of ['sizes', 'colors']) {
  router.get(`/${collection}`, can('products.view'), handle(async (req, res) => {
    const activeOnly = String(req.query.activeOnly || '').toLowerCase() === 'true' || String(req.query.isActive || '').toLowerCase() === 'true';
    const search = String(req.query.search || '').trim().toLowerCase();
    const rows = (await taxonomy.listAll(collection, { activeOnly }))
      .filter((r) => !search || `${r.label} ${r.code || ''}`.toLowerCase().includes(search))
      .sort((a, b) => a.displayOrder - b.displayOrder || a.label.localeCompare(b.label));
    return ok(res, rows);
  }));
  router.post(`/${collection}`, can('products.create'), handle(async (req, res) => created(res, await taxonomy.create(collection, read(req.body)))));
  router.put(`/${collection}/:id`, can('products.update'), handle(async (req, res) =>
    ok(res, await taxonomy.update(collection, idOf(req.params.id), read(req.body, { partial: true })))));
  router.delete(`/${collection}/:id`, can('products.delete'), handle(async (req, res) => {
    await taxonomy.remove(collection, idOf(req.params.id));
    return ok(res, null, { message: 'Deleted' });
  }));
}

// Shared Size Groups (CrmMasterRecord collection: 'size-groups')
const SIZE_GROUPS = 'size-groups';
const toSizeGroup = (row) => ({
  id: String(row.id),
  name: row.name,
  code: row.code,
  description: row.data?.description || null,
  isActive: row.active === 1,
  active: row.active,
  createdAt: row.createdAt,
});

router.get('/size-groups', can('products.view'), handle(async (req, res) => {
  const activeOnly = String(req.query.activeOnly || '').toLowerCase() === 'true' || String(req.query.isActive || '').toLowerCase() === 'true';
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: SIZE_GROUPS, ...(activeOnly ? { active: 1 } : {}) },
    orderBy: { name: 'asc' },
  });
  return ok(res, rows.map(toSizeGroup));
}));
router.post('/size-groups', can('products.create'), handle(async (req, res) => {
  const { name, description, isActive } = parseFields(req.body, {
    name: f.string({ required: true, max: 100 }),
    description: f.string({ max: 500, nullable: true }),
    isActive: f.bool(),
  });
  if (await crm.crmMasterRecord.findFirst({ where: { collection: SIZE_GROUPS, name: { equals: name, mode: 'insensitive' } } })) {
    throw conflict(`Size group "${name}" already exists.`);
  }
  const saved = await crm.crmMasterRecord.create({
    data: { collection: SIZE_GROUPS, name, active: isActive === false ? 0 : 1, data: { description: description || null } },
  });
  return created(res, toSizeGroup(saved));
}));
router.put('/size-groups/:id', can('products.update'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: SIZE_GROUPS } });
  if (!existing) throw notFound('Size group not found.');
  const { name, description, isActive } = parseFields(req.body, {
    name: f.string({ max: 100 }),
    description: f.string({ max: 500, nullable: true }),
    isActive: f.bool(),
  }, { partial: true });
  if (name && await crm.crmMasterRecord.findFirst({ where: { collection: SIZE_GROUPS, id: { not: id }, name: { equals: name, mode: 'insensitive' } } })) {
    throw conflict(`Size group "${name}" already exists.`);
  }
  const saved = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      ...(name !== undefined ? { name } : {}),
      ...(isActive !== undefined ? { active: Number(isActive) } : {}),
      data: { ...(existing.data || {}), ...(description !== undefined ? { description } : {}) },
    },
  });
  return ok(res, toSizeGroup(saved));
}));
router.delete('/size-groups/:id', can('products.delete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: SIZE_GROUPS } });
  if (!existing) throw notFound('Size group not found.');
  await crm.crmMasterRecord.delete({ where: { id } });
  return ok(res, null, { message: 'Deleted' });
}));

// Dynamic Product Attributes (CrmMasterRecord collection: 'product-attributes')
const ATTRIBUTES = 'product-attributes';
const ATTR_TYPES = ['TEXT', 'NUMBER', 'BOOLEAN', 'SELECT', 'MULTI_SELECT', 'COLOR', 'SIZE'];
const toAttribute = (row) => ({
  id: String(row.id),
  name: row.name,
  code: row.code,
  type: row.data?.type || 'TEXT',
  isActive: row.active === 1,
  active: row.active,
  values: Array.isArray(row.data?.values) ? row.data.values : [],
  createdAt: row.createdAt,
});

router.get('/', can('products.view'), handle(async (req, res) => {
  const activeOnly = String(req.query.activeOnly || '').toLowerCase() === 'true' || String(req.query.isActive || '').toLowerCase() === 'true';
  return ok(
    res,
    (await crm.crmMasterRecord.findMany({ where: { collection: ATTRIBUTES, ...(activeOnly ? { active: 1 } : {}) }, orderBy: { name: 'asc' } })).map(toAttribute)
  );
}));
router.post('/', can('products.create'), handle(async (req, res) => {
  const { name, type, values, isActive } = parseFields(req.body, {
    name: f.string({ required: true, max: 80 }),
    type: f.oneOf(ATTR_TYPES, { default: 'TEXT' }),
    values: f.list({ of: f.string({ max: 80 }), max: 200 }),
    isActive: f.bool(),
  });
  if (await crm.crmMasterRecord.findFirst({ where: { collection: ATTRIBUTES, name: { equals: name, mode: 'insensitive' } } })) {
    throw conflict(`"${name}" already exists.`);
  }
  const code = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const saved = await crm.crmMasterRecord.create({
    data: { collection: ATTRIBUTES, name, code, active: isActive === false ? 0 : 1, data: { type, values: values || [] } },
  });
  return created(res, toAttribute(saved));
}));
router.put('/:id', can('products.update'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: ATTRIBUTES } });
  if (!existing) throw notFound('Attribute not found.');
  const { name, type, values, isActive } = parseFields(req.body, {
    name: f.string({ max: 80 }),
    type: f.oneOf(ATTR_TYPES),
    values: f.list({ of: f.string({ max: 80 }), max: 200 }),
    isActive: f.bool(),
  }, { partial: true });
  if (name && await crm.crmMasterRecord.findFirst({ where: { collection: ATTRIBUTES, id: { not: id }, name: { equals: name, mode: 'insensitive' } } })) {
    throw conflict(`"${name}" already exists.`);
  }
  const saved = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      ...(name !== undefined ? { name } : {}),
      ...(isActive !== undefined ? { active: Number(isActive) } : {}),
      data: {
        ...(existing.data || {}),
        ...(type !== undefined ? { type } : {}),
        ...(values !== undefined ? { values } : {}),
      },
    },
  });
  return ok(res, toAttribute(saved));
}));
router.patch('/:id/status', can('products.update'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: ATTRIBUTES } });
  if (!existing) throw notFound('Attribute not found.');
  const nextActive = req.body?.isActive === undefined ? 1 - existing.active : Number(Boolean(req.body.isActive));
  const saved = await crm.crmMasterRecord.update({ where: { id }, data: { active: nextActive } });
  return ok(res, toAttribute(saved));
}));
router.delete('/:id', can('products.delete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: ATTRIBUTES } });
  if (!existing) throw notFound('Attribute not found.');
  await crm.crmMasterRecord.delete({ where: { id } });
  return ok(res, null, { message: 'Deleted' });
}));

module.exports = router;
