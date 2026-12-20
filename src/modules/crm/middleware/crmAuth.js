const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { crmPool } = require('../config/crmDatabase');

const CRM_JWT_SECRET =
  process.env.CRM_JWT_SECRET ||
  process.env.JWT_CRM_SECRET ||
  'hopkid_crm_dev_jwt_secret_2026';

const CRM_REFRESH_SECRET =
  process.env.CRM_JWT_REFRESH_SECRET ||
  `${CRM_JWT_SECRET}_refresh`;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const signCrmAccessToken = (user, sessionId) =>
  jwt.sign(
    {
      sub: user.id,
      username: user.username,
      role: user.roleName || 'Staff',
      domain: 'CRM',
      sid: sessionId,
    },
    CRM_JWT_SECRET,
    { expiresIn: '1d' }
  );

const signCrmRefreshToken = (user, sessionId) =>
  jwt.sign(
    {
      sub: user.id,
      domain: 'CRM',
      sid: sessionId,
      jti: crypto.randomUUID(),
    },
    CRM_REFRESH_SECRET,
    { expiresIn: '7d' }
  );

const SENSITIVE_KEY_RE = /^(password|passwordhash|token|accesstoken|refreshtoken|refreshtokenhash|secret|apikey|authorization)$/i;

const sanitizeAuditPayload = (value) => {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(sanitizeAuditPayload);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : sanitizeAuditPayload(val);
    }
    return out;
  }
  return value;
};

const extractRequestMeta = (req) => {
  if (!req) return {};
  const forwarded = req.headers?.['x-forwarded-for'];
  const ipAddress = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
    ? forwarded.split(',')[0].trim()
    : req.ip || req.socket?.remoteAddress || null;
  const userAgent = req.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null;
  const requestId = req.requestId || (req.headers?.['x-request-id'] ? String(req.headers['x-request-id']) : null);
  return { ipAddress, userAgent, requestId };
};

const authenticateCrm = async (req, res, next) => {
  req.requestId = req.headers['x-request-id'] ? String(req.headers['x-request-id']) : crypto.randomUUID();
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'CRM authentication required' });
    }
    const token = header.slice(7).trim();
    const decoded = jwt.verify(token, CRM_JWT_SECRET);
    if (decoded.domain !== 'CRM') {
      return res.status(401).json({ success: false, error: 'Invalid CRM token domain' });
    }

    if (decoded.sid) {
      const sessRes = await crmPool.query(
        `SELECT id, "revokedAt", "expiresAt", "lastActivityAt" FROM "CrmSession" WHERE id = $1 LIMIT 1`,
        [decoded.sid]
      );
      const session = sessRes.rows[0];
      if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date()) {
        return res.status(401).json({ success: false, error: 'CRM session expired' });
      }
      if (!session.lastActivityAt || Date.now() - new Date(session.lastActivityAt).getTime() > 60_000) {
        crmPool
          .query(`UPDATE "CrmSession" SET "lastActivityAt" = NOW() WHERE id = $1`, [session.id])
          .catch(() => {});
      }
    }

    const userRes = await crmPool.query(
      `
        SELECT u.id, u.username, u.name, u.email, u."roleId", u."branchId", u."warehouseAccess", u.active,
               r.name AS "roleName", r.permissions AS "rolePermissions"
        FROM "CrmUser" u
        JOIN "CrmRole" r ON r.id = u."roleId"
        WHERE u.id = $1
        LIMIT 1
      `,
      [Number(decoded.sub)]
    );
    const user = userRes.rows[0];
    if (!user || !user.active) {
      return res.status(401).json({ success: false, error: 'CRM account inactive or not found' });
    }

    req.crmUser = {
      id: user.id,
      username: user.username,
      name: user.name,
      email: user.email,
      roleId: user.roleId,
      roleName: user.roleName || 'Staff',
      branchId: user.branchId,
      warehouseAccess: Array.isArray(user.warehouseAccess) ? user.warehouseAccess : [1],
      permissions: user.rolePermissions || {},
      sessionId: decoded.sid || null,
    };
    return next();
  } catch {
    return res.status(401).json({ success: false, error: 'Invalid or expired CRM token' });
  }
};

const requireCrmPermission = (moduleName, action = 'canView') => (req, res, next) => {
  const user = req.crmUser;
  if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
  if (user.roleName === 'Super Admin') return next();
  const modPerms = user.permissions?.[moduleName];
  if (modPerms && modPerms[action] === true) return next();
  return res.status(403).json({
    success: false,
    error: `Missing CRM permission: ${moduleName}.${action}`,
  });
};

const recordCrmAudit = async ({
  req,
  actor,
  actorUserId,
  actorName,
  action,
  module,
  entityType,
  entityId,
  description,
  oldValues = null,
  newValues = null,
  status = 'SUCCESS',
  ipAddress,
  userAgent,
  branchId,
  requestId,
  metadata = {},
}) => {
  try {
    const resolvedActor = actor || req?.crmUser || null;
    const reqMeta = extractRequestMeta(req);
    const resolvedBranchId =
      branchId !== undefined
        ? branchId
        : resolvedActor?.branchId !== undefined
        ? resolvedActor.branchId
        : null;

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
        actorUserId ?? resolvedActor?.id ?? null,
        actorName || resolvedActor?.name || resolvedActor?.username || 'System',
        String(action || 'UPDATE').toUpperCase(),
        String(module || 'SYSTEM'),
        entityType || null,
        entityId !== undefined && entityId !== null ? String(entityId) : null,
        String(description || ''),
        oldValues ? JSON.stringify(sanitizeAuditPayload(oldValues)) : null,
        newValues ? JSON.stringify(sanitizeAuditPayload(newValues)) : null,
        String(status || 'SUCCESS').toUpperCase(),
        ipAddress ?? reqMeta.ipAddress ?? null,
        userAgent ?? reqMeta.userAgent ?? null,
        resolvedBranchId ? Number(resolvedBranchId) : null,
        requestId ?? reqMeta.requestId ?? null,
        JSON.stringify(sanitizeAuditPayload(metadata || {})),
      ]
    );
  } catch (err) {
    console.error('[CRM Audit Log Error]', err?.message || err);
  }
};

module.exports = {
  CRM_JWT_SECRET,
  CRM_REFRESH_SECRET,
  hashToken,
  signCrmAccessToken,
  signCrmRefreshToken,
  authenticateCrm,
  requireCrmPermission,
  recordCrmAudit,
  sanitizeAuditPayload,
  extractRequestMeta,
};
