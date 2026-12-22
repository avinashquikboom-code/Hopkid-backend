/** The activity log of the CRM. It can only be read. */
const express = require('express');
const { crm } = require('../../../database');
const { redact } = require('../../../common/logging');
const { handle } = require('../../../common/http/respond');
const { ApiError } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const { searchIn, findOr404 } = require('../shared/records');

const router = express.Router();
router.use(authenticateCrm);
const canView = requireCrmPermission('settings', 'canView');

const SORT_FIELDS = ['createdAt', 'action', 'module', 'status', 'actorName', 'id'];
const LOGIN_ACTIONS = ['LOGIN_SUCCESS', 'LOGIN_FAILURE', 'LOGOUT', 'SESSION_EXPIRED'];

/** Dates are days in India, like in the rest of the CRM. */
const startOfDay = (value) => {
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00+05:30`);
  return Number.isNaN(date.getTime()) ? null : date;
};

function buildWhere(query) {
  const where = searchIn(query.search, 'actorName', 'description', 'module', 'action', 'entityType', 'entityId', 'ipAddress');
  for (const key of ['module', 'action', 'status']) if (query[key]) where[key] = { equals: String(query[key]).trim(), mode: 'insensitive' };
  if (Number(query.userId) > 0) where.actorId = Number(query.userId);
  if (Number(query.branchId) > 0) where.branchId = Number(query.branchId);
  const [from, to] = [startOfDay(query.fromDate), startOfDay(query.toDate)];
  if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lt: new Date(to.getTime() + 86400000) } : {}) };
  return where;
}

const branchNames = async () => new Map((await crm.crmBranch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));

const toLog = ({ actorId, ...log }, branches) => ({
  ...log,
  actorUserId: actorId,
  actorName: log.actorName || 'System',
  branchName: branches.get(log.branchId) ?? null,
  oldValues: log.oldValues && redact(log.oldValues),
  newValues: log.newValues && redact(log.newValues),
  metadata: redact(log.metadata || {}),
});

router.get('/', canView, handle(async (req, res) => {
  const sortBy = SORT_FIELDS.includes(req.query.sortBy) ? req.query.sortBy : 'createdAt';
  const orderBy = [{ [sortBy]: String(req.query.sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];
  const [{ rows, meta: pagination }, branches] = await Promise.all([findPage(crm.crmAuditLog, req.query, { where: buildWhere(req.query), orderBy }), branchNames()]);
  const data = { items: rows.map((row) => toLog(row, branches)), pagination };
  return res.json({ success: true, data, ...data });
}));

router.get('/stats', canView, handle(async (req, res) => {
  const where = buildWhere(req.query);
  const logs = crm.crmAuditLog;
  const count = (extra) => logs.count({ where: { AND: [where, extra] } });
  const [totalActivities, successCount, failedCount, loginEvents, modules, actors, actions] = await Promise.all([
    count({}),
    count({ status: 'SUCCESS' }),
    count({ status: 'FAILURE' }),
    count({ action: { in: LOGIN_ACTIONS } }),
    logs.groupBy({ by: ['module'], where, _count: { id: true }, orderBy: { _count: { id: 'desc' } }, take: 12 }),
    logs.groupBy({ by: ['actorId', 'actorName'], where: { AND: [where, { actorName: { not: null } }] }, _count: { id: true }, orderBy: { _count: { id: 'desc' } }, take: 8 }),
    logs.groupBy({ by: ['action', 'module'] }),
  ]);
  const unique = (key) => [...new Set(actions.map((row) => row[key]))].sort();
  const stats = {
    totalActivities,
    successCount,
    failedCount,
    loginEvents,
    byModule: modules.map((m) => ({ module: m.module, count: m._count.id })),
    mostActiveUsers: actors.map((a) => ({ actorId: a.actorId, actorName: a.actorName, count: a._count.id })),
    filterOptions: { actions: unique('action'), modules: unique('module') },
  };
  return res.json({ success: true, data: stats, ...stats });
}));

router.get('/:id', canView, handle(async (req, res) => {
  const item = toLog(await findOr404(crm.crmAuditLog, { id: idOf(req.params.id, 'activity log') }, 'Activity log'), await branchNames());
  return res.json({ success: true, data: item, item });
}));

router.all(['/', '/:id'], () => {
  throw new ApiError(405, 'Activity logs are append-only and cannot be modified or deleted directly');
});

module.exports = router;
