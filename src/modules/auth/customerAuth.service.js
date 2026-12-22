/** Accounts and sessions of online customers. Tokens carry the domain ECOM_CUSTOMER. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { crm, crmPool } = require('../../database');
const { badRequest, conflict, forbidden, unauthorized } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { getSettings } = require('../settings/store.service');
const { sha256 } = require('../../common/security/tokens');

const DOMAIN = 'ECOM_CUSTOMER';
const SESSION_DAYS = 30;
const INVALID_LOGIN = 'Invalid mobile number/email or password.';
const SESSION_EXPIRED = 'Your session has expired. Please log in again.';
const password = f.password({ required: true, min: 6 });

/** The mobile column is required and unique, so customers who give no number get a stand-in. */
const NO_MOBILE = 'em_';
const mobileOf = (c) => (c.mobile?.startsWith(NO_MOBILE) ? null : c.mobile);

const formatCustomer = (c) => ({
  id: c.id,
  fullName: c.name,
  name: c.name,
  email: c.email || '',
  phone: mobileOf(c) || '',
  mobile: mobileOf(c) || '',
  loyaltyPoints: c.loyalty_points,
  membershipTier: c.membership_tier,
  active: isActive(c),
});

const isActive = (c) => c.active !== 0 && c.is_active;

function signTokens(customer, sessionId) {
  const claims = { sub: customer.id, domain: DOMAIN, sid: sessionId };
  return {
    accessToken: jwt.sign({ ...claims, email: customer.email, mobile: customer.mobile, role: 'CUSTOMER' }, env.jwtSecret, { expiresIn: env.jwtExpiresIn }),
    refreshToken: jwt.sign({ ...claims, jti: crypto.randomUUID() }, env.jwtRefreshSecret, { expiresIn: `${SESSION_DAYS}d` }),
  };
}

async function startSession(customer, deviceName, expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000)) {
  const id = crypto.randomUUID();
  const tokens = signTokens(customer, id);
  await crm.customerSession.create({
    data: {
      id,
      customer_id: customer.id,
      refresh_token_hash: sha256(tokens.refreshToken),
      device_name: String(deviceName || 'Hopkid Customer').slice(0, 120),
      expires_at: expiresAt,
    },
  });
  return tokens;
}

const signedIn = async (customer, deviceName) => ({ ...(await startSession(customer, deviceName)), customer: formatCustomer(customer) });

async function register(body) {
  if (!(await getSettings('general')).allowCustomerRegistration) throw forbidden('New accounts cannot be created at the moment.');
  const input = parseFields(
    { ...body, fullName: body?.fullName ?? body?.name },
    { fullName: f.string({ required: true, min: 2, max: 150, message: 'Please enter your full name.' }), email: f.email({ required: true }), password }
  );
  const digits = String(body.phone || body.mobile || '').replace(/\D/g, '').slice(-10);
  const mobile = digits || `${NO_MOBILE}${sha256(input.email).slice(0, 10)}`;

  const duplicate = await crm.crmCustomer.findFirst({
    where: { OR: [{ email: { equals: input.email, mode: 'insensitive' } }, { mobile }] },
  });
  if (duplicate) throw conflict('An account with this email or mobile number already exists.');

  const customer = await crm.crmCustomer.create({
    data: {
      name: input.fullName, mobile, email: input.email, password_hash: await bcrypt.hash(input.password, 10), acquisition_channel: 'WEBSITE',
    },
  });
  return signedIn(customer, body.deviceName);
}

async function findByIdentifier(identifier) {
  if (identifier.includes('@')) return crm.crmCustomer.findFirst({ where: { email: { equals: identifier, mode: 'insensitive' } } });
  const digits = identifier.replace(/\D/g, '').slice(-10);
  // Numbers typed in at the till may contain spaces or a country code.
  const { rows } = await crmPool.query(
    `SELECT id FROM "CrmCustomer"
     WHERE mobile = $1 OR ($2 <> '' AND RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', '', 'g'), 10) = $2)
     ORDER BY (password_hash IS NOT NULL) DESC, id LIMIT 1`,
    [identifier, digits.length === 10 ? digits : '']
  );
  return rows[0] ? crm.crmCustomer.findUnique({ where: { id: rows[0].id } }) : null;
}

async function login(body) {
  const identifier = String(body?.identifier || body?.email || body?.phone || body?.mobile || '').trim();
  const given = String(body?.password || '');
  if (!identifier || !given) throw badRequest('Please enter valid login details.');

  const customer = await findByIdentifier(identifier);
  if (!customer?.password_hash || !(await bcrypt.compare(given, customer.password_hash))) throw unauthorized(INVALID_LOGIN);
  if (!isActive(customer)) throw forbidden('Your account is inactive or access is restricted.');

  await crm.crmCustomer.update({ where: { id: customer.id }, data: { last_login_at: new Date() } });
  return signedIn(customer, body.deviceName);
}

async function refresh(refreshToken) {
  const session = await crm.customerSession.findFirst({ where: { refresh_token_hash: sha256(refreshToken) }, include: { customer: true } });
  if (!session || session.revoked_at || session.expires_at <= new Date() || !isActive(session.customer)) throw unauthorized(SESSION_EXPIRED);
  // Only the first of two simultaneous refreshes may use the token.
  const { count } = await crm.customerSession.updateMany({ where: { id: session.id, revoked_at: null }, data: { revoked_at: new Date() } });
  if (!count) throw unauthorized(SESSION_EXPIRED);
  return startSession(session.customer, session.device_name, session.expires_at);
}

const revoke = (where) => crm.customerSession.updateMany({ where: { ...where, revoked_at: null }, data: { revoked_at: new Date() } });
const logout = (refreshToken) => revoke({ refresh_token_hash: sha256(refreshToken) });
const logoutSession = (sessionId) => revoke({ id: sessionId });

async function resetPassword(body) {
  const input = parseFields(body, { token: f.string({ required: true }), password });
  const reset = await crm.customerPasswordReset.findFirst({
    where: { token_hash: sha256(input.token), used_at: null, expires_at: { gt: new Date() } },
  });
  if (!reset) throw badRequest('Invalid or expired reset token.');
  const passwordHash = await bcrypt.hash(input.password, 10);
  await crm.$transaction([
    crm.crmCustomer.update({ where: { id: reset.customer_id }, data: { password_hash: passwordHash } }),
    crm.customerPasswordReset.update({ where: { id: reset.id }, data: { used_at: new Date() } }),
    crm.customerSession.updateMany({ where: { customer_id: reset.customer_id, revoked_at: null }, data: { revoked_at: new Date() } }),
  ]);
}

/** Checks an access token and returns the customer row. */
async function verifyAccess(token) {
  let claims;
  try {
    claims = jwt.verify(token, env.jwtSecret);
  } catch {
    throw unauthorized(SESSION_EXPIRED);
  }
  if (claims.domain !== DOMAIN) throw unauthorized('Invalid session token.');
  const session = await crm.customerSession.findUnique({ where: { id: String(claims.sid || '') }, include: { customer: true } });
  if (!session || session.revoked_at || session.expires_at <= new Date()) throw unauthorized(SESSION_EXPIRED);
  if (!isActive(session.customer)) throw unauthorized('Your account is inactive.');
  return session.customer;
}

module.exports = { DOMAIN, mobileOf, formatCustomer, register, login, refresh, logout, logoutSession, resetPassword, verifyAccess };
