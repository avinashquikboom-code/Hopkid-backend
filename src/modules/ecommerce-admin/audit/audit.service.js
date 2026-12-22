/** Activity log of the ecommerce admin. */
const { main } = require('../../../database');
const { logger, redact } = require('../../../common/logging');
const { clientInfo } = require('../../../common/security/tokens');
const { notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');

const json = (value) => (value === undefined || value === null ? undefined : redact(JSON.parse(JSON.stringify(value))));

/** Writes one entry. A failure is logged and never stops the request. */
async function recordAdminAudit({ req, actor = req?.admin, action, module, entityType, entityId, description, before, after, metadata = {}, status = 'SUCCESS', errorCode }) {
  try {
    await main.ecomAuditLog.create({
      data: {
        actorUserId: actor?.id ?? null,
        actorName: actor?.name ?? null,
        actorEmail: actor?.email ?? null,
        actorRole: actor?.role ?? null,
        action,
        module,
        entityType,
        entityId: entityId === undefined || entityId === null ? null : String(entityId),
        description,
        beforeData: json(before),
        afterData: json(after),
        metadata: json(metadata),
        ...clientInfo(req),
        requestMethod: req.method,
        apiRoute: req.originalUrl.split('?')[0],
        requestId: req.requestId,
        status,
        errorCode,
      },
    });
  } catch (err) {
    logger.error('Failed to save the admin activity log', { category: 'AUDIT_PERSIST_ERROR', module, action, errorMessage: err.message });
  }
}

const ACTIONS = { POST: 'CREATE', PUT: 'UPDATE', PATCH: 'UPDATE', DELETE: 'DELETE' };
const words = (text) => text.replace(/[-_]/g, ' ');

/**
 * Logs every change made through the routes of one module, after the response is sent, so a new
 * route can't be forgotten. The path tells what happened: "POST /12/approve" is APPROVE.
 * Pass logBody: false where the request can hold keys and passwords.
 */
const auditChanges = (module, { logBody = true } = {}) => (req, res, next) => {
  if (!ACTIONS[req.method]) return next();
  const parts = req.path.split('/').filter(Boolean);
  const entityId = parts.find((p) => /^\d+$/.test(p));
  const step = parts.at(-1);
  const hasStep = entityId && step && !/^\d+$/.test(step) && req.method !== 'DELETE';
  const action = hasStep && req.method === 'POST' ? step.toUpperCase().replace(/-/g, '_') : ACTIONS[req.method];
  const body = req.body;

  res.on('finish', () => {
    if (!req.admin) return;
    const failed = res.statusCode >= 400;
    recordAdminAudit({
      req,
      action,
      module,
      entityType: module,
      entityId,
      description: `${failed ? 'Tried to ' : ''}${words(action.toLowerCase())} ${words(parts.filter((p) => !/^\d+$/.test(p) && (p !== step || !hasStep || req.method !== 'POST')).join(' ')) || words(module.toLowerCase())}${entityId ? ` #${entityId}` : ''}`,
      after: logBody && body && Object.keys(body).length ? body : undefined,
      status: failed ? 'FAILURE' : 'SUCCESS',
      errorCode: failed ? String(res.statusCode) : undefined,
    });
  });
  return next();
};

const toLog = ({ actorName, actorEmail, actorRole, ...log }) => ({
  ...log,
  id: String(log.id),
  actorUserId: log.actorUserId ? String(log.actorUserId) : null,
  actorNameSnapshot: actorName,
  actorEmailSnapshot: actorEmail,
  actorRoleSnapshot: actorRole,
});

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

function dateRange(query) {
  const start = query.startDate ? new Date(query.startDate) : null;
  const end = query.endDate ? new Date(query.endDate) : null;
  const range = {};
  if (start && !Number.isNaN(+start)) range.gte = start;
  // A day without a time means the whole day.
  if (end && !Number.isNaN(+end)) range[DATE_ONLY.test(query.endDate) ? 'lt' : 'lte'] = DATE_ONLY.test(query.endDate) ? new Date(+end + DAY_MS) : end;
  return Object.keys(range).length ? range : undefined;
}

function buildWhere(query) {
  const contains = { contains: String(query.search || ''), mode: 'insensitive' };
  return {
    module: query.module || undefined,
    action: query.action || undefined,
    status: query.status || undefined,
    actorUserId: Number(query.userId) || undefined,
    createdAt: dateRange(query),
    ...(query.search ? { OR: [{ description: contains }, { actorName: contains }, { actorEmail: contains }, { entityId: contains }, { requestId: contains }] } : {}),
  };
}

const SORTS = ['createdAt', 'action', 'module', 'status', 'actorName'];

async function listLogs(query) {
  const orderBy = { [SORTS.includes(query.sortBy) ? query.sortBy : 'createdAt']: query.sortOrder === 'asc' ? 'asc' : 'desc' };
  const { rows, meta } = await findPage(main.ecomAuditLog, query, { where: buildWhere(query), orderBy: [orderBy, { id: 'desc' }] });
  return { data: rows.map(toLog), meta };
}

const exportLogs = async (query) =>
  (await main.ecomAuditLog.findMany({ where: buildWhere(query), orderBy: { id: 'desc' }, take: 10000, omit: { beforeData: true, afterData: true, metadata: true } })).map(toLog);

async function getLog(id) {
  const log = await main.ecomAuditLog.findUnique({ where: { id } });
  if (!log) throw notFound('Activity not found.');
  return toLog(log);
}

const SECURITY_MODULES = ['Authentication', 'Users', 'Roles', 'Data Reset'];

async function logStats() {
  const count = (where) => main.ecomAuditLog.count({ where });
  const [totalActivities, userLogins, createOperations, updateOperations, deleteOperations, securityEvents, failedOperations] = await Promise.all([
    count(),
    count({ action: 'LOGIN' }),
    count({ action: 'CREATE' }),
    count({ action: 'UPDATE' }),
    count({ action: 'DELETE' }),
    count({ module: { in: SECURITY_MODULES }, action: { not: 'LOGIN' } }),
    count({ status: 'FAILURE' }),
  ]);
  return { totalActivities, userLogins, createOperations, updateOperations, deleteOperations, securityEvents, failedOperations };
}

async function filterOptions() {
  const distinct = async (field) => (await main.ecomAuditLog.groupBy({ by: [field], orderBy: { [field]: 'asc' } })).map((g) => g[field]);
  const [modules, actions, statuses, users] = await Promise.all([
    distinct('module'),
    distinct('action'),
    distinct('status'),
    main.user.findMany({ select: { id: true, fullName: true, email: true }, orderBy: { fullName: 'asc' } }),
  ]);
  return { modules, actions, statuses, users: users.map((u) => ({ id: String(u.id), name: u.fullName, email: u.email })) };
}

module.exports = { recordAdminAudit, auditChanges, listLogs, exportLogs, getLog, logStats, filterOptions, dateRange };
