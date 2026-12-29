/**
 * Department Master API
 * Reuses CrmMasterRecord (collection = 'departments') so Products, Sales Item Register,
 * Reports, and Employees share a single source of truth with zero duplicate tables.
 */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const COLLECTION = 'departments';
const router = express.Router();
router.use(authenticateCrm);

const can = (action) => requireCrmPermission('masters', action);
const actorOf = (req) => req.crmUser?.name || req.crmUser?.username || 'System';

function parseCommission(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw badRequest('Commission percentage must be a valid number.');
  if (n < 0 || n > 100) throw badRequest('Commission percentage must be between 0 and 100.');
  return Math.round(n * 100) / 100;
}

function present(row, counts = { employeeCount: 0, productCount: 0 }) {
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  const comm = d.commissionPercentage ?? d.commission_percentage ?? d.commission ?? null;
  const commissionPercentage = comm !== null && comm !== '' && Number.isFinite(Number(comm)) ? Number(comm) : null;
  return {
    id: row.id,
    code: row.code || null,
    name: row.name,
    departmentName: row.name,
    description: d.description || '',
    commissionPercentage,
    commission: commissionPercentage,
    active: row.active,
    isActive: row.active === 1,
    createdBy: d.createdBy || 'System',
    updatedBy: d.updatedBy || d.createdBy || 'System',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    employeeCount: counts.employeeCount || 0,
    productCount: counts.productCount || 0,
  };
}

async function getDependencyCounts(rows) {
  const [employees, products] = await Promise.all([
    crm.crmEmployee.findMany({ select: { department: true } }),
    crm.crmProduct.findMany({ select: { department_id: true } }),
  ]);

  const empByName = new Map();
  for (const e of employees) {
    const key = String(e.department || '').trim().toLowerCase();
    if (!key) continue;
    empByName.set(key, (empByName.get(key) || 0) + 1);
  }

  const prodById = new Map();
  for (const p of products) {
    if (!p.department_id) continue;
    const id = Number(p.department_id);
    prodById.set(id, (prodById.get(id) || 0) + 1);
  }

  const out = new Map();
  for (const r of rows) {
    const nameKey = String(r.name || '').trim().toLowerCase();
    out.set(r.id, {
      employeeCount: (empByName.get(nameKey) || 0) + (empByName.get(String(r.id)) || 0),
      productCount: prodById.get(r.id) || 0,
    });
  }
  return out;
}

async function findDepartment(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!row) throw notFound('Department not found.');
  return row;
}

async function ensureUniqueName(name, excludeId = null) {
  const existing = await crm.crmMasterRecord.findFirst({
    where: {
      collection: COLLECTION,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, name: true },
  });
  if (existing) {
    throw conflict(`Department "${name}" already exists.`);
  }
}

function buildWhere(query) {
  const where = { collection: COLLECTION };
  const search = String(query.search || '').trim();
  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { code: { contains: search, mode: 'insensitive' } },
    ];
  }
  const activeParam = query.isActive ?? query.active;
  if (activeParam === '1' || activeParam === 'true') where.active = 1;
  else if (activeParam === '0' || activeParam === 'false') where.active = 0;
  return where;
}

// GET /export
router.get('/export', can('canView'), handle(async (req, res) => {
  const rows = await crm.crmMasterRecord.findMany({ where: buildWhere(req.query), orderBy: { name: 'asc' } });
  const counts = await getDependencyCounts(rows);
  const items = rows.map((r) => present(r, counts.get(r.id)));
  return res.json({ success: true, items, total: items.length });
}));

// GET /
router.get('/', can('canView'), handle(async (req, res) => {
  const where = buildWhere(req.query);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 10));
  const skip = (page - 1) * limit;

  const [total, rows] = await Promise.all([
    crm.crmMasterRecord.count({ where }),
    crm.crmMasterRecord.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
  ]);

  const counts = await getDependencyCounts(rows);
  const items = rows.map((r) => present(r, counts.get(r.id)));
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return res.json({
    success: true,
    items,
    total,
    page,
    limit,
    totalPages,
  });
}));

// GET /:id
router.get('/:id', can('canView'), handle(async (req, res) => {
  const row = await findDepartment(idOf(req.params.id));
  const counts = await getDependencyCounts([row]);
  const item = present(row, counts.get(row.id));
  return res.json({ success: true, item, data: item });
}));

