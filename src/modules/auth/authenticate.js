/** Middleware that identifies who is calling. CRM staff are handled by crm/middleware/crmAuth. */
const { unauthorized, forbidden } = require('../../common/http/errors');
const { bearerToken } = require('../../common/security/tokens');
const { SUPER_ADMIN } = require('../ecommerce-admin/access/permissions.catalog');
const adminAuth = require('./adminAuth.service');
const customerAuth = require('./customerAuth.service');

const tokenFrom = (req) => {
  const token = bearerToken(req);
  if (!token) throw unauthorized();
  return token;
};

const authenticateCustomer = async (req, _res, next) => {
  try {
    req.customer = await customerAuth.verifyAccess(tokenFrom(req));
    next();
  } catch (err) {
    next(err);
  }
};

/** For public pages that show more to a signed-in customer. An unusable token counts as signed out. */
const optionalCustomer = async (req, _res, next) => {
  try {
    if (bearerToken(req)) req.customer = await customerAuth.verifyAccess(bearerToken(req));
    next();
  } catch (err) {
    next(err.statusCode === 401 ? undefined : err);
  }
};

const authenticateAdmin = async (req, _res, next) => {
  try {
    req.admin = await adminAuth.verifyAccess(tokenFrom(req));
    next();
  } catch (err) {
    next(err);
  }
};

const can = (admin, code) => admin.role === SUPER_ADMIN || admin.permissions.includes(code);

/** Any one of the codes is enough. */
const requirePermission = (...codes) => (req, _res, next) =>
  next(codes.some((code) => can(req.admin, code)) ? undefined : forbidden(undefined, { code: 'MISSING_PERMISSION' }));

module.exports = { authenticateCustomer, optionalCustomer, authenticateAdmin, requirePermission, can };
