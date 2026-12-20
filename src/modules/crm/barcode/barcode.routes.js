const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);

router.get('/lookup', requireCrmPermission('inventory', 'canView'), async (req, res, next) => {
  try {
    const q = String(req.query.barcode || req.query.q || '').trim();
    if (!q) return res.status(400).json({ success: false, error: 'barcode is required' });
    const r = await crmPool.query(`SELECT * FROM "CrmVariant" WHERE barcode = $1 OR item_code = $1 LIMIT 1`, [q]);
    if (!r.rows[0]) return res.status(404).json({ success: false, error: 'Barcode not found' });
    return res.json({ success: true, variant: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/scans', requireCrmPermission('inventory', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmBarcodeScan" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/scan', requireCrmPermission('inventory', 'canView'), async (req, res, next) => {
  try {
    const barcode = String(req.body?.barcode || '').trim();
    const vRes = await crmPool.query(`SELECT * FROM "CrmVariant" WHERE barcode = $1 OR item_code = $1 LIMIT 1`, [barcode]);
    const v = vRes.rows[0] || null;
    await crmPool.query(
      `INSERT INTO "CrmBarcodeScan" (barcode, variant_id, product_id, product_name, matched, scanned_by, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [barcode, v?.id || null, v?.product_id || null, v?.product_name || null, Boolean(v), req.crmUser.username]
    );
    return res.json({ success: true, matched: Boolean(v), variant: v });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
