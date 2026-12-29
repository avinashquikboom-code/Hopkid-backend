/** Category Master routes: listing, filtering, commission management, CRUD & Excel export. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { idOf, isBlank } = require('../../../common/validators/fields');
const taxonomy = require('../../catalog/taxonomy.service');
const { requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
const can = (action) => requireCrmPermission('masters', action);

const dataOf = (row) => (row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

const formatCategory = (row) => {
  const d = dataOf(row);
  const commission = Number.isFinite(Number(d.commission)) ? Number(d.commission) : 0;
  return {
    id: row.id,
    code: row.code || null,
    name: row.name,
    slug: d.slug || null,
    description: d.description || null,
    commission,
    commission_percent: commission,
    createdBy: d.createdBy || d.created_by || 'Admin',
    created_by: d.createdBy || d.created_by || 'Admin',
    updatedBy: d.updatedBy || d.updated_by || null,
    updated_by: d.updatedBy || d.updated_by || null,
    isActive: row.active === 1,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const parseCommission = (raw, fallback = 0) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw badRequest('Commission must be a valid number between 0 and 100.');
  }
  return Number(n.toFixed(2));
};

const parseIsActive = (body, fallback = true) => {
  if (body.isActive !== undefined) {
    if (typeof body.isActive === 'boolean') return body.isActive;
    return ['1', 'true', 'yes'].includes(String(body.isActive).toLowerCase());
  }
  if (body.active !== undefined) {
    if (typeof body.active === 'boolean') return body.active;
    return ['1', 'true', 'yes'].includes(String(body.active).toLowerCase());
  }
  return fallback;
};

const csvCell = (val) => {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const buildWhere = (q = {}) => {
  const where = { collection: 'categories' };
  const search = String(q.search ?? '').trim();
  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { code: { contains: search, mode: 'insensitive' } },
    ];
  }
  if (q.isActive === 'true' || q.isActive === '1' || q.active === '1') where.active = 1;
  else if (q.isActive === 'false' || q.isActive === '0' || q.active === '0') where.active = 0;
  return where;
};

router.get('/export', can('canView'), handle(async (req, res) => {
  const rows = await crm.crmMasterRecord.findMany({
    where: buildWhere(req.query),
    orderBy: { name: 'asc' },
  });
  const header = ['Category Name', 'Commission (%)', 'Created By', 'Created On', 'Is Active'];
  const lines = [header.map(csvCell).join(',')];
  for (const row of rows) {
    const c = formatCategory(row);
    const createdOn = c.createdAt ? new Date(c.createdAt).toLocaleDateString('en-IN') : '';
    lines.push([c.name, c.commission, c.createdBy, createdOn, c.isActive ? 'Yes' : 'No'].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Masters:categories',
    entityType: 'CrmMasterRecord',
    description: `Exported ${rows.length} category record(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-categories-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const where = buildWhere(req.query);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? req.query.pageSize) || 10));
  const skip = (page - 1) * limit;
  const sortOrder = String(req.query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const sortField = ['name', 'active', 'createdAt', 'id'].includes(req.query.sortBy) ? req.query.sortBy : 'id';

  const [rows, total] = await Promise.all([
    crm.crmMasterRecord.findMany({
      where,
      orderBy: { [sortField]: sortOrder },
      skip,
      take: limit,
    }),
    crm.crmMasterRecord.count({ where }),
  ]);

  return res.json({
    items: rows.map(formatCategory),
    total,
    page,
    limit,
    pageSize: limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: idOf(req.params.id), collection: 'categories' } });
  if (!row) throw notFound('Category not found.');
  return res.json({ item: formatCategory(row) });
}));

router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.name ?? '').trim();
  if (isBlank(name)) throw badRequest('Category Name is required.');
  const commission = parseCommission(body.commission ?? body.commission_percent, 0);
  const isActive = parseIsActive(body, true);

  const created = await taxonomy.create('categories', {
    name,
    code: body.code ? String(body.code).trim() : null,
    active: isActive ? 1 : 0,
    commission,
    description: body.description ? String(body.description).trim() : null,
    createdBy: req.crmUser?.name || req.crmUser?.username || 'Admin',
  });
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(created.id), collection: 'categories' } });
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Masters:categories',
    entityType: 'CrmMasterRecord',
    entityId: Number(created.id),
    description: `Created category "${name}" (commission: ${commission}%, active: ${isActive ? 'Yes' : 'No'})`,
  });
  return res.status(201).json({ success: true, item: formatCategory(row) });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const catId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: catId, collection: 'categories' } });
  if (!existing) throw notFound('Category not found.');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  if (isBlank(name)) throw badRequest('Category Name is required.');
  const prevData = dataOf(existing);
  const prevCommission = Number.isFinite(Number(prevData.commission)) ? Number(prevData.commission) : 0;
  const commission = parseCommission(body.commission ?? body.commission_percent, prevCommission);
  const isActive = parseIsActive(body, existing.active === 1);

  const updatedBy = req.crmUser?.name || req.crmUser?.username || 'Admin';
  await taxonomy.update('categories', catId, {
    name,
    code: body.code !== undefined ? (body.code ? String(body.code).trim() : null) : existing.code,
    active: isActive ? 1 : 0,
    commission,
    description: body.description !== undefined ? (body.description ? String(body.description).trim() : null) : prevData.description,
    updatedBy,
    updated_by: updatedBy,
  });

  const updated = await crm.crmMasterRecord.findFirst({ where: { id: catId, collection: 'categories' } });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:categories',
    entityType: 'CrmMasterRecord',
    entityId: catId,
    description: `Updated category "${existing.name}" → "${name}" (commission: ${prevCommission}% → ${commission}%, active: ${existing.active === 1 ? 'Yes' : 'No'} → ${isActive ? 'Yes' : 'No'})`,
  });
  return res.json({ success: true, item: formatCategory(updated) });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const catId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: catId, collection: 'categories' } });
  if (!existing) throw notFound('Category not found.');

  // Also check sub-categories collection referencing this category
  const allSubs = await crm.crmMasterRecord.findMany({ where: { collection: 'sub-categories' } });
  const linkedSubs = allSubs.filter((s) => {
    const d = dataOf(s);
    return Number(d.category_id ?? d.categoryId) === catId;
  }).length;
  if (linkedSubs > 0) {
    throw conflict(`${existing.name} is used by ${linkedSubs} sub-categor${linkedSubs === 1 ? 'y' : 'ies'}. Remove or reassign them first.`);
  }

  await taxonomy.remove('categories', catId);
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Masters:categories',
    entityType: 'CrmMasterRecord',
    entityId: catId,
    description: `Deleted category "${existing.name}"`,
  });
  return res.json({ ok: true, success: true });
}));

module.exports = router;
