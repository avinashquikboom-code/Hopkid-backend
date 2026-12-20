const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, sanitizeAuditPayload } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);
const canViewLogs = requireCrmPermission('settings', 'canView');

const ALLOWED_SORT = { createdAt: '"createdAt"', action: 'action', module: 'module', status: 'status', actorName: '"actorName"', id: 'id' };

const buildWhere = (q) => {
  const params = [];
  const clauses = ['1=1'];
  if (q.module) { params.push(String(q.module).trim()); clauses.push(`LOWER(module) = LOWER($${params.length})`); }
  if (q.action) { params.push(String(q.action).trim()); clauses.push(`LOWER(action) = LOWER($${params.length})`); }
  if (q.status) { params.push(String(q.status).trim()); clauses.push(`LOWER(status) = LOWER($${params.length})`); }
  if (q.userId && Number(q.userId) > 0) { params.push(Number(q.userId)); clauses.push(`"actorId" = $${params.length}`); }
  if (q.branchId && Number(q.branchId) > 0) { params.push(Number(q.branchId)); clauses.push(`"branchId" = $${params.length}`); }
  if (q.fromDate) { params.push(`${String(q.fromDate).slice(0, 10)}T00:00:00.000Z`); clauses.push(`"createdAt" >= $${params.length}::timestamptz`); }
  if (q.toDate) { params.push(`${String(q.toDate).slice(0, 10)}T23:59:59.999Z`); clauses.push(`"createdAt" <= $${params.length}::timestamptz`); }
  if (q.search && String(q.search).trim()) {
    params.push(`%${String(q.search).trim()}%`);
    const p = `$${params.length}`;
    clauses.push(`(COALESCE("actorName", '') ILIKE ${p} OR description ILIKE ${p} OR module ILIKE ${p} OR action ILIKE ${p} OR COALESCE("entityType", '') ILIKE ${p} OR COALESCE("entityId", '') ILIKE ${p} OR COALESCE("ipAddress", '') ILIKE ${p})`);
  }
  return { whereSql: clauses.join(' AND '), params };
};

const formatLog = (row, branchMap) => ({
  id: row.id,
  actorUserId: row.actorId,
  actorName: row.actorName || 'System',
  action: row.action,
  module: row.module,
  entityType: row.entityType,
  entityId: row.entityId,
  description: row.description,
  oldValues: row.oldValues ? sanitizeAuditPayload(row.oldValues) : null,
  newValues: row.newValues ? sanitizeAuditPayload(row.newValues) : null,
  status: row.status || 'SUCCESS',
  ipAddress: row.ipAddress || null,
  userAgent: row.userAgent || null,
  branchId: row.branchId || null,
  branchName: row.branchId && branchMap ? branchMap.get(row.branchId)?.name || null : null,
  requestId: row.requestId || null,
  metadata: row.metadata ? sanitizeAuditPayload(row.metadata) : {},
  createdAt: row.createdAt,
});

router.get('/', canViewLogs, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = (page - 1) * limit;
    const sortCol = ALLOWED_SORT[String(req.query.sortBy)] || '"createdAt"';
    const sortDir = String(req.query.sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const { whereSql, params } = buildWhere(req.query);

    const [countRes, listRes, branchRes] = await Promise.all([
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmAuditLog" WHERE ${whereSql}`, params),
      crmPool.query(`SELECT * FROM "CrmAuditLog" WHERE ${whereSql} ORDER BY ${sortCol} ${sortDir}, id DESC LIMIT ${limit} OFFSET ${offset}`, params),
      crmPool.query(`SELECT id, name, code FROM "CrmBranch"`),
    ]);
    const branchMap = new Map(branchRes.rows.map((b) => [b.id, b]));
    const total = countRes.rows[0].c;
    const data = {
      items: listRes.rows.map((r) => formatLog(r, branchMap)),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
    return res.json({ success: true, data, ...data });
  } catch (err) {
    return next(err);
  }
});

router.get('/stats', canViewLogs, async (req, res, next) => {
  try {
    const { whereSql, params } = buildWhere(req.query);
    const [tot, suc, fail, login, byMod, byActor, acts, mods] = await Promise.all([
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmAuditLog" WHERE ${whereSql}`, params),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmAuditLog" WHERE ${whereSql} AND status = 'SUCCESS'`, params),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmAuditLog" WHERE ${whereSql} AND status = 'FAILURE'`, params),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmAuditLog" WHERE ${whereSql} AND action IN ('LOGIN_SUCCESS', 'LOGIN_FAILURE', 'LOGOUT', 'SESSION_EXPIRED')`, params),
      crmPool.query(`SELECT module, COUNT(*)::int AS count FROM "CrmAuditLog" WHERE ${whereSql} GROUP BY module ORDER BY count DESC LIMIT 12`, params),
      crmPool.query(`SELECT "actorId" AS "actorId", "actorName" AS "actorName", COUNT(*)::int AS count FROM "CrmAuditLog" WHERE ${whereSql} AND "actorName" IS NOT NULL GROUP BY "actorId", "actorName" ORDER BY count DESC LIMIT 8`, params),
      crmPool.query(`SELECT DISTINCT action FROM "CrmAuditLog" ORDER BY action ASC`),
      crmPool.query(`SELECT DISTINCT module FROM "CrmAuditLog" ORDER BY module ASC`),
    ]);

    const stats = {
      totalActivities: tot.rows[0].c,
      successCount: suc.rows[0].c,
      failedCount: fail.rows[0].c,
      loginEvents: login.rows[0].c,
      byModule: byMod.rows,
      mostActiveUsers: byActor.rows,
      filterOptions: { actions: acts.rows.map((r) => r.action), modules: mods.rows.map((r) => r.module) },
    };
    return res.json({ success: true, data: stats, ...stats });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', canViewLogs, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ success: false, error: 'Invalid activity log id' });
    const resLog = await crmPool.query(`SELECT * FROM "CrmAuditLog" WHERE id = $1 LIMIT 1`, [id]);
    if (!resLog.rows[0]) return res.status(404).json({ success: false, error: 'Activity log not found' });
    const branchRes = resLog.rows[0].branchId
      ? await crmPool.query(`SELECT id, name, code FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [resLog.rows[0].branchId])
      : { rows: [] };
    const branchMap = branchRes.rows[0] ? new Map([[branchRes.rows[0].id, branchRes.rows[0]]]) : null;
    const item = formatLog(resLog.rows[0], branchMap);
    return res.json({ success: true, data: item, item });
  } catch (err) {
    return next(err);
  }
});

const rejectMutations = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  return res.status(405).json({ success: false, error: 'Activity logs are append-only and cannot be modified or deleted directly' });
};
router.all('/', rejectMutations);
router.all('/:id', rejectMutations);

module.exports = router;
