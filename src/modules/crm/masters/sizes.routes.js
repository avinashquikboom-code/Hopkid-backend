/**
 * Size Master API
 * Reuses CrmMasterRecord (collection = 'sizes').
 * Checks CrmVariant.size_name before deletion and soft-deactivates if referenced.
 */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { idOf } = require('../../../common/validators/fields');
const taxonomy = require('../../catalog/taxonomy.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const COLLECTION = 'sizes';
const router = express.Router();
router.use(authenticateCrm);

const can = (action) => requireCrmPermission('inventory', action);
const actorOf = (req) => req.crmUser?.name || req.crmUser?.username || 'System';

function present(row, variantCount = 0) {
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  return {
    id: row.id,
    name: row.name,
    sizeName: row.name,
    code: row.code || null,
    shortCode: row.code || null,
    sort_order: d.sort_order ?? null,
    active: row.active,
    isActive: row.active === 1,
    createdBy: d.createdBy || 'System',
    updatedBy: d.updatedBy || d.createdBy || 'System',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    variantCount,
  };
}

async function getVariantCounts(rows) {
  const variants = await crm.crmVariant.findMany({ select: { size_name: true } });
  const bySize = new Map();
  for (const v of variants) {
    const key = String(v.size_name || '').trim().toLowerCase();
    if (!key) continue;
    bySize.set(key, (bySize.get(key) || 0) + 1);
  }
  const map = new Map();
  for (const r of rows) {
    map.set(r.id, bySize.get(String(r.name || '').trim().toLowerCase()) || 0);
  }
  return map;
}

async function findSize(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!row) throw notFound('Size not found.');
  return row;
}

async function ensureUnique(name, code, excludeId = null) {
  const dupName = await crm.crmMasterRecord.findFirst({
    where: {
      collection: COLLECTION,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (dupName) throw conflict(`Size "${name}" already exists.`);

  if (code) {
    const dupCode = await crm.crmMasterRecord.findFirst({
      where: {
        collection: COLLECTION,
        code: { equals: code, mode: 'insensitive' },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (dupCode) throw conflict(`Short Code "${code}" is already used by another size.`);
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

router.get('/export', can('canView'), handle(async (req, res) => {
  const rows = await crm.crmMasterRecord.findMany({ where: buildWhere(req.query), orderBy: { name: 'asc' } });
  const counts = await getVariantCounts(rows);
  const items = rows.map((r) => present(r, counts.get(r.id) || 0));
  return res.json({ success: true, items, total: items.length });
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const where = buildWhere(req.query);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 10));
  const skip = (page - 1) * limit;

  const [total, rows] = await Promise.all([
    crm.crmMasterRecord.count({ where }),
    crm.crmMasterRecord.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
  ]);

  const counts = await getVariantCounts(rows);
  const items = rows.map((r) => present(r, counts.get(r.id) || 0));
  return res.json({ success: true, items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const row = await findSize(idOf(req.params.id));
  const counts = await getVariantCounts([row]);
  const item = present(row, counts.get(row.id) || 0);
  return res.json({ success: true, item, data: item });
}));

router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.sizeName ?? body.name ?? '').trim();
  if (!name) throw badRequest('Size Name is required.');
  if (name.length > 60) throw badRequest('Size Name must be 60 characters or fewer.');
  const rawCode = String(body.shortCode ?? body.code ?? '').trim();
  const code = rawCode ? rawCode.toUpperCase().slice(0, 20) : null;
  const active = body.isActive !== undefined ? (body.isActive ? 1 : 0) : body.active !== undefined ? (Number(body.active) === 1 ? 1 : 0) : 1;
  const actor = actorOf(req);

  await ensureUnique(name, code);

  const created = await crm.crmMasterRecord.create({
    data: {
      collection: COLLECTION,
      name,
      code,
      active,
      data: { sort_order: body.sort_order ?? null, createdBy: actor, updatedBy: actor },
    },
  });

  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Masters:sizes',
    entityType: 'CrmMasterRecord',
    entityId: String(created.id),
    description: `Created size "${name}"`,
  });

  const item = present(created);
  return res.status(201).json({ success: true, message: 'Size created successfully.', item, data: item });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findSize(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const name = body.sizeName !== undefined || body.name !== undefined ? String(body.sizeName ?? body.name ?? '').trim() : existing.name;
  if (!name) throw badRequest('Size Name is required.');
  if (name.length > 60) throw badRequest('Size Name must be 60 characters or fewer.');
  const rawCode = body.shortCode !== undefined || body.code !== undefined ? String(body.shortCode ?? body.code ?? '').trim() : existing.code || '';
  const code = rawCode ? rawCode.toUpperCase().slice(0, 20) : null;
  const active = body.isActive !== undefined ? (body.isActive ? 1 : 0) : body.active !== undefined ? (Number(body.active) === 1 ? 1 : 0) : existing.active;
  const actor = actorOf(req);

  await ensureUnique(name, code, id);

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: { name, code, active, data: { ...prev, createdBy: prev.createdBy || 'System', updatedBy: actor } },
  });

  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:sizes',
    entityType: 'CrmMasterRecord',
    entityId: String(updated.id),
    description: `Updated size "${updated.name}"`,
  });

  const counts = await getVariantCounts([updated]);
  const item = present(updated, counts.get(updated.id) || 0);
  return res.json({ success: true, message: 'Size updated successfully.', item, data: item });
}));

router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findSize(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const nextActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : req.body?.active !== undefined ? (Number(req.body.active) === 1 ? 1 : 0) : 1 - existing.active;

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: { active: nextActive, data: { ...prev, updatedBy: actorOf(req) } },
  });
  const item = present(updated);
  return res.json({ success: true, item, data: item });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findSize(id);
  const counts = await getVariantCounts([existing]);
  const variantCount = counts.get(id) || 0;

  if (variantCount > 0) {
    const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
    await crm.crmMasterRecord.update({
      where: { id },
      data: { active: 0, data: { ...prev, updatedBy: actorOf(req) } },
    });
    await recordCrmAudit({
      req,
      action: 'UPDATE',
      module: 'Masters:sizes',
      entityType: 'CrmMasterRecord',
      entityId: String(id),
      description: `Deactivated size "${existing.name}" (referenced by ${variantCount} variant(s))`,
    });
    return res.json({
      success: true,
      ok: true,
      inUse: true,
      deactivated: true,
      message: `Size is referenced by ${variantCount} product variant(s). It has been deactivated instead of deleted.`,
    });
  }

  try {
    await taxonomy.remove(COLLECTION, id);
  } catch {
    await crm.crmMasterRecord.delete({ where: { id } });
  }
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Masters:sizes',
    entityType: 'CrmMasterRecord',
    entityId: String(id),
    description: `Deleted size "${existing.name}"`,
  });
  return res.json({ success: true, ok: true, inUse: false, deleted: true, message: 'Size deleted successfully.' });
}));

module.exports = router;
