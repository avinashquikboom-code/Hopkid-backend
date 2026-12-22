/** Sign-in tokens and access checks of the CRM. */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const env = require('../../../config/env');
const { crm } = require('../../../database');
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

/** The staff member behind an access token. Role and permissions are read fresh on every request. */
async function verifyCrmAccess(token) {
  const claims = readToken(token);
  if (claims.domain !== 'CRM') throw unauthorized('Invalid CRM token domain');
  const session = await crm.crmSession.findUnique({ where: { id: String(claims.sid || '') }, include: { user: { include: { role: true } } } });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) throw unauthorized('CRM session expired');
  const { user } = session;
  if (!user.active) throw unauthorized('CRM account inactive or not found');
  if (Date.now() - session.lastActivityAt.getTime() > ACTIVITY_INTERVAL_MS) {
    await crm.crmSession.updateMany({ where: { id: session.id }, data: { lastActivityAt: new Date() } });
  }
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    roleId: user.roleId,
    roleName: user.role.name,
    branchId: user.branchId,
    warehouseAccess: Array.isArray(user.warehouseAccess) ? user.warehouseAccess : [1],
    permissions: user.role.permissions || {},
    sessionId: session.id,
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
