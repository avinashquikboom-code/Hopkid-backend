/** Sign-in and sessions of ecommerce admins. Tokens carry the domain ECOM_ADMIN. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { main, mainPool } = require('../../database');
const { badRequest, forbidden, unauthorized } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { sha256, clientInfo } = require('../../common/security/tokens');
const { SUPER_ADMIN } = require('../ecommerce-admin/access/permissions.catalog');
const { recordAdminAudit } = require('../ecommerce-admin/audit/audit.service');

const DOMAIN = 'ECOM_ADMIN';
const SESSION_DAYS = 7;
const INVALID_LOGIN = 'Invalid username/email or password.';
const SESSION_EXPIRED = 'Your session has expired. Please log in again.';
const WITH_ROLE = { role: { include: { permissions: { include: { permission: true } } } } };

/** Roles created before the code column existed only have a name. */
const roleCode = (role) => {
  const code = role.code || String(role.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return code.includes(SUPER_ADMIN) ? SUPER_ADMIN : code;
};

const permissionCodes = (role) => role.permissions.map((p) => p.permission.code);

/** The signed-in admin as the rest of the API uses it (req.admin). */
const toAdmin = (user, sessionId) => ({
  id: user.id,
  domain: DOMAIN,
  name: user.fullName,
  fullName: user.fullName,
  email: user.email,
  role: roleCode(user.role),
  permissions: permissionCodes(user.role),
  sessionId,
});

function signTokens(user, sessionId) {
  const claims = { sub: user.id, domain: DOMAIN, sid: sessionId };
  return {
    accessToken: jwt.sign({ ...claims, email: user.email, role: roleCode(user.role) }, env.jwtSecret, { expiresIn: env.jwtExpiresIn }),
    refreshToken: jwt.sign({ ...claims, jti: crypto.randomUUID() }, env.jwtRefreshSecret, { expiresIn: `${SESSION_DAYS}d` }),
  };
}

async function startSession(user, req, deviceName) {
  const id = crypto.randomUUID();
  const tokens = signTokens(user, id);
  await main.ecomAdminSession.create({
    data: {
      id,
      userId: user.id,
      refreshTokenHash: sha256(tokens.refreshToken),
      deviceName: String(deviceName || 'Hopkid Ecom Admin Web').slice(0, 120),
      ...clientInfo(req),
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86400000),
    },
  });
  return tokens;
}

const auditLogin = (req, { user, action, status, description }) =>
  recordAdminAudit({
    req,
    actor: user ? { id: user.id, name: user.fullName, email: user.email, role: roleCode(user.role) } : null,
    action,
    module: 'Authentication',
    entityType: 'User',
    entityId: user?.id,
    description,
    status,
  });

/**
 * Only accounts of this panel can sign in here. CRM users have their own sign-in at
 * /crm/auth/login. A database failure is not caught, so it is reported as a server error and
 * never as a wrong password.
 */
async function login(req) {
  const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!identifier || !password) throw badRequest('Username or email and password are required.');

  const user = await main.user.findFirst({
    where: { deletedAt: null, OR: [{ email: { equals: identifier, mode: 'insensitive' } }, { phone: identifier }] },
    include: WITH_ROLE,
  });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    await auditLogin(req, { user, action: 'LOGIN_FAILURE', status: 'FAILURE', description: `Failed sign-in for ${identifier.slice(0, 100)}` });
    throw unauthorized(INVALID_LOGIN);
  }
  if (!user.isActive) {
    await auditLogin(req, { user, action: 'LOGIN_FAILURE', status: 'FAILURE', description: `Blocked sign-in of inactive user ${user.email}` });
    throw forbidden('Your account is inactive. Please contact your administrator.');
  }

  const tokens = await startSession(user, req, req.body.deviceName);
  await main.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await auditLogin(req, { user, action: 'LOGIN', status: 'SUCCESS', description: `${user.fullName} signed in` });
  const admin = toAdmin(user);
  return {
    ...tokens,
    user: { id: String(user.id), email: user.email, fullName: user.fullName, avatarUrl: user.avatarUrl, role: admin.role, permissions: admin.permissions },
  };
}

const usable = (session) => session && !session.revokedAt && session.expiresAt > new Date() && session.user.isActive && !session.user.deletedAt;

async function refresh(req, refreshToken) {
  const session = await main.ecomAdminSession.findUnique({
    where: { refreshTokenHash: sha256(refreshToken) },
    include: { user: { include: WITH_ROLE } },
  });
  if (!usable(session)) throw unauthorized(SESSION_EXPIRED);
  const { count } = await main.ecomAdminSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw unauthorized(SESSION_EXPIRED);
  return startSession(session.user, req, session.deviceName);
}

const revoke = (where) => main.ecomAdminSession.updateMany({ where: { ...where, revokedAt: null }, data: { revokedAt: new Date() } });
const logout = (refreshToken) => revoke({ refreshTokenHash: sha256(refreshToken) });
const logoutSession = (sessionId) => revoke({ id: sessionId });

/** Uses the one-time token from an invitation or a password reset. */
async function setPasswordWithToken(req, body) {
  const input = parseFields(body, { token: f.string({ required: true }), password: f.password({ required: true }) });
  const reset = await main.ecomPasswordReset.findFirst({
    where: { tokenHash: sha256(input.token), usedAt: null, expiresAt: { gt: new Date() } }, include: { user: { include: WITH_ROLE } },
  });
  if (!reset) throw badRequest('This link is invalid or has expired.');
  const passwordHash = await bcrypt.hash(input.password, 10);
  await main.$transaction([
    main.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
    main.ecomPasswordReset.updateMany({ where: { userId: reset.userId, usedAt: null }, data: { usedAt: new Date() } }),
    main.ecomAdminSession.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  await auditLogin(req, { user: reset.user, action: 'PASSWORD_RESET', status: 'SUCCESS', description: `${reset.user.fullName} set a new password` });
}

const SESSION = `
  SELECT s."revokedAt", s."expiresAt", u.id, u."fullName", u.email, u."isActive", u."deletedAt", r.name AS "roleName", r.code AS "roleCode",
         ARRAY(SELECT p.code FROM "EcomRolePermission" rp JOIN "EcomPermission" p ON p.id = rp."permissionId" WHERE rp."roleId" = r.id ORDER BY p.id) AS permissions
  FROM "EcomAdminSession" s JOIN "User" u ON u.id = s."userId" JOIN "Role" r ON r.id = u."roleId" WHERE s.id = $1`;

/** Checks an access token. The user, role and permissions are read fresh, in one query, so changes apply at once. */
async function verifyAccess(token) {
  let claims;
  try {
    claims = jwt.verify(token, env.jwtSecret);
  } catch {
    throw unauthorized(SESSION_EXPIRED);
  }
  if (claims.domain !== DOMAIN) throw unauthorized('Please sign in to the ecommerce admin.');
  const sessionId = String(claims.sid || '');
  const { rows: [row] } = await mainPool.query(SESSION, [sessionId]);
  if (!usable(row && { ...row, user: row })) throw unauthorized(SESSION_EXPIRED);
  const role = { name: row.roleName, code: row.roleCode, permissions: row.permissions.map((code) => ({ permission: { code } })) };
  return toAdmin({ ...row, role }, sessionId);
}

module.exports = { DOMAIN, WITH_ROLE, roleCode, permissionCodes, login, refresh, logout, logoutSession, setPasswordWithToken, verifyAccess };
