const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { crmPool } = require('../config/crmDatabase');
const {
  CRM_REFRESH_SECRET,
  hashToken,
  signCrmAccessToken,
  signCrmRefreshToken,
  authenticateCrm,
  recordCrmAudit,
  extractRequestMeta,
} = require('../middleware/crmAuth');

const router = express.Router();

const formatUser = (u) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  roleId: u.roleId,
  roleName: u.roleName || 'Staff',
  branchId: u.branchId,
  warehouseAccess: Array.isArray(u.warehouseAccess) ? u.warehouseAccess : [1],
  permissions: u.rolePermissions || {},
});

router.post('/login', async (req, res, next) => {
  try {
    const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '')
      .trim()
      .toLowerCase();
    const password = String(req.body?.password || '');
    if (!identifier || !password) {
      return res.status(400).json({ success: false, error: 'Username or email and password are required' });
    }

    const userRes = await crmPool.query(
      `
        SELECT u.*, r.name AS "roleName", r.permissions AS "rolePermissions"
        FROM "CrmUser" u
        JOIN "CrmRole" r ON r.id = u."roleId"
        WHERE LOWER(u.username) = $1 OR LOWER(u.email) = $1
        LIMIT 1
      `,
      [identifier]
    );
    const user = userRes.rows[0];

    if (!user) {
      await recordCrmAudit({
        req,
        action: 'LOGIN_FAILURE',
        module: 'Authentication',
        entityType: 'CrmUser',
        description: `Failed CRM login (unknown user) for ${identifier}`,
        status: 'FAILURE',
      });
      return res.status(401).json({ success: false, error: 'Invalid username/email or password' });
    }

    if (!user.active) {
      await recordCrmAudit({
        req,
        actor: user,
        action: 'LOGIN_FAILURE',
        module: 'Authentication',
        entityType: 'CrmUser',
        entityId: user.id,
        description: `Blocked login for inactive CRM user ${user.username}`,
        status: 'FAILURE',
      });
      return res.status(403).json({
        success: false,
        error: 'Your account is inactive. Please contact your administrator.',
      });
    }

    if (!(await bcrypt.compare(password, user.passwordHash))) {
      await recordCrmAudit({
        req,
        actor: user,
        action: 'LOGIN_FAILURE',
        module: 'Authentication',
        entityType: 'CrmUser',
        entityId: user.id,
        description: `Failed CRM login (wrong password) for ${user.username}`,
        status: 'FAILURE',
      });
      return res.status(401).json({ success: false, error: 'Invalid username/email or password' });
    }

    const sessionId = crypto.randomUUID();
    const token = signCrmAccessToken(user, sessionId);
    const refreshToken = signCrmRefreshToken(user, sessionId);
    const reqMeta = extractRequestMeta(req);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await crmPool.query(
      `
        INSERT INTO "CrmSession" (id, "userId", "refreshTokenHash", "deviceName", "ipAddress", "userAgent", "lastActivityAt", "expiresAt", "createdAt")
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, NOW())
      `,
      [
        sessionId,
        user.id,
        hashToken(refreshToken),
        req.body?.deviceName || 'CRM Portal',
        reqMeta.ipAddress || null,
        reqMeta.userAgent || null,
        expiresAt,
      ]
    );

    await crmPool.query(`UPDATE "CrmUser" SET "lastLoginAt" = NOW(), "updatedAt" = NOW() WHERE id = $1`, [user.id]);
    const branchRes = await crmPool.query(
      `SELECT id, code, name, type, is_default FROM "CrmBranch" WHERE active = 1 ORDER BY is_default DESC, id ASC`
    );

    await recordCrmAudit({
      req,
      actor: user,
      action: 'LOGIN_SUCCESS',
      module: 'Authentication',
      entityType: 'CrmUser',
      entityId: user.id,
      description: `${user.name} signed in to CRM`,
      status: 'SUCCESS',
    });

    return res.json({
      success: true,
      token,
      refreshToken,
      user: formatUser(user),
      branches: branchRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/refresh', async (req, res, next) => {
  try {
    const refreshToken = String(req.body?.refreshToken || '');
    if (!refreshToken) return res.status(400).json({ success: false, error: 'refreshToken is required' });
    try {
      jwt.verify(refreshToken, CRM_REFRESH_SECRET);
    } catch {
      await recordCrmAudit({
        req,
        action: 'REFRESH_FAILURE',
        module: 'Authentication',
        entityType: 'CrmSession',
        description: 'Refresh token signature invalid or expired',
        status: 'FAILURE',
      });
      return res.status(401).json({ success: false, error: 'Invalid or expired refresh token' });
    }

    const sessRes = await crmPool.query(
      `
        SELECT s.*, u.id AS "uId", u.username, u.name, u.email, u."roleId", u."branchId", u."warehouseAccess", u.active,
               r.name AS "roleName", r.permissions AS "rolePermissions"
        FROM "CrmSession" s
        JOIN "CrmUser" u ON u.id = s."userId"
        JOIN "CrmRole" r ON r.id = u."roleId"
        WHERE s."refreshTokenHash" = $1
        LIMIT 1
      `,
      [hashToken(refreshToken)]
    );
    const session = sessRes.rows[0];

    if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date() || !session.active) {
      await recordCrmAudit({
        req,
        actor: session ? { id: session.uId, name: session.name, username: session.username } : null,
        action: session && new Date(session.expiresAt) <= new Date() ? 'SESSION_EXPIRED' : 'REFRESH_FAILURE',
        module: 'Authentication',
        entityType: 'CrmSession',
        entityId: session?.id || null,
        description: 'CRM refresh rejected because session is expired, revoked, or inactive',
        status: 'FAILURE',
      });
      return res.status(401).json({ success: false, error: 'CRM session expired' });
    }

    const user = {
      id: session.uId,
      username: session.username,
      name: session.name,
      roleName: session.roleName,
    };
    const newSessionId = crypto.randomUUID();
    const newToken = signCrmAccessToken(user, newSessionId);
    const newRefresh = signCrmRefreshToken(user, newSessionId);
    const reqMeta = extractRequestMeta(req);

    const client = await crmPool.connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query(
        `UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE id = $1 AND "revokedAt" IS NULL`,
        [session.id]
      );
      if (upd.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(401).json({ success: false, error: 'CRM session expired' });
      }
      await client.query(
        `
          INSERT INTO "CrmSession" (id, "userId", "refreshTokenHash", "deviceName", "ipAddress", "userAgent", "lastActivityAt", "expiresAt", "createdAt")
          VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, NOW())
        `,
        [
          newSessionId,
          session.uId,
          hashToken(newRefresh),
          session.deviceName,
          reqMeta.ipAddress || session.ipAddress || null,
          reqMeta.userAgent || session.userAgent || null,
          session.expiresAt,
        ]
      );
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    return res.json({ success: true, token: newToken, refreshToken: newRefresh });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', async (req, res) => {
  const header = req.headers.authorization;
  let actorId = null;
  let actorName = null;
  let sessionId = null;

  if (header?.startsWith('Bearer ')) {
    try {
      const decoded = jwt.decode(header.slice(7).trim());
      if (decoded?.sub) actorId = Number(decoded.sub);
      if (decoded?.username) actorName = String(decoded.username);
      if (decoded?.sid) {
        sessionId = decoded.sid;
        await crmPool.query(`UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE id = $1`, [decoded.sid]).catch(() => {});
      }
    } catch {
      // ignore
    }
  }
  if (req.body?.refreshToken) {
    await crmPool
      .query(`UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE "refreshTokenHash" = $1`, [
        hashToken(String(req.body.refreshToken)),
      ])
      .catch(() => {});
  }

  await recordCrmAudit({
    req,
    actorUserId: actorId,
    actorName: actorName || 'CRM User',
    action: 'LOGOUT',
    module: 'Authentication',
    entityType: 'CrmSession',
    entityId: sessionId,
    description: `${actorName || 'User'} signed out of CRM`,
    status: 'SUCCESS',
  });

  return res.json({ success: true, ok: true });
});

router.get('/me', authenticateCrm, async (req, res, next) => {
  try {
    const branchRes = await crmPool.query(
      `SELECT id, code, name, type, is_default FROM "CrmBranch" WHERE active = 1 ORDER BY is_default DESC, id ASC`
    );
    return res.json({ success: true, user: req.crmUser, branches: branchRes.rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/notifications', authenticateCrm, async (req, res, next) => {
  try {
    const notifRes = await crmPool.query(
      `SELECT * FROM "CrmNotification" WHERE "userId" = $1 OR "userId" IS NULL ORDER BY "createdAt" DESC LIMIT 30`,
      [req.crmUser.id]
    );
    const unreadCount = notifRes.rows.filter((n) => n.is_read === 0).length;
    return res.json({ success: true, items: notifRes.rows, unreadCount });
  } catch (err) {
    return next(err);
  }
});

router.post('/notifications/read-all', authenticateCrm, async (req, res, next) => {
  try {
    await crmPool.query(
      `UPDATE "CrmNotification" SET is_read = 1 WHERE "userId" = $1 OR "userId" IS NULL`,
      [req.crmUser.id]
    );
    return res.json({ success: true, ok: true });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
