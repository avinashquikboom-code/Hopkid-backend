/**
 * Size Group Master API
 * Reuses CrmMasterRecord (collection = 'size-groups') and stores actual Size Master IDs
 * in data.sizeIds so size-to-group relationships stay normalized without duplicating sizes.
 */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const COLLECTION = 'size-groups';
const SIZES_COLLECTION = 'sizes';
const router = express.Router();
router.use(authenticateCrm);

const can = (action) => requireCrmPermission('inventory', action);
const actorOf = (req) => req.crmUser?.name || req.crmUser?.username || 'System';

function parseSizeIds(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const ids = [];
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw badRequest('Invalid Size ID selected.');
    if (!seen.has(n)) {
      seen.add(n);
      ids.push(n);
    }
  }
  return ids;
}

async function getSizeMap() {
  const sizes = await crm.crmMasterRecord.findMany({ where: { collection: SIZES_COLLECTION }, orderBy: { name: 'asc' } });
  return new Map(sizes.map((s) => [s.id, { id: s.id, name: s.name, code: s.code || null, active: s.active }]));
}

function present(row, sizeMap) {
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  const sizeIds = Array.isArray(d.sizeIds) ? d.sizeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  const sizes = sizeIds.map((sid) => sizeMap.get(sid)).filter(Boolean);
  return {
    id: row.id,
    name: row.name,
    groupName: row.name,
    code: row.code || null,
    description: d.description || '',
    sizeIds: sizes.map((s) => s.id),
    sizes,
    active: row.active,
    isActive: row.active === 1,
    createdBy: d.createdBy || 'System',
    updatedBy: d.updatedBy || d.createdBy || 'System',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function findGroup(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!row) throw notFound('Size Group not found.');
  return row;
}

async function ensureUniqueName(name, excludeId = null) {
  const dup = await crm.crmMasterRecord.findFirst({
    where: {
      collection: COLLECTION,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (dup) throw conflict(`Size Group "${name}" already exists.`);
}

async function validateSizeIdsExist(sizeIds) {
  if (!sizeIds.length) return;
  const found = await crm.crmMasterRecord.findMany({
    where: { collection: SIZES_COLLECTION, id: { in: sizeIds } },
    select: { id: true },
  });
  if (found.length !== sizeIds.length) {
    throw badRequest('One or more selected sizes do not exist.');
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
  const [rows, sizeMap] = await Promise.all([
    crm.crmMasterRecord.findMany({ where: buildWhere(req.query), orderBy: { name: 'asc' } }),
    getSizeMap(),
  ]);
  const items = rows.map((r) => present(r, sizeMap));
  return res.json({ success: true, items, total: items.length });
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const where = buildWhere(req.query);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 10));
  const skip = (page - 1) * limit;

  const [total, rows, sizeMap] = await Promise.all([
    crm.crmMasterRecord.count({ where }),
    crm.crmMasterRecord.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
    getSizeMap(),
  ]);

  const items = rows.map((r) => present(r, sizeMap));
  return res.json({ success: true, items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const [row, sizeMap] = await Promise.all([findGroup(idOf(req.params.id)), getSizeMap()]);
  const item = present(row, sizeMap);
  return res.json({ success: true, item, data: item });
}));

router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.groupName ?? body.name ?? '').trim();
  if (!name) throw badRequest('Size Group Name is required.');
  if (name.length > 100) throw badRequest('Size Group Name must be 100 characters or fewer.');

  const sizeIds = parseSizeIds(body.sizeIds ?? []);
  await validateSizeIdsExist(sizeIds);
  await ensureUniqueName(name);

  const active = body.isActive !== undefined ? (body.isActive ? 1 : 0) : body.active !== undefined ? (Number(body.active) === 1 ? 1 : 0) : 1;
  const actor = actorOf(req);

  const created = await crm.crmMasterRecord.create({
    data: {
      collection: COLLECTION,
      name,
      code: body.code ? String(body.code).trim().toUpperCase().slice(0, 20) : null,
      active,
      data: {
        description: String(body.description || '').trim(),
        sizeIds,
        createdBy: actor,
        updatedBy: actor,
      },
    },
  });

  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Masters:size-groups',
    entityType: 'CrmMasterRecord',
    entityId: String(created.id),
    description: `Created size group "${name}" with ${sizeIds.length} size(s)`,
  });

  const sizeMap = await getSizeMap();
  const item = present(created, sizeMap);
  return res.status(201).json({ success: true, message: 'Size Group created successfully.', item, data: item });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findGroup(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const name = body.groupName !== undefined || body.name !== undefined ? String(body.groupName ?? body.name ?? '').trim() : existing.name;
  if (!name) throw badRequest('Size Group Name is required.');
  if (name.length > 100) throw badRequest('Size Group Name must be 100 characters or fewer.');

  const sizeIds = body.sizeIds !== undefined ? parseSizeIds(body.sizeIds) : Array.isArray(prev.sizeIds) ? prev.sizeIds : [];
  await validateSizeIdsExist(sizeIds);
  await ensureUniqueName(name, id);

  const active = body.isActive !== undefined ? (body.isActive ? 1 : 0) : body.active !== undefined ? (Number(body.active) === 1 ? 1 : 0) : existing.active;
  const actor = actorOf(req);

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      name,
      active,
      data: {
        ...prev,
        sizeIds,
        description: body.description !== undefined ? String(body.description || '').trim() : prev.description || '',
        createdBy: prev.createdBy || 'System',
        updatedBy: actor,
      },
    },
  });

  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Masters:size-groups',
    entityType: 'CrmMasterRecord',
    entityId: String(updated.id),
    description: `Updated size group "${updated.name}" (${sizeIds.length} size(s))`,
  });

  const sizeMap = await getSizeMap();
  const item = present(updated, sizeMap);
  return res.json({ success: true, message: 'Size Group updated successfully.', item, data: item });
}));

router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findGroup(id);
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const nextActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : req.body?.active !== undefined ? (Number(req.body.active) === 1 ? 1 : 0) : 1 - existing.active;

  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: { active: nextActive, data: { ...prev, updatedBy: actorOf(req) } },
  });
  const sizeMap = await getSizeMap();
  const item = present(updated, sizeMap);
  return res.json({ success: true, item, data: item });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await findGroup(id);
  await crm.crmMasterRecord.delete({ where: { id } });
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Masters:size-groups',
    entityType: 'CrmMasterRecord',
    entityId: String(id),
    description: `Deleted size group "${existing.name}"`,
  });
  return res.json({ success: true, ok: true, deleted: true, message: 'Size Group deleted successfully.' });
}));

module.exports = router;
