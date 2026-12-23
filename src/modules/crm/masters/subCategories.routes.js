/** Sub Category Master routes: listing, filtering, commission management, CRUD & Excel export. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { idOf, isBlank } = require('../../../common/validators/fields');
const { requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
const can = (action) => requireCrmPermission('masters', action);

const dataOf = (row) => (row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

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

const formatSubCategory = (row, catById = new Map()) => {
  const d = dataOf(row);
  const categoryId = Number(d.category_id ?? d.categoryId) || null;
  const cat = categoryId ? catById.get(categoryId) : null;
  const commission = Number.isFinite(Number(d.commission ?? d.commission_percent))
    ? Number(d.commission ?? d.commission_percent)
    : 0;
  return {
    id: row.id,
    code: row.code || null,
    name: row.name,
    categoryId,
    category_id: categoryId,
    categoryName: cat?.name || d.category_name || d.categoryName || '—',
    category_name: cat?.name || d.category_name || d.categoryName || '—',
    categoryActive: cat ? cat.active === 1 : true,
    commission,
    commission_percent: commission,
    createdBy: d.createdBy || d.created_by || 'Admin',
    created_by: d.createdBy || d.created_by || 'Admin',
    isActive: row.active === 1,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

async function loadFilteredSubCategories(query = {}) {
  const [subRows, catRows] = await Promise.all([
    crm.crmMasterRecord.findMany({ where: { collection: 'sub-categories' }, orderBy: { id: 'desc' } }),
    crm.crmMasterRecord.findMany({ where: { collection: 'categories' } }),
  ]);
  const catById = new Map(catRows.map((c) => [c.id, c]));
  const items = subRows.map((r) => formatSubCategory(r, catById));

  const search = String(query.search ?? '').trim().toLowerCase();
  const filterCatId = Number(query.categoryId ?? query.category_id) || null;
  const isActiveParam = query.isActive ?? query.active;

  let filtered = items;
  if (search) {
    filtered = filtered.filter(
      (s) =>
        s.name.toLowerCase().includes(search) ||
        s.categoryName.toLowerCase().includes(search) ||
        (s.code || '').toLowerCase().includes(search)
    );
  }
  if (filterCatId) {
    filtered = filtered.filter((s) => s.categoryId === filterCatId);
  }
  if (isActiveParam === 'true' || isActiveParam === '1') {
    filtered = filtered.filter((s) => s.isActive);
  } else if (isActiveParam === 'false' || isActiveParam === '0') {
    filtered = filtered.filter((s) => !s.isActive);
  }

  const sortOrder = String(query.sortOrder || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  const sortBy = String(query.sortBy || 'id');
  filtered.sort((a, b) => {
    if (sortBy === 'name') return a.name.localeCompare(b.name) * sortOrder;
    if (sortBy === 'categoryName') return a.categoryName.localeCompare(b.categoryName) * sortOrder;
    if (sortBy === 'commission') return (a.commission - b.commission) * sortOrder;
    if (sortBy === 'createdAt') return (new Date(a.createdAt || 0) - new Date(b.createdAt || 0)) * sortOrder;
    return (a.id - b.id) * sortOrder;
  });

  return filtered;
}

router.get('/export', can('canView'), handle(async (req, res) => {
  const rows = await loadFilteredSubCategories(req.query);
  const header = ['Category Name', 'Sub Category Name', 'Commission (%)', 'Created By', 'Created On', 'Is Active'];
  const lines = [header.map(csvCell).join(',')];
  for (const s of rows) {
    const createdOn = s.createdAt ? new Date(s.createdAt).toLocaleDateString('en-IN') : '';
    lines.push([s.categoryName, s.name, s.commission, s.createdBy, createdOn, s.isActive ? 'Yes' : 'No'].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Masters:sub-categories',
    entityType: 'CrmMasterRecord',
    description: `Exported ${rows.length} sub-category record(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-subcategories-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const filtered = await loadFilteredSubCategories(req.query);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? req.query.pageSize) || 10));
  const skip = (page - 1) * limit;
  return res.json({
    items: filtered.slice(skip, skip + limit),
    total: filtered.length,
    page,
    limit,
    pageSize: limit,
    totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
  });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const subId = idOf(req.params.id);
  const row = await crm.crmMasterRecord.findFirst({ where: { id: subId, collection: 'sub-categories' } });
  if (!row) throw notFound('Sub Category not found.');
  const catId = Number(dataOf(row).category_id ?? dataOf(row).categoryId) || null;
  const cat = catId ? await crm.crmMasterRecord.findFirst({ where: { id: catId, collection: 'categories' } }) : null;
  return res.json({ item: formatSubCategory(row, cat ? new Map([[cat.id, cat]]) : new Map()) });
}));

async function assertUniqueSub(name, categoryId, exceptId = 0) {
  const all = await crm.crmMasterRecord.findMany({ where: { collection: 'sub-categories' } });
  const clash = all.find((r) => {
    if (r.id === exceptId) return false;
    const d = dataOf(r);
    const rCatId = Number(d.category_id ?? d.categoryId) || null;
    return r.name.toLowerCase() === name.toLowerCase() && rCatId === (categoryId || null);
  });
  if (clash) throw conflict(`Sub Category "${name}" already exists in the selected category.`, { code: 'DUPLICATE' });
}

router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.name ?? '').trim();
  if (isBlank(name)) throw badRequest('Sub Category Name is required.');

  const categoryId = Number(body.categoryId ?? body.category_id);
  if (!Number.isInteger(categoryId) || categoryId <= 0) throw badRequest('Category Name is required.');
  const category = await crm.crmMasterRecord.findFirst({ where: { id: categoryId, collection: 'categories' } });
  if (!category) throw badRequest('Selected category was not found.');
  if (category.active !== 1) throw badRequest('Selected category is inactive and cannot be used for new sub-categories.');

  const commission = parseCommission(body.commission ?? body.commission_percent, 0);
  const isActive = parseIsActive(body, true);
  await assertUniqueSub(name, categoryId);

  const created = await crm.crmMasterRecord.create({
    data: {
      collection: 'sub-categories',
      name,
      code: body.code ? String(body.code).trim() : null,
      active: isActive ? 1 : 0,
      data: {
        category_id: categoryId,
        categoryId,
        category_name: category.name,
        commission,
        commission_percent: commission,
        createdBy: req.crmUser?.name || req.crmUser?.username || 'Admin',
      },
    },
  });
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Masters:sub-categories',
    entityType: 'CrmMasterRecord',
    entityId: created.id,
    description: `Created sub-category "${name}" under "${category.name}" (commission: ${commission}%, active: ${isActive ? 'Yes' : 'No'})`,
  });
  return res.status(201).json({ success: true, item: formatSubCategory(created, new Map([[category.id, category]])) });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const subId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: subId, collection: 'sub-categories' } });
  if (!existing) throw notFound('Sub Category not found.');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const prevData = dataOf(existing);
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  if (isBlank(name)) throw badRequest('Sub Category Name is required.');

  const prevCatId = Number(prevData.category_id ?? prevData.categoryId) || null;
  const categoryId = body.categoryId !== undefined || body.category_id !== undefined
    ? Number(body.categoryId ?? body.category_id)
    : prevCatId;
  if (!Number.isInteger(categoryId) || categoryId <= 0) throw badRequest('Category Name is required.');
  const category = await crm.crmMasterRecord.findFirst({ where: { id: categoryId, collection: 'categories' } });
  if (!category) throw badRequest('Selected category was not found.');

  const prevCommission = Number.isFinite(Number(prevData.commission ?? prevData.commission_percent))
    ? Number(prevData.commission ?? prevData.commission_percent)
    : 0;
  const commission = parseCommission(body.commission ?? body.commission_percent, prevCommission);
  const isActive = parseIsActive(body, existing.active === 1);
  await assertUniqueSub(name, categoryId, subId);

  const updated = await crm.$transaction(async (tx) => {
    const saved = await tx.crmMasterRecord.update({
      where: { id: subId },
      data: {
        name,
        code: body.code !== undefined ? (body.code ? String(body.code).trim() : null) : existing.code,
        active: isActive ? 1 : 0,
        data: {
          ...prevData,
          category_id: categoryId,
          categoryId,
          category_name: category.name,
          commission,
          commission_percent: commission,
        },
      },
    });
    if (name !== existing.name) {
      await tx.crmProduct.updateMany({ where: { sub_category_id: subId }, data: { sub_category_name: name } });
    }
    return saved;
  });

  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:sub-categories',
    entityType: 'CrmMasterRecord',
    entityId: subId,
    description: `Updated sub-category "${existing.name}" → "${name}" (category: ${prevData.category_name || prevCatId} → ${category.name}, commission: ${prevCommission}% → ${commission}%, active: ${existing.active === 1 ? 'Yes' : 'No'} → ${isActive ? 'Yes' : 'No'})`,
  });
  return res.json({ success: true, item: formatSubCategory(updated, new Map([[category.id, category]])) });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const subId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: subId, collection: 'sub-categories' } });
  if (!existing) throw notFound('Sub Category not found.');

  const used = await crm.crmProduct.count({ where: { sub_category_id: subId } });
  if (used > 0) {
    throw conflict(`${existing.name} is used by ${used} product${used === 1 ? '' : 's'}. Reassign them first or make it inactive.`);
  }

  await crm.crmMasterRecord.delete({ where: { id: subId } });
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Masters:sub-categories',
    entityType: 'CrmMasterRecord',
    entityId: subId,
    description: `Deleted sub-category "${existing.name}"`,
  });
  return res.json({ ok: true, success: true });
}));

module.exports = router;
