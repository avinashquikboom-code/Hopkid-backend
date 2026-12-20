const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listEligibleSalesmen, validateEligibleSalesman } = require('../integrations/hrmEmployees.service');

const router = express.Router();
router.use(authenticateCrm);

router.get('/salesmen', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const salesmen = await listEligibleSalesmen({
      branchId: req.query.branchId,
      search: req.query.search,
      page: req.query.page,
      limit: req.query.limit || 50,
    });
    return res.json({ success: true, data: { salesmen }, salesmen });
  } catch (err) {
    return next(err);
  }
});

const handleBootstrap = async (req, res, next) => {
  try {
    const [salesmen, branchesRes, regRes, chargeRes, setRes] = await Promise.all([
      listEligibleSalesmen({ branchId: req.query.branchId, limit: 50 }),
      crmPool.query(`SELECT * FROM "CrmBranch" WHERE active = 1 ORDER BY is_default DESC, id ASC`),
      crmPool.query(`SELECT * FROM "CrmPosRegister" WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1`),
      crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'additional-charges' AND active = 1`),
      crmPool.query(`SELECT value FROM "CrmSetting" WHERE key = 'pos_settings' LIMIT 1`),
    ]);
    const activeRegister = regRes.rows[0] || null;
    return res.json({
      success: true,
      salesmen,
      branches: branchesRes.rows,
      register: activeRegister,
      activeRegister,
      additionalCharges: chargeRes.rows.map((c) => ({ id: c.id, name: c.name, ...(c.data || {}) })),
      settings: setRes.rows[0]?.value || {},
    });
  } catch (err) {
    return next(err);
  }
};

router.get('/bootstrap', requireCrmPermission('pos', 'canView'), handleBootstrap);
router.get('/context', requireCrmPermission('pos', 'canView'), handleBootstrap);

router.post('/checkout', requireCrmPermission('pos', 'canCreate'), async (req, res, next) => {
  try {
    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) return res.status(400).json({ success: false, error: 'Cart is empty' });

    let salesman = null;
    if (body.salesman_id) {
      const v = await validateEligibleSalesman(body.salesman_id, body.branch_id);
      if (!v.valid) return res.status(400).json({ success: false, error: v.error });
      salesman = v.salesman;
    }

    const subtotal = items.reduce((s, it) => s + Number(it.unit_cost ?? it.selling_price ?? it.mrp ?? 0) * Number(it.qty || 1), 0);
    const total = Math.max(0, Number(body.total_amount ?? subtotal - Number(body.flat_discount || 0) + Number(body.additional_charges || 0)));
    const isHold = body.hold === true || body.status === 'HOLD';
    const invoiceNo = body.invoice_no || `${isHold ? 'HOLD' : 'INV'}-${Date.now()}`;
    const invoiceDate = new Date().toISOString().slice(0, 10);

    const client = await crmPool.connect();
    let invoice;
    try {
      await client.query('BEGIN');
      if (!isHold) {
        for (const it of items) {
          if (it.variant_id) {
            await client.query(`UPDATE "CrmVariant" SET stock_qty = GREATEST(0, stock_qty - $1), "updatedAt" = NOW() WHERE id = $2`, [Number(it.qty || 1), Number(it.variant_id)]);
          }
        }
      }
      const ins = await client.query(
        `
          INSERT INTO "CrmInvoice" (
            invoice_no, invoice_date, customer_id, customer_name, salesman_id, salesman_code, salesman_name,
            branch_name, payment_mode, total_amount, paid_amount, due_amount, payment_status, status, items, "createdAt", "updatedAt"
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12, $13, $14::jsonb, NOW(), NOW())
          RETURNING *
        `,
        [
          invoiceNo, invoiceDate, body.customer_id ? Number(body.customer_id) : null, body.customer_name || 'Walk-in Customer',
          salesman?.id || null, salesman?.employeeCode || null, salesman?.name || null,
          body.branch_name || 'Hopkid Flagship - Bandra', body.payment_mode || 'CASH',
          Number(total.toFixed(2)), isHold ? 0 : Number(total.toFixed(2)),
          isHold ? 'HOLD' : 'PAID', isHold ? 'HOLD' : 'COMPLETED', JSON.stringify(items),
        ]
      );
      invoice = ins.rows[0];
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    await recordCrmAudit({
      req, actor: req.crmUser, action: 'CREATE', module: 'POS', entityType: 'CrmInvoice', entityId: invoice.id,
      description: `${isHold ? 'Held bill' : 'Completed POS checkout'} ${invoice.invoice_no} (₹${invoice.total_amount})`,
      newValues: { invoice_no: invoice.invoice_no, total_amount: invoice.total_amount, payment_mode: invoice.payment_mode, salesman_name: invoice.salesman_name },
    });

    return res.status(201).json({ invoice, items });
  } catch (err) {
    return next(err);
  }
});

router.get('/holds', requireCrmPermission('pos', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmInvoice" WHERE status = 'HOLD' ORDER BY id DESC`);
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/orders', requireCrmPermission('pos', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmInvoice" WHERE status <> 'HOLD' ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.get('/invoices', requireCrmPermission('sales', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmInvoice" ORDER BY id DESC LIMIT 100`);
    return res.json({ items: r.rows, total: r.rows.length });
  } catch (err) {
    return next(err);
  }
});

router.get('/sales-register', requireCrmPermission('pos', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmPosRegister" ORDER BY id DESC LIMIT 50`);
    return res.json({ items: r.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/sales-register/open', requireCrmPermission('pos', 'canCreate'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const r = await crmPool.query(
      `INSERT INTO "CrmPosRegister" (register_name, branch_name, opened_by, opening_cash, expected_cash, status, opened_at)
       VALUES ($1, $2, $3, $4, $4, 'OPEN', NOW()) RETURNING *`,
      [b.register_name || 'Main Till', b.branch_name || 'Hopkid Flagship - Bandra', req.crmUser.name, Number(b.opening_cash || 0)]
    );
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/exchanges', requireCrmPermission('pos', 'canView'), async (_req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'exchanges' ORDER BY id DESC`);
    return res.json({ items: r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, ...(x.data || {}) })) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
