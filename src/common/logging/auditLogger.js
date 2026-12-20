const { crmPool } = require('../../modules/crm/config/crmDatabase');
const { getContext } = require('./logContext');
const { logger, redact } = require('./logger');

const recordAudit = async ({
  req,
  actor,
  actorUserId,
  actorName,
  sourceApplication,
  action,
  module,
  entityType = null,
  entityId = null,
  description = '',
  oldValues = null,
  newValues = null,
  status = 'SUCCESS',
  ipAddress,
  userAgent,
  branchId,
  requestId,
  metadata = {},
}) => {
  const ctx = getContext();
  const resolvedActor = actor || req?.crmUser || req?.user || null;
  const resolvedRequestId = requestId || req?.requestId || ctx.requestId || null;
  const resolvedSource =
    sourceApplication ||
    req?.headers?.['x-source-app'] ||
    ctx.sourceApplication ||
    'BACKEND';

  const forwarded = req?.headers?.['x-forwarded-for'];
  const resolvedIp =
    ipAddress ??
    (Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : req?.ip || req?.socket?.remoteAddress || null);
  const resolvedAgent =
    userAgent ??
    (req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null);
  const resolvedBranchId =
    branchId !== undefined
      ? branchId
      : resolvedActor?.branchId !== undefined
      ? resolvedActor.branchId
      : null;

  const safeMetadata = redact({
    ...metadata,
    sourceApplication: String(resolvedSource).slice(0, 64),
  });

  try {
    await crmPool.query(
      `
        INSERT INTO "CrmAuditLog" (
          "actorId", "actorName", action, module, "entityType", "entityId",
          description, "oldValues", "newValues", status, "ipAddress", "userAgent",
          "branchId", "requestId", metadata, "createdAt"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14, $15::jsonb, NOW())
      `,
      [
        actorUserId ?? resolvedActor?.id ?? resolvedActor?.sub ?? null,
        actorName || resolvedActor?.name || resolvedActor?.username || 'System',
        String(action || 'UPDATE').toUpperCase(),
        String(module || 'SYSTEM'),
        entityType || null,
        entityId !== undefined && entityId !== null ? String(entityId) : null,
        String(description || '').slice(0, 1000),
        oldValues ? JSON.stringify(redact(oldValues)) : null,
        newValues ? JSON.stringify(redact(newValues)) : null,
        String(status || 'SUCCESS').toUpperCase(),
        resolvedIp,
        resolvedAgent,
        resolvedBranchId ? Number(resolvedBranchId) : null,
        resolvedRequestId,
        JSON.stringify(safeMetadata),
      ]
    );
  } catch (err) {
    logger.error('Failed to persist audit log', {
      category: 'AUDIT_PERSIST_ERROR',
      requestId: resolvedRequestId,
      module,
      action,
      errorMessage: err?.message || String(err),
    });
  }
};

module.exports = { recordAudit };
