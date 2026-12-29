/** Sign-in and sessions of CRM staff. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../../../config/env');
const { crm, crmTransaction } = require('../../../database');
const { badRequest, forbidden, unauthorized } = require('../../../common/http/errors');
const { verifyCredential } = require('../../auth/google.service');
const { clientInfo } = require('../../../common/security/tokens');
const { hashToken, signCrmAccessToken, signCrmRefreshToken, recordCrmAudit } = require('../middleware/crmAuth');

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_LOGIN = 'Invalid username/email or password';
const WITH_ROLE = { role: true };

const formatUser = (u) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  roleId: u.roleId,
  roleName: u.role.name,
  branchId: u.branchId,
  warehouseAccess: Array.isArray(u.warehouseAccess) ? u.warehouseAccess : [1],
  permissions: u.role.permissions || {},
});

const listBranches = () =>
  crm.crmBranch.findMany({
    where: { active: 1 },
    select: { id: true, code: true, name: true, type: true, is_default: true },
    orderBy: [{ is_default: 'desc' }, { id: 'asc' }],
  });

const audit = (req, { user, ...entry }) =>
  recordCrmAudit({ req, actor: user, module: 'Authentication', entityType: 'CrmUser', entityId: user?.id, ...entry });

async function createSession(tx, { user, req, deviceName, expiresAt }) {
  const id = crypto.randomUUID();
  const claims = { ...user, roleName: user.role.name };
  const tokens = { token: signCrmAccessToken(claims, id), refreshToken: signCrmRefreshToken(claims, id) };
  await tx.crmSession.create({
    data: { id, userId: user.id, refreshTokenHash: hashToken(tokens.refreshToken), deviceName: deviceName || 'CRM Portal', ...clientInfo(req), expiresAt },
  });
  return tokens;
}

async function login(req) {
  const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!identifier || !password) throw badRequest('Username or email and password are required');

  const matches = { equals: identifier, mode: 'insensitive' };
  const user = await crm.crmUser.findFirst({ where: { OR: [{ username: matches }, { email: matches }] }, include: WITH_ROLE });
  const failed = (description) => audit(req, { user, action: 'LOGIN_FAILURE', status: 'FAILURE', description });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    await failed(`Failed CRM login for ${identifier.slice(0, 100)}`);
    throw unauthorized(INVALID_LOGIN);
  }
  return enter(req, user, 'signed in to CRM');
}

/** Opens a session for somebody whose password or Google account was checked. */
async function enter(req, user, how) {
  if (!user.active) {
    await audit(req, { user, action: 'LOGIN_FAILURE', status: 'FAILURE', description: `Blocked login for inactive CRM user ${user.username}` });
    throw forbidden('Your account is inactive. Please contact your administrator.');
  }
  const tokens = await createSession(crm, { user, req, deviceName: req.body.deviceName, expiresAt: new Date(Date.now() + SESSION_MS) });
  await crm.crmUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit(req, { user, action: 'LOGIN_SUCCESS', description: `${user.name} ${how}` });
  return { ...tokens, user: formatUser(user), branches: await listBranches() };
}

/** Accounts of the tills carry the address of their store and only open with the password of the store. */
const isPerson = (user) => !user.username.startsWith('store:');

/**
 * Never makes an account: the person has to be known already. The first time the email address finds
 * the account, and from then on only the same Google account opens it.
 */
async function loginWithGoogle(req) {
  const google = await verifyCredential(req.body?.credential);
  const refuse = async (user, reason, message) => {
    await audit(req, { user, action: 'LOGIN_FAILURE', status: 'FAILURE', description: `Google sign-in refused for ${google.email.slice(0, 100)}: ${reason}` });
    throw forbidden(message);
  };

  let user = await crm.crmUser.findUnique({ where: { googleId: google.id }, include: WITH_ROLE });
  if (!user) {
    // Compared here once more, because the database reads "_" in an address as any letter.
    const found = google.email ? await crm.crmUser.findMany({ where: { email: { equals: google.email, mode: 'insensitive' } }, include: WITH_ROLE }) : [];
    const matches = found.filter((u) => isPerson(u) && u.email.toLowerCase() === google.email);
    if (matches.length !== 1) await refuse(undefined, 'no account', 'No HopKid account uses this Google email. Please ask HR to add it, or sign in with your password.');
    [user] = matches;
    if (!google.ownsEmail) await refuse(user, 'address not confirmed by Google', 'Google cannot confirm who owns this email address. Please sign in with your password.');
    if (user.googleId) await refuse(user, 'another Google account is linked', 'This account is linked to another Google account. Please sign in with your password.');
    if (user.active) {
      const { count } = await crm.crmUser.updateMany({ where: { id: user.id, OR: [{ googleId: null }, { googleId: google.id }] }, data: { googleId: google.id } });
      if (!count) await refuse(user, 'another Google account is linked', 'This account is linked to another Google account. Please sign in with your password.');
    }
  }
  return enter(req, user, 'signed in with Google');
}

