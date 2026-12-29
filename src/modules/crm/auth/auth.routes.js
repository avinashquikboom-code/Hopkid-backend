const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { crm, crmPool } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { rateLimit } = require('../../../common/middleware/rateLimit');
const { bearerToken } = require('../../../common/security/tokens');
const {
  SUPER_ADMIN,
  authenticateCrm,
  hashToken,
  signCrmAccessToken,
  signCrmRefreshToken,
  recordCrmAudit,
} = require('../middleware/crmAuth');

const extractRequestMeta = (req) => ({
  ipAddress: req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req?.ip || req?.socket?.remoteAddress || null,
  userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null,
});
const auth = require('./auth.service');

const formatUser = (u) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  roleId: u.roleId,
  roleName: u.roleName || 'Store POS',
  branchId: u.branchId,
  warehouseAccess: Array.isArray(u.warehouseAccess) ? u.warehouseAccess : [u.branchId || 1],
  permissions: u.rolePermissions || {},
});

let posColumnsReady = false;
const ensurePosLoginColumns = async () => {
  if (posColumnsReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmBranch"
      ADD COLUMN IF NOT EXISTS pos_login_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS pos_password_hash text,
      ADD COLUMN IF NOT EXISTS pos_last_login_at timestamp(3) without time zone,
      ADD COLUMN IF NOT EXISTS pos_failed_attempts integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS pos_locked_until timestamp(3) without time zone;
  `);
  posColumnsReady = true;
};

const router = express.Router();

router.post('/login', rateLimit({ max: 30 }), handle(async (req, res) => res.json({ success: true, ...(await auth.login(req)) })));
router.post('/google', rateLimit({ max: 30 }), handle(async (req, res) => res.json({ success: true, ...(await auth.loginWithGoogle(req)) })));
router.post('/refresh', handle(async (req, res) => res.json({ success: true, ...(await auth.refresh(req)) })));
router.post('/logout', handle(async (req, res) => {
  await auth.logout(req, bearerToken(req));
  return res.json({ success: true, ok: true });
}));
router.get('/me', authenticateCrm, handle(async (req, res) => res.json({ success: true, user: req.crmUser, branches: await auth.listBranches() })));
router.patch('/change-password', authenticateCrm, rateLimit({ max: 10, by: (req) => req.crmUser.id }), handle(async (req, res) => {
  const result = await auth.changePassword(req);
  return res.json({ success: true, ...result });
}));

/** Notes to everybody are for CRM staff. An account without any rights, such as an employee's, only gets its own. */
const isStaff = ({ roleName, permissions }) => roleName === SUPER_ADMIN || Object.values(permissions || {}).some((rights) => rights?.canView === true);
const mine = (req) => ({ OR: [{ userId: req.crmUser.id }, ...(isStaff(req.crmUser) ? [{ userId: null }] : [])] });
router.get('/notifications', authenticateCrm, handle(async (req, res) => {
  const [items, unreadCount] = await Promise.all([
    crm.crmNotification.findMany({ where: mine(req), orderBy: { id: 'desc' }, take: 30 }),
    crm.crmNotification.count({ where: { ...mine(req), is_read: 0 } }),
  ]);
  return res.json({ success: true, items, unreadCount });
}));
router.post('/notifications/read-all', authenticateCrm, handle(async (req, res) => {
  await crm.crmNotification.updateMany({ where: { ...mine(req), is_read: 0 }, data: { is_read: 1 } });
  return res.json({ success: true, ok: true });
}));

// Public list of active stores enabled for POS Store Login (never returns password hashes)
router.get('/stores', async (req, res, next) => {
  try {
    await ensurePosLoginColumns();
    const search = String(req.query.search || '').trim();
    const params = [];
    const where = [`active = 1`, `pos_login_enabled = true`, `pos_password_hash IS NOT NULL`];
    if (search) {
      params.push(`%${search}%`);
      where.push(`(name ILIKE $${params.length} OR code ILIKE $${params.length} OR COALESCE(city, '') ILIKE $${params.length})`);
    }
    const r = await crmPool.query(
      `SELECT id, code, name, city, type, active, pos_login_enabled
       FROM "CrmBranch"
       WHERE ${where.join(' AND ')}
       ORDER BY is_default DESC, name ASC
       LIMIT 100`,
      params
    );
    console.info(
      JSON.stringify({
        level: 'info',
        domain: 'POS_STORE_LIST',
        requestId: req.requestId || req.headers?.['x-request-id'] || null,
        search: search || null,
        eligibleCount: r.rows.length,
      })
    );
    return res.json({ success: true, stores: r.rows });
  } catch (err) {
    return next(err);
  }
});

// POS Store Login using canonical Branch ID + store password
router.post('/store-login', rateLimit({ max: 20 }), async (req, res, next) => {
  try {
    await ensurePosLoginColumns();
    const branchId = Number(req.body?.branchId ?? req.body?.storeId);
    const password = String(req.body?.password || '');
    if (!Number.isInteger(branchId) || branchId <= 0 || !password) {
      return res.status(400).json({ success: false, error: 'Please select a store and enter its password.' });
    }

    const brRes = await crmPool.query(`SELECT * FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [branchId]);
    const branch = brRes.rows[0];
    if (!branch) {
      return res.status(401).json({ success: false, error: 'Invalid store credentials.' });
    }
    if (branch.active !== 1) {
      return res.status(403).json({ success: false, error: 'This store is currently inactive. Contact administrator.' });
    }
    if (!branch.pos_login_enabled || !branch.pos_password_hash) {
      return res.status(403).json({ success: false, error: 'POS Store Login is not enabled for this store.' });
    }
    if (branch.pos_locked_until && new Date(branch.pos_locked_until) > new Date()) {
      return res.status(429).json({ success: false, error: 'Account temporarily locked due to failed attempts. Try again later.' });
    }

    const valid = await bcrypt.compare(password, branch.pos_password_hash);
    if (!valid) {
      const nextAttempts = Number(branch.pos_failed_attempts || 0) + 1;
      const lockUntil = nextAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
      await crmPool.query(
        `UPDATE "CrmBranch" SET pos_failed_attempts = $1, pos_locked_until = $2, "updatedAt" = NOW() WHERE id = $3`,
        [nextAttempts, lockUntil, branch.id]
      );
      await recordCrmAudit({
        req, action: 'LOGIN_FAILURE', module: 'POS_STORE_AUTH', entityType: 'CrmBranch', entityId: branch.id,
        description: `Failed POS store login for ${branch.name} (${branch.code})`, status: 'FAILURE',
      });
      return res.status(401).json({ success: false, error: 'Invalid store password. Please try again.' });
    }

    // Ensure canonical shadow CrmUser linked strictly to this branchId
    const storeUsername = `store:${branch.code.toLowerCase()}`;
    const roleRes = await crmPool.query(`SELECT id, name, permissions FROM "CrmRole" WHERE name ILIKE '%cashier%' OR name ILIKE '%staff%' ORDER BY id ASC LIMIT 1`);
    let roleRow = roleRes.rows[0];
    if (!roleRow) {
      const fallbackRole = await crmPool.query(`SELECT id, name, permissions FROM "CrmRole" ORDER BY id ASC LIMIT 1`);
      roleRow = fallbackRole.rows[0];
    }

    const posPermissions = {
      ...(roleRow?.permissions || {}),
      pos: { canView: true, canCreate: true, canEdit: true, canDelete: false },
      sales: { canView: true, canCreate: true, canEdit: false, canDelete: false },
      inventory: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    };

    const userUpsert = await crmPool.query(
      `
        INSERT INTO "CrmUser" (username, name, email, "passwordHash", "roleId", "branchId", "warehouseAccess", active, "createdAt", "updatedAt")
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 1, NOW(), NOW())
        ON CONFLICT (username) DO UPDATE
        SET name = EXCLUDED.name, "branchId" = EXCLUDED."branchId", active = 1, "updatedAt" = NOW()
        RETURNING id, username, name, email, "roleId", "branchId", "warehouseAccess", active
      `,
      [
        storeUsername,
        `${branch.name} POS`,
        branch.email || `${branch.code.toLowerCase()}@pos.hopkid.in`,
        branch.pos_password_hash,
        roleRow.id,
        branch.id,
        JSON.stringify([branch.id]),
      ]
    );
    const storeUser = {
      ...userUpsert.rows[0],
      roleName: 'Store POS',
      rolePermissions: posPermissions,
    };

    const sessionId = crypto.randomUUID();
    const token = signCrmAccessToken(storeUser, sessionId);
    const refreshToken = signCrmRefreshToken(storeUser, sessionId);
    const reqMeta = extractRequestMeta(req);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await crmPool.query(
      `
        INSERT INTO "CrmSession" (id, "userId", "refreshTokenHash", "deviceName", "ipAddress", "userAgent", "lastActivityAt", "expiresAt", "createdAt")
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, NOW())
      `,
      [
        sessionId,
        storeUser.id,
        hashToken(refreshToken),
        `POS Store:${branch.code}:${branch.id}`,
        reqMeta.ipAddress || null,
        reqMeta.userAgent || null,
        expiresAt,
      ]
    );
    await crmPool.query(
      `UPDATE "CrmBranch" SET pos_failed_attempts = 0, pos_locked_until = NULL, pos_last_login_at = NOW(), "updatedAt" = NOW() WHERE id = $1`,
      [branch.id]
    );

    await recordCrmAudit({
      req, actor: storeUser, action: 'LOGIN_SUCCESS', module: 'POS_STORE_AUTH', entityType: 'CrmBranch', entityId: branch.id,
      description: `POS Store Login succeeded for ${branch.name} (${branch.code})`, status: 'SUCCESS',
    });

    return res.json({
      success: true,
      token,
      refreshToken,
      user: formatUser(storeUser),
      branches: [{ id: branch.id, code: branch.code, name: branch.name, type: branch.type, is_default: 1 }],
      store: { id: branch.id, code: branch.code, name: branch.name, city: branch.city },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
