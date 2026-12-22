const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { pool: mainPool } = require('../../config/database');
const { crmPool } = require('../crm/config/crmDatabase');
const router = express.Router();
let adminSessionSchemaReady = false;

async function ensureAdminSessionSchema() {
  if (adminSessionSchemaReady) return;
  await mainPool.query(`
    CREATE TABLE IF NOT EXISTS "EcomAdminSession" (
      id text PRIMARY KEY,
      "userId" integer NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
      "refreshTokenHash" text NOT NULL UNIQUE,
      "deviceName" text,
      "revokedAt" timestamp(3) without time zone,
      "expiresAt" timestamp(3) without time zone NOT NULL,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ecom_admin_session_user ON "EcomAdminSession"("userId");
  `);
  adminSessionSchemaReady = true;
}

const CUSTOMER_REFRESH_SECRET =
  process.env.CUSTOMER_JWT_REFRESH_SECRET || `${env.jwtSecret}_customer_refresh`;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const signAccessToken = (customer, sessionId) =>
  jwt.sign(
    {
      sub: customer.id,
      email: customer.email,
      mobile: customer.mobile,
      role: 'CUSTOMER',
      domain: 'ECOM_CUSTOMER',
      sid: sessionId,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn || '1d' }
  );

const signRefreshToken = (customer, sessionId) =>
  jwt.sign(
    {
      sub: customer.id,
      domain: 'ECOM_CUSTOMER',
      sid: sessionId,
      jti: crypto.randomUUID(),
    },
    CUSTOMER_REFRESH_SECRET,
    { expiresIn: '30d' }
  );

const formatCustomer = (c) => ({
  id: c.id,
  fullName: c.name,
  name: c.name,
  email: c.email || '',
  phone: c.mobile || '',
  mobile: c.mobile || '',
  loyaltyPoints: Number(c.loyalty_points || 0),
  membershipTier: c.membership_tier || 'Silver',
  active: c.active === 1 && c.is_active !== false,
});