async function refresh(req) {
  const refreshToken = String(req.body?.refreshToken || '');
  if (!refreshToken) throw badRequest('refreshToken is required');
  try {
    jwt.verify(refreshToken, env.crmJwtRefreshSecret);
  } catch {
    throw unauthorized('Invalid or expired refresh token');
  }
  const session = await crm.crmSession.findUnique({ where: { refreshTokenHash: hashToken(refreshToken) }, include: { user: { include: WITH_ROLE } } });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active) {
    await audit(req, { user: session?.user, action: 'REFRESH_FAILURE', status: 'FAILURE', description: 'CRM refresh rejected: session expired, revoked or inactive' });
    throw unauthorized('CRM session expired');
  }
  return crmTransaction(async (tx) => {
    // Only the first of two simultaneous refreshes may use the token.
    const { count } = await tx.crmSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw unauthorized('CRM session expired');
    return createSession(tx, { user: session.user, req, deviceName: session.deviceName, expiresAt: session.expiresAt });
  });
}

/** Ends the sessions of the tokens that were sent. An expired access token is still accepted here. */
async function logout(req, accessToken) {
  const where = [];
  try {
    if (accessToken) where.push({ id: String(jwt.verify(accessToken, env.crmJwtSecret, { ignoreExpiration: true }).sid) });
  } catch (err) {
    if (!(err instanceof jwt.JsonWebTokenError)) throw err;
  }
  if (req.body?.refreshToken) where.push({ refreshTokenHash: hashToken(req.body.refreshToken) });
  if (!where.length) return;
  const session = await crm.crmSession.findFirst({ where: { OR: where }, include: { user: true } });
  if (!session) return;
  await crm.crmSession.updateMany({ where: { OR: where, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(req, { user: session.user, action: 'LOGOUT', description: `${session.user.name} signed out of CRM` });
}

async function changePassword(req) {
  const userId = Number(req.crmUser?.id);
  if (!Number.isInteger(userId) || userId <= 0) throw unauthorized('Authentication required');

  const currentPassword = String(req.body?.currentPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');

  if (!currentPassword.trim()) throw badRequest('Current password is required.');
  if (!newPassword.trim()) throw badRequest('New password is required.');
  if (newPassword.length < 8 || newPassword.length > 128) {
    throw badRequest('New password must be between 8 and 128 characters long.');
  }
  if (currentPassword === newPassword) {
    throw badRequest('New password must be different from your current password.');
  }

  const user = await crm.crmUser.findUnique({ where: { id: userId }, include: WITH_ROLE });
  if (!user || !user.active) throw unauthorized('Account inactive or not found');

  const matches = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!matches) {
    await audit(req, {
      user,
      action: 'PASSWORD_CHANGE_FAILURE',
      status: 'FAILURE',
      description: `${user.name} submitted an incorrect current password`,
    });
    throw unauthorized('Current password is incorrect.');
  }

  const nextHash = await bcrypt.hash(newPassword, 12);
  await crmTransaction(async (tx) => {
    await tx.crmUser.update({ where: { id: user.id }, data: { passwordHash: nextHash } });
    // Revoke all active sessions and refresh tokens for this user so re-login is required.
    await tx.crmSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });

  await audit(req, {
    user,
    action: 'PASSWORD_CHANGED',
    status: 'SUCCESS',
    description: `${user.name} changed their CRM password and revoked active sessions`,
  });

  return { message: 'Password updated successfully.', requireRelogin: true };
}

module.exports = { login, loginWithGoogle, refresh, logout, changePassword, listBranches };
