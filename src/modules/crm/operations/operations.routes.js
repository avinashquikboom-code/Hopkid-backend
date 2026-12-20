const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);

router.get('/purchases', requireCrmPermission('purchase', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmPurchase" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/purchase-returns', requireCrmPermission('purchase', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'purchase-returns' ORDER BY id DESC`);
    return res.json({ items: r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, ...(x.data || {}) })) });
  } catch (err) { return next(err); }
});

router.get('/stock-transfers', requireCrmPermission('stock_transfer', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmStockTransfer" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/stock-requests', requireCrmPermission('stock_transfer', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmStockRequest" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/payments', requireCrmPermission('payments', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmPayment" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/expenses', requireCrmPermission('payments', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmExpense" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/vouchers', requireCrmPermission('gift_cards', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmVoucher" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/webhooks', requireCrmPermission('settings', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmWebhook" ORDER BY id DESC`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/reports', requireCrmPermission('reports', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmInvoice" WHERE status <> 'HOLD' ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

router.get('/settings/:key', requireCrmPermission('settings', 'canView'), async (req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmSetting" WHERE key = $1 LIMIT 1`, [req.params.key]);
    return res.json({ key: req.params.key, value: r.rows[0]?.value || {} });
  } catch (err) { return next(err); }
});

router.put('/settings/:key', requireCrmPermission('settings', 'canEdit'), async (req, res, next) => {
  try {
    const r = await crmPool.query(
      `INSERT INTO "CrmSetting" (key, value, "updatedAt") VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW() RETURNING *`,
      [req.params.key, JSON.stringify(req.body?.value ?? req.body ?? {})]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'UPDATE', module: 'Settings', entityType: 'CrmSetting', entityId: req.params.key, description: `Updated setting ${req.params.key}` });
    return res.json({ item: r.rows[0] });
  } catch (err) { return next(err); }
});

router.get('/ecommerce/orders', requireCrmPermission('pos', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmInvoice" WHERE invoice_no LIKE 'ONL%' OR payment_mode = 'ONLINE' ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows });
  } catch (err) { return next(err); }
});

module.exports = router;