// POST /
router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const departmentName = String(body.departmentName ?? body.name ?? '').trim();
  if (!departmentName) throw badRequest('Department Name is required.');
  if (departmentName.length > 120) throw badRequest('Department Name must be 120 characters or fewer.');

  const commissionPercentage = parseCommission(body.commissionPercentage ?? body.commission);
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : body.active !== undefined ? Number(body.active) === 1 : true;
  const description = String(body.description || '').trim();
  const code = body.code ? String(body.code).trim().toUpperCase().slice(0, 20) : null;
  const actor = actorOf(req);

  const created = await crmTransaction(async (tx) => {
    const dup = await tx.crmMasterRecord.findFirst({
      where: { collection: COLLECTION, name: { equals: departmentName, mode: 'insensitive' } },
      select: { id: true },
    });
    if (dup) throw conflict(`Department "${departmentName}" already exists.`);
    return tx.crmMasterRecord.create({
      data: {
        collection: COLLECTION,
        name: departmentName,
        code,
        active: isActive ? 1 : 0,
        data: {
          description,
          commissionPercentage,
          createdBy: actor,
          updatedBy: actor,
        },
      },
    });
  });

  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Masters:departments',
    entityType: 'CrmMasterRecord',
    entityId: String(created.id),
    description: `Created department "${created.name}"${commissionPercentage !== null ? ` (${commissionPercentage}% commission)` : ''}`,
  });

  const item = present(created);
  return res.status(201).json({ success: true, message: 'Department created successfully.', item, data: item });
}));

// PUT /:id
router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findDepartment(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const departmentName =
    body.departmentName !== undefined || body.name !== undefined
      ? String(body.departmentName ?? body.name ?? '').trim()
      : existing.name;
  if (!departmentName) throw badRequest('Department Name is required.');
  if (departmentName.length > 120) throw badRequest('Department Name must be 120 characters or fewer.');

  await ensureUniqueName(departmentName, id);

  const commissionPercentage =
    body.commissionPercentage !== undefined || body.commission !== undefined
      ? parseCommission(body.commissionPercentage ?? body.commission)
      : prev.commissionPercentage ?? null;
  const active =
    body.isActive !== undefined
      ? (body.isActive ? 1 : 0)
      : body.active !== undefined
        ? (Number(body.active) === 1 ? 1 : 0)
        : existing.active;
  const description = body.description !== undefined ? String(body.description || '').trim() : prev.description || '';
  const code = body.code !== undefined ? (body.code ? String(body.code).trim().toUpperCase().slice(0, 20) : null) : existing.code;
  const actor = actorOf(req);

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      name: departmentName,
      code,
      active,
      data: {
        ...prev,
        description,
        commissionPercentage,
        createdBy: prev.createdBy || 'System',
        updatedBy: actor,
      },
    },
  });

  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:departments',
    entityType: 'CrmMasterRecord',
    entityId: String(updated.id),
    description: `Updated department "${updated.name}"`,
  });

  const counts = await getDependencyCounts([updated]);
  const item = present(updated, counts.get(updated.id));
  return res.json({ success: true, message: 'Department updated successfully.', item, data: item });
}));

// PATCH /:id/status
router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findDepartment(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const nextActive =
    req.body?.isActive !== undefined
      ? (req.body.isActive ? 1 : 0)
      : req.body?.active !== undefined
        ? (Number(req.body.active) === 1 ? 1 : 0)
        : 1 - existing.active;

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      active: nextActive,
      data: { ...prev, updatedBy: actorOf(req) },
    },
  });

  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:departments',
    entityType: 'CrmMasterRecord',
    entityId: String(updated.id),
    description: `${nextActive === 1 ? 'Activated' : 'Deactivated'} department "${updated.name}"`,
  });

  const item = present(updated);
  return res.json({ success: true, item, data: item });
}));

// DELETE /:id (soft-deactivates if referenced by employees or products)
router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findDepartment(id);
  const countsMap = await getDependencyCounts([existing]);
  const counts = countsMap.get(id) || { employeeCount: 0, productCount: 0 };

  if (counts.employeeCount > 0 || counts.productCount > 0) {
    const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
    await crm.crmMasterRecord.update({
      where: { id },
      data: { active: 0, data: { ...prev, updatedBy: actorOf(req) } },
    });
    await recordCrmAudit({
      req,
      action: 'UPDATE',
      module: 'Masters:departments',
      entityType: 'CrmMasterRecord',
      entityId: String(id),
      description: `Deactivated department "${existing.name}" (in use by ${counts.employeeCount} employee(s), ${counts.productCount} product(s))`,
    });
    return res.json({
      success: true,
      ok: true,
      inUse: true,
      deactivated: true,
      message: `Department is referenced by ${counts.employeeCount} employee(s) and ${counts.productCount} product(s). It has been deactivated instead of deleted.`,
    });
  }

  await crm.crmMasterRecord.delete({ where: { id } });
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Masters:departments',
    entityType: 'CrmMasterRecord',
    entityId: String(id),
    description: `Deleted department "${existing.name}"`,
  });

  return res.json({ success: true, ok: true, inUse: false, deleted: true, message: 'Department deleted successfully.' });
}));

module.exports = router;
