const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);

router.get('/customers', requireCrmPermission('contacts', 'canView'), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const r = await crmPool.query(
      search
        ? `SELECT * FROM "CrmCustomer" WHERE name ILIKE $1 OR mobile ILIKE $1 OR COALESCE(email, '') ILIKE $1 ORDER BY id DESC`
        : `SELECT * FROM "CrmCustomer" ORDER BY id DESC`,
      search ? [`%${search}%`] : []
    );
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.post('/customers', requireCrmPermission('contacts', 'canCreate'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const r = await crmPool.query(
      `INSERT INTO "CrmCustomer" (name, mobile, email, city, membership_tier, active, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 1, NOW(), NOW()) RETURNING *`,
      [String(b.name || '').trim(), String(b.mobile || b.phone || '').trim(), b.email || null, b.city || null, b.membership_tier || 'Silver']
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: 'Customers', entityType: 'CrmCustomer', entityId: r.rows[0].id, description: `Created customer ${r.rows[0].name}` });
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/suppliers', requireCrmPermission('contacts', 'canView'), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const r = await crmPool.query(
      search
        ? `SELECT * FROM "CrmSupplier" WHERE name ILIKE $1 OR phone ILIKE $1 OR COALESCE(company_name, '') ILIKE $1 ORDER BY id DESC`
        : `SELECT * FROM "CrmSupplier" ORDER BY id DESC`,
      search ? [`%${search}%`] : []
    );
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.post('/suppliers', requireCrmPermission('contacts', 'canCreate'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const r = await crmPool.query(
      `INSERT INTO "CrmSupplier" (name, company_name, phone, email, gstin, city, active, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 1, NOW(), NOW()) RETURNING *`,
      [String(b.name || '').trim(), b.company_name || null, String(b.phone || '').trim(), b.email || null, b.gstin || null, b.city || null]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: 'Suppliers', entityType: 'CrmSupplier', entityId: r.rows[0].id, description: `Created supplier ${r.rows[0].name}` });
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
