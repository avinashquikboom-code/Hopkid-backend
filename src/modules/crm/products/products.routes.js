const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);

router.get('/products', requireCrmPermission('inventory', 'canView'), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const r = await crmPool.query(
      search
        ? `SELECT * FROM "CrmProduct" WHERE name ILIKE $1 OR sku ILIKE $1 OR COALESCE(barcode, '') ILIKE $1 ORDER BY id DESC`
        : `SELECT * FROM "CrmProduct" ORDER BY id DESC`,
      search ? [`%${search}%`] : []
    );
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.post('/products', requireCrmPermission('inventory', 'canCreate'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const sku = String(b.sku || `SKU-${Date.now()}`).trim();
    const barcode = String(b.barcode || sku).trim();
    const client = await crmPool.connect();
    let created;
    try {
      await client.query('BEGIN');
      const pRes = await client.query(
        `INSERT INTO "CrmProduct" (name, sku, barcode, brand_name, category_name, mrp, purchase_price, selling_price, commission_percent, total_stock, variant_count, active, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, 1, NOW(), NOW()) RETURNING *`,
        [String(b.name || '').trim(), sku, barcode, b.brand_name || null, b.category_name || null, Number(b.mrp || 0), Number(b.purchase_price || 0), Number(b.selling_price || b.mrp || 0), Number(b.commission_percent || 0), Number(b.total_stock || 0)]
      );
      created = pRes.rows[0];
      await client.query(
        `INSERT INTO "CrmVariant" (product_id, product_name, item_code, barcode, color_name, size_name, mrp, purchase_price, selling_price, stock_qty, commission_percent, active, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, NOW(), NOW())`,
        [created.id, created.name, `${sku}-STD`, barcode, b.color_name || 'Default', b.size_name || 'Free', created.mrp, created.purchase_price, created.selling_price, created.total_stock, created.commission_percent]
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: 'Products', entityType: 'CrmProduct', entityId: created.id, description: `Created CRM product ${created.name} (${created.sku})` });
    return res.status(201).json({ item: created });
  } catch (err) {
    return next(err);
  }
});

router.put('/products/:id', requireCrmPermission('inventory', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const r = await crmPool.query(
      `UPDATE "CrmProduct" SET name = COALESCE($1, name), mrp = COALESCE($2, mrp), selling_price = COALESCE($3, selling_price), purchase_price = COALESCE($4, purchase_price), total_stock = COALESCE($5, total_stock), "updatedAt" = NOW() WHERE id = $6 RETURNING *`,
      [b.name ?? null, b.mrp !== undefined ? Number(b.mrp) : null, b.selling_price !== undefined ? Number(b.selling_price) : null, b.purchase_price !== undefined ? Number(b.purchase_price) : null, b.total_stock !== undefined ? Number(b.total_stock) : null, id]
    );
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/variants', requireCrmPermission('inventory', 'canView'), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const r = await crmPool.query(
      search
        ? `SELECT * FROM "CrmVariant" WHERE product_name ILIKE $1 OR item_code ILIKE $1 OR barcode ILIKE $1 ORDER BY id DESC`
        : `SELECT * FROM "CrmVariant" ORDER BY id DESC`,
      search ? [`%${search}%`] : []
    );
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.get('/stock-verification', requireCrmPermission('inventory', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'stock-verification' ORDER BY id DESC`);
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/not-found-register', requireCrmPermission('inventory', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmBarcodeScan" WHERE matched = false ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
