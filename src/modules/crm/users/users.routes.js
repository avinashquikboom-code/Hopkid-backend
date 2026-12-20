const express = require('express');
const bcrypt = require('bcryptjs');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const ALL_MODULES = [
  'dashboard', 'masters', 'inventory', 'contacts', 'purchase', 'stock_transfer',
  'pos', 'sales', 'payments', 'reports', 'crm', 'gift_cards', 'utilities',
  'user_management', 'settings', 'manage',
];

const usersRouter = express.Router();
usersRouter.use(authenticateCrm);

usersRouter.get('/', requireCrmPermission('user_management', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(
      `SELECT u.id, u.username, u.name, u.email, u."roleId" AS role_id, r.name AS role_name, u."branchId" AS branch_id, u.active, u."lastLoginAt", u."createdAt"
       FROM "CrmUser" u LEFT JOIN "CrmRole" r ON r.id = u."roleId" ORDER BY u.id DESC`
    );
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

usersRouter.post('/', requireCrmPermission('user_management', 'canCreate'), async (req, res, next) => {
  try {
    const { username, name, email, password, role_id, roleId, branch_id, branchId } = req.body || {};
    const passwordHash = await bcrypt.hash(String(password || 'hopkid123'), 10);
    const r = await crmPool.query(
      `INSERT INTO "CrmUser" (username, name, email, "passwordHash", "roleId", "branchId", active, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 1, NOW(), NOW()) RETURNING id, username, name, email, "roleId" AS role_id, active`,
      [String(username).trim().toLowerCase(), String(name).trim(), String(email).trim().toLowerCase(), passwordHash, Number(role_id || roleId || 1), branch_id || branchId ? Number(branch_id || branchId) : null]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: 'Users', entityType: 'CrmUser', entityId: r.rows[0].id, description: `Created CRM user ${r.rows[0].username}` });
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

usersRouter.put('/:id', requireCrmPermission('user_management', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const passwordHash = b.password ? await bcrypt.hash(String(b.password), 10) : null;
    const r = await crmPool.query(
      `UPDATE "CrmUser" SET name = COALESCE($1, name), email = COALESCE($2, email), "roleId" = COALESCE($3, "roleId"), "branchId" = COALESCE($4, "branchId"), "passwordHash" = COALESCE($5, "passwordHash"), active = COALESCE($6, active), "updatedAt" = NOW() WHERE id = $7 RETURNING id, username, name, email, "roleId" AS role_id, active`,
      [b.name ?? null, b.email ? String(b.email).toLowerCase() : null, b.role_id || b.roleId ? Number(b.role_id || b.roleId) : null, b.branch_id ?? b.branchId ?? null, passwordHash, b.active !== undefined ? Number(b.active) : null, id]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'UPDATE', module: 'Users', entityType: 'CrmUser', entityId: id, description: `Updated CRM user ${r.rows[0]?.username || id}` });
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

usersRouter.patch('/:id/status', requireCrmPermission('user_management', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const cur = await crmPool.query(`SELECT active, username FROM "CrmUser" WHERE id = $1 LIMIT 1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'User not found' });
    const nextActive = req.body?.active !== undefined ? Number(req.body.active) : cur.rows[0].active ? 0 : 1;
    const r = await crmPool.query(`UPDATE "CrmUser" SET active = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`, [nextActive, id]);
    await recordCrmAudit({ req, actor: req.crmUser, action: 'UPDATE', module: 'Users', entityType: 'CrmUser', entityId: id, description: `${nextActive ? 'Activated' : 'Deactivated'} CRM user ${cur.rows[0].username}` });
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

const rolesRouter = express.Router();
rolesRouter.use(authenticateCrm);

rolesRouter.get('/', requireCrmPermission('user_management', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmRole" ORDER BY id ASC`);
    return res.json({ items: r.rows, modules: ALL_MODULES });
  } catch (err) {
    return next(err);
  }
});

rolesRouter.post('/', requireCrmPermission('user_management', 'canCreate'), async (req, res, next) => {
  try {
    const r = await crmPool.query(
      `INSERT INTO "CrmRole" (name, permissions, "createdAt", "updatedAt") VALUES ($1, $2::jsonb, NOW(), NOW()) RETURNING *`,
      [String(req.body?.name || '').trim(), JSON.stringify(req.body?.permissions || {})]
    );
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

rolesRouter.put('/:id', requireCrmPermission('user_management', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const r = await crmPool.query(
      `UPDATE "CrmRole" SET name = COALESCE($1, name), permissions = COALESCE($2::jsonb, permissions), "updatedAt" = NOW() WHERE id = $3 RETURNING *`,
      [req.body?.name ? String(req.body.name).trim() : null, req.body?.permissions !== undefined ? JSON.stringify(req.body.permissions) : null, id]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'UPDATE', module: 'Roles', entityType: 'CrmRole', entityId: id, description: `Updated CRM role ${r.rows[0]?.name || id}` });
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

module.exports = { usersRouter, rolesRouter };
