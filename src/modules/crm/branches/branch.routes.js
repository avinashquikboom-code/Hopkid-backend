const express = require('express');
const bcrypt = require('bcryptjs');
const { crmPool } = require('../../../database');
const { singleImage } = require('../../../common/http/upload');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const controller = require('./branch.controller');
const { ensureBranchMasterSchema } = require('./branch.repository');

const router = express.Router();
router.use(authenticateCrm);

// Static / metadata routes MUST come before /:id
router.get('/stats', requireCrmPermission('masters', 'canView'), controller.getBranchStats);
router.get('/next-code', requireCrmPermission('masters', 'canView'), controller.getNextBranchCode);
router.get('/companies', requireCrmPermission('masters', 'canView'), controller.listCompanies);
router.get('/types', requireCrmPermission('masters', 'canView'), controller.listBranchTypes);
router.get('/geo/countries', requireCrmPermission('masters', 'canView'), controller.listCountries);
router.get('/geo/states', requireCrmPermission('masters', 'canView'), controller.listStates);
router.get('/geo/cities', requireCrmPermission('masters', 'canView'), controller.listCities);
router.post('/upload-logo', requireCrmPermission('masters', 'canEdit'), singleImage, controller.uploadLogo);

router.get('/', requireCrmPermission('masters', 'canView'), controller.listBranches);
router.get('/:id', requireCrmPermission('masters', 'canView'), controller.getBranchById);
router.post('/', requireCrmPermission('masters', 'canCreate'), controller.createBranch);
router.put('/:id', requireCrmPermission('masters', 'canEdit'), controller.updateBranch);
router.patch('/:id/status', requireCrmPermission('masters', 'canEdit'), controller.updateBranchStatus);

router.patch('/:id/pos-login', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    await ensureBranchMasterSchema();
    const branchId = Number(req.params.id);
    const enabled = Boolean(req.body?.enabled);
    const password = req.body?.password ? String(req.body.password) : '';

    const exRes = await crmPool.query(`SELECT id, code, name, active, pos_password_hash FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [branchId]);
    const branch = exRes.rows[0];
    if (!branch) return res.status(404).json({ success: false, error: 'Branch not found' });

    if (enabled && !branch.pos_password_hash && password.length < 6) {
      return res.status(400).json({ success: false, error: 'POS login password (min 6 characters) is required to enable store login.' });
    }

    let nextHash = branch.pos_password_hash;
    if (password) {
      if (password.length < 6) return res.status(400).json({ success: false, error: 'Password must be at least 6 characters.' });
      nextHash = await bcrypt.hash(password, 10);
    }

    const upd = await crmPool.query(
      `
        UPDATE "CrmBranch"
        SET pos_login_enabled = $1,
            pos_password_hash = $2,
            pos_failed_attempts = 0,
            pos_locked_until = NULL,
            "updatedAt" = NOW()
        WHERE id = $3
        RETURNING *
      `,
      [enabled, nextHash, branchId]
    );

    if (!enabled) {
      await crmPool.query(
        `UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE "deviceName" LIKE $1 AND "revokedAt" IS NULL`,
        [`POS Store:%:${branch.id}`]
      ).catch(() => {});
    }

    await recordCrmAudit({
      req, actor: req.crmUser, action: 'UPDATE', module: 'Branches', entityType: 'CrmBranch', entityId: branch.id,
      description: `${enabled ? 'Enabled' : 'Disabled'} POS Store Login for ${branch.name} (${branch.code})`,
    });

    const { pos_password_hash: _hidden, ...safe } = upd.rows[0];
    return res.json({ success: true, branch: { ...safe, status: safe.active === 1 ? 'ACTIVE' : 'INACTIVE' } });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/reset-pos-password', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    await ensureBranchMasterSchema();
    const branchId = Number(req.params.id);
    const password = String(req.body?.password || '');
    if (password.length < 6) {
      return res.status(400).json({ success: false, error: 'New password must be at least 6 characters.' });
    }
    const exRes = await crmPool.query(`SELECT id, code, name FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [branchId]);
    const branch = exRes.rows[0];
    if (!branch) return res.status(404).json({ success: false, error: 'Branch not found' });

    const hash = await bcrypt.hash(password, 10);
    await crmPool.query(
      `UPDATE "CrmBranch" SET pos_password_hash = $1, pos_login_enabled = true, pos_failed_attempts = 0, pos_locked_until = NULL, "updatedAt" = NOW() WHERE id = $2`,
      [hash, branchId]
    );
    await crmPool.query(
      `UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE "deviceName" LIKE $1 AND "revokedAt" IS NULL`,
      [`POS Store:%:${branch.id}`]
    ).catch(() => {});

    await recordCrmAudit({
      req, actor: req.crmUser, action: 'RESET_PASSWORD', module: 'Branches', entityType: 'CrmBranch', entityId: branch.id,
      description: `Reset POS Store Login password for ${branch.name} (${branch.code})`,
    });

    return res.json({ success: true, message: 'POS store password reset successfully.' });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', requireCrmPermission('masters', 'canDelete'), controller.deleteBranch);

module.exports = router;
