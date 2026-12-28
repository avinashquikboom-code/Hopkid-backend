/** Sign-in tokens and access checks of the CRM. */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const env = require('../../../config/env');
const { crm, crmPool } = require('../../../database');
const { recordAudit } = require('../../../common/logging');
const { unauthorized, forbidden } = require('../../../common/http/errors');
const { bearerToken, sha256 } = require('../../../common/security/tokens');

const SUPER_ADMIN = 'Super Admin';

const signCrmAccessToken = (user, sessionId) =>
  jwt.sign(
    { sub: user.id, username: user.username, role: user.roleName || 'Staff', domain: 'CRM', sid: sessionId },
    env.crmJwtSecret,
    { expiresIn: '1d' }
  );

const signCrmRefreshToken = (user, sessionId) =>
  jwt.sign({ sub: user.id, domain: 'CRM', sid: sessionId, jti: crypto.randomUUID() }, env.crmJwtRefreshSecret, { expiresIn: '7d' });

const readToken = (token) => {
  try {
    return jwt.verify(token, env.crmJwtSecret);
  } catch {
    throw unauthorized('Invalid or expired CRM token');
  }
};

const ACTIVITY_INTERVAL_MS = 60_000;

const SESSION = `
  SELECT s."revokedAt", s."expiresAt", s."lastActivityAt", u.id, u.username, u.name, u.email, u.active, u."roleId", u."branchId", u."warehouseAccess", r.name AS "roleName", r.permissions
  FROM "CrmSession" s JOIN "CrmUser" u ON u.id = s."userId" JOIN "CrmRole" r ON r.id = u."roleId" WHERE s.id = $1`;

/** The staff member behind an access token. Role and permissions are read fresh on every request, in one query. */
async function verifyCrmAccess(token) {
  const claims = readToken(token);
  if (claims.domain !== 'CRM') throw unauthorized('Invalid CRM token domain');
  const sessionId = String(claims.sid || '');
  const { rows: [session] } = await crmPool.query(SESSION, [sessionId]);
  if (!session || session.revokedAt || session.expiresAt <= new Date()) throw unauthorized('CRM session expired');
  if (!session.active) throw unauthorized('CRM account inactive or not found');
  if (Date.now() - session.lastActivityAt.getTime() > ACTIVITY_INTERVAL_MS) {
    await crm.crmSession.updateMany({ where: { id: sessionId }, data: { lastActivityAt: new Date() } });
  }
  return {
    id: session.id,
    username: session.username,
    name: session.name,
    email: session.email,
    roleId: session.roleId,
    roleName: session.roleName,
    branchId: session.branchId,
    warehouseAccess: Array.isArray(session.warehouseAccess) ? session.warehouseAccess : [1],
    permissions: session.permissions || {},
    sessionId,
  };
}

const authenticateCrm = async (req, _res, next) => {
  try {
    const token = bearerToken(req);
    if (!token) throw unauthorized('CRM authentication required');
    req.crmUser = await verifyCrmAccess(token);
    next();
  } catch (err) {
    next(err);
  }
};

const hasCrmPermission = (user, moduleName, action) =>
  user.roleName === SUPER_ADMIN || user.permissions?.[moduleName]?.[action] === true;

const requireCrmPermission = (moduleName, action = 'canView') => (req, _res, next) =>
  next(hasCrmPermission(req.crmUser, moduleName, action) ? undefined : forbidden(`Missing CRM permission: ${moduleName}.${action}`));

/** Keeps the name the CRM modules use. */
const recordCrmAudit = recordAudit;

module.exports = {
  SUPER_ADMIN, hashToken: sha256, signCrmAccessToken, signCrmRefreshToken, verifyCrmAccess, authenticateCrm, hasCrmPermission, requireCrmPermission, recordCrmAudit,
};