let schemaReady = false;
async function ensureCustomerAuthSchema() {
  if (schemaReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmCustomer"
      ADD COLUMN IF NOT EXISTS password_hash text,
      ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS last_login_at timestamp(3) without time zone;

    CREATE TABLE IF NOT EXISTS "CustomerSession" (
      id text PRIMARY KEY,
      customer_id integer NOT NULL REFERENCES "CrmCustomer"(id) ON DELETE CASCADE,
      refresh_token_hash text NOT NULL,
      device_name text,
      revoked_at timestamp(3) without time zone,
      expires_at timestamp(3) without time zone NOT NULL,
      created_at timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "CustomerPasswordReset" (
      id SERIAL PRIMARY KEY,
      customer_id integer NOT NULL REFERENCES "CrmCustomer"(id) ON DELETE CASCADE,
      token_hash text NOT NULL,
      expires_at timestamp(3) without time zone NOT NULL,
      used_at timestamp(3) without time zone,
      created_at timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_customer_session_hash ON "CustomerSession"(refresh_token_hash);
    CREATE INDEX IF NOT EXISTS idx_customer_email_lower ON "CrmCustomer"(LOWER(email));
  `);
  schemaReady = true;
}

const authenticateCustomer = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    const token = header.slice(7).trim();
    const decoded = jwt.verify(token, env.jwtSecret);
    if (decoded.domain !== 'ECOM_CUSTOMER') {
      return res.status(401).json({ success: false, message: 'Invalid session token.' });
    }
    await ensureCustomerAuthSchema();
    if (decoded.sid) {
      const sRes = await crmPool.query(
        `SELECT id, revoked_at, expires_at FROM "CustomerSession" WHERE id = $1 LIMIT 1`,
        [decoded.sid]
      );
      const sess = sRes.rows[0];
      if (!sess || sess.revoked_at || new Date(sess.expires_at) <= new Date()) {
        return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
      }
    }
    req.customer = decoded;
    return next();
  } catch {
    return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
  }
};

router.post('/register', async (req, res, next) => {
  try {
    await ensureCustomerAuthSchema();
    const fullName = String(req.body?.fullName || req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const rawPhone = String(req.body?.phone || req.body?.mobile || '').trim();
    const mobile = rawPhone.replace(/\D/g, '').slice(-10) || (email ? `em_${hashToken(email).slice(0, 10)}` : '');
    const password = String(req.body?.password || '');

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter your full name.' });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
    }

    const dup = await crmPool.query(
      `SELECT id, email, mobile FROM "CrmCustomer" WHERE LOWER(COALESCE(email, '')) = $1 OR mobile = $2 LIMIT 1`,
      [email, mobile]
    );
    if (dup.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email or mobile number already exists.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const ins = await crmPool.query(
      `
        INSERT INTO "CrmCustomer" (name, mobile, email, password_hash, active, is_active, "createdAt", "updatedAt")
        VALUES ($1, $2, $3, $4, 1, true, NOW(), NOW())
        RETURNING *
      `,
      [fullName, mobile, email, passwordHash]
    );
    const customer = ins.rows[0];
    const sessionId = crypto.randomUUID();
    const accessToken = signAccessToken(customer, sessionId);
    const refreshToken = signRefreshToken(customer, sessionId);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    await crmPool.query(
      `INSERT INTO "CustomerSession" (id, customer_id, refresh_token_hash, device_name, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, customer.id, hashToken(refreshToken), req.body?.deviceName || 'Hopkid Customer', expiresAt]
    );

    const formatted = formatCustomer(customer);
    return res.status(201).json({
      success: true,
      token: accessToken,
      user: formatted,
      data: { accessToken, refreshToken, customer: formatted },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    await ensureCustomerAuthSchema();
    const rawId = String(req.body?.identifier || req.body?.email || req.body?.phone || req.body?.mobile || '').trim();
    const password = String(req.body?.password || '');

    if (!rawId || !password) {
      return res.status(400).json({ success: false, message: 'Please enter valid login details.' });
    }

    const isEmail = rawId.includes('@');
    const normalizedEmail = rawId.toLowerCase();
    const normalizedMobile = rawId.replace(/\D/g, '').slice(-10);

    const result = isEmail
      ? await crmPool.query(`SELECT * FROM "CrmCustomer" WHERE LOWER(COALESCE(email, '')) = $1 LIMIT 1`, [normalizedEmail])
      : await crmPool.query(`SELECT * FROM "CrmCustomer" WHERE mobile = $1 OR RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', '', 'g'), 10) = $2 LIMIT 1`, [rawId, normalizedMobile]);

    const customer = result.rows[0];
    if (!customer || !customer.password_hash) {
      return res.status(401).json({ success: false, message: 'Invalid mobile number/email or password.' });
    }

    if (customer.active === 0 || customer.is_active === false) {
      return res.status(403).json({ success: false, message: 'Your account is inactive or access is restricted.' });
    }

    const valid = await bcrypt.compare(password, customer.password_hash);
    if (!valid) {
      return res.status(401).json({ success: false, message: 'Invalid mobile number/email or password.' });
    }

    const sessionId = crypto.randomUUID();
    const accessToken = signAccessToken(customer, sessionId);
    const refreshToken = signRefreshToken(customer, sessionId);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    await crmPool.query(
      `INSERT INTO "CustomerSession" (id, customer_id, refresh_token_hash, device_name, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, customer.id, hashToken(refreshToken), req.body?.deviceName || 'Hopkid Customer', expiresAt]
    );
    await crmPool.query(`UPDATE "CrmCustomer" SET last_login_at = NOW(), "updatedAt" = NOW() WHERE id = $1`, [customer.id]);

    const formatted = formatCustomer(customer);
    return res.json({
      success: true,
      token: accessToken,
      user: formatted,
      data: { accessToken, refreshToken, customer: formatted },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/refresh', async (req, res, next) => {
  try {
    const refreshToken = String(req.body?.refreshToken || '');
    if (!refreshToken) {
      return res.status(400).json({ success: false, message: 'Refresh token is required.' });
    }
    let decoded;
    try {
      decoded = jwt.verify(refreshToken, CUSTOMER_REFRESH_SECRET);
    } catch {
      decoded = null;
    }

    if (decoded?.domain === 'ECOM_ADMIN') {
      await ensureAdminSessionSchema();
      const sessionResult = await mainPool.query(
        `SELECT s.id, s."userId", s."expiresAt", u.email, u."fullName", u."isActive", r.name AS "roleName"
         FROM "EcomAdminSession" s
         JOIN "User" u ON u.id = s."userId"
         JOIN "Role" r ON r.id = u."roleId"
         WHERE s."refreshTokenHash" = $1 LIMIT 1`,
        [hashToken(refreshToken)]
      );
      const session = sessionResult.rows[0];
      if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date() || !session.isActive) {
        return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
      }
      const sessionId = crypto.randomUUID();
      const nextAccess = jwt.sign(
        { sub: session.userId, email: session.email, role: session.roleName, domain: 'ECOM_ADMIN', sid: sessionId },
        env.jwtSecret,
        { expiresIn: env.jwtExpiresIn || '1d' }
      );
      const nextRefresh = jwt.sign(
        { sub: session.userId, domain: 'ECOM_ADMIN', sid: sessionId, jti: crypto.randomUUID() },
        CUSTOMER_REFRESH_SECRET,
        { expiresIn: '7d' }
      );
      await mainPool.query(`UPDATE "EcomAdminSession" SET "revokedAt" = NOW() WHERE id = $1`, [session.id]);
      await mainPool.query(
        `INSERT INTO "EcomAdminSession" (id, "userId", "refreshTokenHash", "deviceName", "expiresAt") VALUES ($1, $2, $3, $4, $5)`,
        [sessionId, session.userId, hashToken(nextRefresh), 'Hopkid Ecom Admin Web', new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
      );
      return res.json({ success: true, data: { accessToken: nextAccess, refreshToken: nextRefresh } });
    }

    if (!decoded || decoded.domain !== 'ECOM_CUSTOMER') {
      return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
    }
    await ensureCustomerAuthSchema();

    const sRes = await crmPool.query(
      `
        SELECT s.*, c.email, c.mobile, c.active, c.is_active
        FROM "CustomerSession" s
        JOIN "CrmCustomer" c ON c.id = s.customer_id
        WHERE s.refresh_token_hash = $1
        LIMIT 1
      `,
      [hashToken(refreshToken)]
    );
    const sess = sRes.rows[0];
    if (!sess || sess.revoked_at || new Date(sess.expires_at) <= new Date() || sess.active === 0 || sess.is_active === false) {
      return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
    }

    const newSessionId = crypto.randomUUID();
    const customer = { id: sess.customer_id, email: sess.email, mobile: sess.mobile };
    const nextAccess = signAccessToken(customer, newSessionId);
    const nextRefresh = signRefreshToken(customer, newSessionId);

    await crmPool.query(`UPDATE "CustomerSession" SET revoked_at = NOW() WHERE id = $1`, [sess.id]);
    await crmPool.query(
      `INSERT INTO "CustomerSession" (id, customer_id, refresh_token_hash, device_name, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [newSessionId, sess.customer_id, hashToken(nextRefresh), sess.device_name, sess.expires_at]
    );

    return res.json({
      success: true,
      data: { accessToken: nextAccess, refreshToken: nextRefresh },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', async (req, res) => {
  try {
    await ensureCustomerAuthSchema();
    const refreshToken = req.body?.refreshToken ? String(req.body.refreshToken) : null;
    if (refreshToken) {
      await crmPool.query(`UPDATE "CustomerSession" SET revoked_at = NOW() WHERE refresh_token_hash = $1`, [hashToken(refreshToken)]);
    }
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const decoded = jwt.decode(header.slice(7).trim());
      if (decoded?.sid) {
        await crmPool.query(`UPDATE "CustomerSession" SET revoked_at = NOW() WHERE id = $1`, [decoded.sid]);
      }
    }
  } catch {
    // Best-effort revoke
  }
  return res.json({ success: true, message: 'Logged out successfully.' });
});

router.get('/me', authenticateCustomer, async (req, res, next) => {
  try {
    const result = await crmPool.query(`SELECT * FROM "CrmCustomer" WHERE id = $1 LIMIT 1`, [Number(req.customer.sub)]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const formatted = formatCustomer(result.rows[0]);
    return res.json({ success: true, user: formatted, data: formatted });
  } catch (err) {
    return next(err);
  }
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    await ensureCustomerAuthSchema();
    const identifier = String(req.body?.identifier || req.body?.email || req.body?.mobile || '').trim();
    if (!identifier) {
      return res.status(400).json({ success: false, message: 'Please enter your registered email or mobile number.' });
    }
    // Always return identical non-enumerating response
    return res.json({
      success: true,
      message: 'If an account matches those details, password reset instructions will be sent once SMS/email delivery is enabled.',
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    await ensureCustomerAuthSchema();
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    if (!token || password.length < 6) {
      return res.status(400).json({ success: false, message: 'Valid reset token and password (min 6 characters) are required.' });
    }
    const tokenRes = await crmPool.query(
      `SELECT * FROM "CustomerPasswordReset" WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() LIMIT 1`,
      [hashToken(token)]
    );
    const resetRow = tokenRes.rows[0];
    if (!resetRow) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset token.' });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    await crmPool.query(`UPDATE "CrmCustomer" SET password_hash = $1, "updatedAt" = NOW() WHERE id = $2`, [passwordHash, resetRow.customer_id]);
    await crmPool.query(`UPDATE "CustomerPasswordReset" SET used_at = NOW() WHERE id = $1`, [resetRow.id]);
    await crmPool.query(`UPDATE "CustomerSession" SET revoked_at = NOW() WHERE customer_id = $1`, [resetRow.customer_id]);
    return res.json({ success: true, message: 'Password updated successfully. Please log in.' });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/login', async (req, res, next) => {
  try {
    const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '')
      .trim()
      .toLowerCase();
    const password = String(req.body?.password || '');
    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username or email and password are required.',
      });
    }

    // 1. Check Ecommerce Admin "User" table in main database first (e.g. admin@hopkid.com, admin@hopkid.in)
    const ecomRes = await mainPool
      .query(
        `
          SELECT u.id, u.email, u.phone, u."passwordHash", u."fullName", u."isActive", r.name AS "roleName"
          FROM "User" u
          JOIN "Role" r ON r.id = u."roleId"
          WHERE u."deletedAt" IS NULL
            AND (LOWER(u.email) = $1 OR COALESCE(u.phone, '') = $1)
          LIMIT 1
        `,
        [identifier]
      )
      .catch(() => ({ rows: [] }));

    const ecomUser = ecomRes.rows[0];
    if (ecomUser) {
      if (!ecomUser.isActive) {
        return res.status(403).json({
          success: false,
          message: 'Your account is inactive. Please contact your administrator.',
        });
      }
      const validEcom = await bcrypt.compare(password, ecomUser.passwordHash);
      if (!validEcom) {
        return res.status(401).json({ success: false, message: 'Invalid username/email or password.' });
      }

      const normalizedRole =
        String(ecomUser.roleName || '').toLowerCase().includes('super admin')
          ? 'SUPER_ADMIN'
          : String(ecomUser.roleName || 'ADMIN').toUpperCase().replace(/\s+/g, '_');

      const sessionId = crypto.randomUUID();
      const accessToken = jwt.sign(
        {
          sub: ecomUser.id,
          email: ecomUser.email,
          role: normalizedRole,
          domain: 'ECOM_ADMIN',
          sid: sessionId,
        },
        env.jwtSecret,
        { expiresIn: env.jwtExpiresIn || '1d' }
      );
      const refreshToken = jwt.sign(
        { sub: ecomUser.id, domain: 'ECOM_ADMIN', sid: sessionId, jti: crypto.randomUUID() },
        CUSTOMER_REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      await ensureAdminSessionSchema();
      await mainPool.query(
        `INSERT INTO "EcomAdminSession" (id, "userId", "refreshTokenHash", "deviceName", "expiresAt")
         VALUES ($1, $2, $3, $4, $5)`,
        [sessionId, ecomUser.id, hashToken(refreshToken), req.body?.deviceName || 'Hopkid Ecom Admin Web', new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
      );

      await mainPool
        .query(`UPDATE "User" SET "lastLoginAt" = NOW(), "updatedAt" = NOW() WHERE id = $1`, [ecomUser.id])
        .catch(() => {});

      return res.json({
        success: true,
        message: 'Login successful',
        data: {
          accessToken,
          refreshToken,
          user: {
            id: String(ecomUser.id),
            email: ecomUser.email,
            fullName: ecomUser.fullName,
            role: normalizedRole,
            permissions: [],
          },
        },
      });
    }

    // CRM users authenticate only through /crm/auth/login. Keep the ecommerce
    // admin endpoint scoped to the ecommerce User table and ECOM_ADMIN tokens.
    return res.status(401).json({ success: false, message: 'Invalid username/email or password.' });
  } catch (err) {
    return next(err);
  }
});

router.post('/oauth/:provider', (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!['google', 'apple'].includes(provider)) {
    return res.status(400).json({ success: false, message: 'Unsupported OAuth provider.' });
  }
  return res.status(501).json({
    success: false,
    message: `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not configured yet on this server.`,
  });
});

module.exports = router;
