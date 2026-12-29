const express = require('express');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { ok, handle } = require('../../common/http/respond');
const { ApiError, badRequest, unauthorized } = require('../../common/http/errors');
const { bearerToken } = require('../../common/security/tokens');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { authenticateCustomer } = require('./authenticate');
const adminAuth = require('./adminAuth.service');
const customerAuth = require('./customerAuth.service');
const googleAuth = require('./google.service');

const router = express.Router();
// A whole shop can share one address, so the limit is well above normal use.
const limitLogins = rateLimit({ max: 30 });
const SERVICES = { [adminAuth.DOMAIN]: adminAuth, [customerAuth.DOMAIN]: customerAuth };

const refreshDomain = (token) => {
  try {
    return jwt.verify(token, env.jwtRefreshSecret).domain;
  } catch {
    return null;
  }
};

router.get('/health', (_req, res) => res.json({ success: true, domain: 'AUTH', status: 'UP' }));

/** `token` and `user` repeat the data for older clients. */
const signedIn = (res, data, status) =>
  res.status(status).json({ success: true, message: 'Signed in', token: data.accessToken, user: data.customer, data });

router.post('/register', limitLogins, handle(async (req, res) => signedIn(res, await customerAuth.register(req.body), 201)));
router.post('/login', limitLogins, handle(async (req, res) => signedIn(res, await customerAuth.login(req.body), 200)));
router.post('/admin/login', limitLogins, handle(async (req, res) => ok(res, await adminAuth.login(req), { message: 'Login successful' })));

router.post('/admin/reset-password', limitLogins, handle(async (req, res) => {
  await adminAuth.setPasswordWithToken(req, req.body);
  return ok(res, null, { message: 'Password saved. Please log in.' });
}));

router.post('/refresh', handle(async (req, res) => {
  const token = String(req.body?.refreshToken || '');
  if (!token) throw badRequest('Refresh token is required.');
  const domain = refreshDomain(token);
  if (domain === adminAuth.DOMAIN) return ok(res, await adminAuth.refresh(req, token));
  if (domain === customerAuth.DOMAIN) return ok(res, await customerAuth.refresh(token));
  throw unauthorized('Your session has expired. Please log in again.');
}));

/** Ends the session of the refresh token, or of the access token when only that is sent. */
router.post('/logout', handle(async (req, res) => {
  const refreshToken = req.body?.refreshToken ? String(req.body.refreshToken) : null;
  if (refreshToken) await SERVICES[refreshDomain(refreshToken)]?.logout(refreshToken);
  const claims = jwt.decode(bearerToken(req) || '');
  if (claims?.sid) {
    try {
      jwt.verify(bearerToken(req), env.jwtSecret, { ignoreExpiration: true });
      await SERVICES[claims.domain]?.logoutSession(String(claims.sid));
    } catch (err) {
      if (!(err instanceof jwt.JsonWebTokenError)) throw err;
    }
  }
  return ok(res, null, { message: 'Logged out successfully.' });
}));

router.get('/me', authenticateCustomer, handle(async (req, res) => {
  const customer = customerAuth.formatCustomer(req.customer);
  return res.json({ success: true, user: customer, data: customer });
}));

/** Read by the sign-in pages of the panels, before anybody is signed in. */
router.get('/google/config', handle(async (_req, res) => ok(res, await googleAuth.publicConfig())));

router.post('/forgot-password', limitLogins, handle(async (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.email || req.body?.mobile || '').trim();
  if (!identifier) throw badRequest('Please enter your registered email or mobile number.');
  // The same answer for every address, so it does not reveal who has an account.
  return ok(res, null, {
    message: 'If an account matches those details, password reset instructions will be sent once SMS/email delivery is enabled.',
  });
}));

router.post('/reset-password', limitLogins, handle(async (req, res) => {
  await customerAuth.resetPassword(req.body);
  return ok(res, null, { message: 'Password updated successfully. Please log in.' });
}));

router.post('/oauth/:provider', handle(async (req) => {
  const provider = { google: 'Google', apple: 'Apple' }[String(req.params.provider).toLowerCase()];
  if (!provider) throw badRequest('Unsupported OAuth provider.');
  throw new ApiError(501, `${provider} sign-in is not configured yet on this server.`);
}));

module.exports = router;
