const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listEligibleSalesmen, validateEligibleSalesman } = require('../employees/employees.service');
const { buildInvoicePdfBuffer } = require('./invoicePdf');
const {
  listOnlineOrders,
  getOnlineOrderById,
  updateOrderStatus,
  assignDeliveryAgent,
} = require('../online-orders/onlineOrders.service');

const router = express.Router();
router.use(authenticateCrm);

const isUnrestrictedAdmin = (user) => {
  const role = String(user?.roleName || '').toLowerCase();
  return role.includes('super admin') || role === 'admin' || role === 'owner';
};

const fetchInvoiceWithDetails = async (idOrNo) => {
  const isNumeric = /^\d+$/.test(String(idOrNo));
  const res = await crmPool.query(
    `
      SELECT inv.*,
             COALESCE(NULLIF(inv.customer_mobile, ''), c.mobile) AS customer_mobile,
             c.email AS customer_email,
             c.city AS customer_city,
             b.id AS resolved_branch_id,
             b.address AS branch_address,
             b.city AS branch_city,
             b.state AS branch_state,
             b.phone AS branch_phone,
             b.email AS branch_email,
             b.gstin AS branch_gstin
      FROM "CrmInvoice" inv
      LEFT JOIN "CrmCustomer" c ON c.id = inv.customer_id
      LEFT JOIN "CrmBranch" b ON (
        (inv.branch_id IS NOT NULL AND b.id = inv.branch_id)
        OR (inv.branch_id IS NULL AND LOWER(b.name) = LOWER(inv.branch_name))
      )
      WHERE ${isNumeric ? 'inv.id = $1' : 'LOWER(inv.invoice_no) = LOWER($1)'}
      LIMIT 1
    `,
    [isNumeric ? Number(idOrNo) : String(idOrNo)]
  );
  const row = res.rows[0];
  if (!row) return null;
  const branch = row.resolved_branch_id
    ? {
        id: row.resolved_branch_id,
        name: row.branch_name,
        address: row.branch_address,
        city: row.branch_city,
        state: row.branch_state,
        phone: row.branch_phone,
        email: row.branch_email,
        gstin: row.branch_gstin,
      }
    : { name: row.branch_name };
  const items = Array.isArray(row.items) ? row.items : [];
  return { invoice: row, items, branch };
};

const canAccessBranch = (user, invoice) => {
  if (isUnrestrictedAdmin(user)) return true;
  if (!user?.branchId) return true;
  if (invoice.branch_id && Number(invoice.branch_id) !== Number(user.branchId)) return false;
  return true;
};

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
            invoice_no, invoice_date, customer_id, customer_name, customer_mobile,
            salesman_id, salesman_code, salesman_name,
            branch_id, branch_name, created_by_id, created_by_name,
            ref_no, adjustments,
            payment_mode, total_amount, paid_amount, due_amount, payment_status, status, items, "createdAt", "updatedAt"
          )
          VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8,
            $9, $10, $11, $12,
            $13, $14::jsonb,
            $15, $16, $17, $18, $19, $20, $21::jsonb, NOW(), NOW()
          )
          RETURNING *
        `,
        [
          invoiceNo,
          invoiceDate,
          body.customer_id ? Number(body.customer_id) : null,
          body.customer_name || 'Walk-in Customer',
          body.customer_mobile || null,
          salesman?.id || null,
          salesman?.employeeCode || null,
          salesman?.name || null,
          body.branch_id ? Number(body.branch_id) : (req.crmUser?.branchId || null),
          body.branch_name || 'Hopkid Flagship - Bandra',
          req.crmUser?.id || null,
          req.crmUser?.name || req.crmUser?.username || 'POS User',
          body.ref_no || null,
          JSON.stringify(body.adjustments || {}),
          body.payment_mode || 'CASH',
          Number(total.toFixed(2)),
          isHold ? 0 : (body.payment_mode === 'CREDIT' || body.payment_mode === 'PAY_LATER' ? 0 : Number(total.toFixed(2))),
          isHold ? 0 : (body.payment_mode === 'CREDIT' || body.payment_mode === 'PAY_LATER' ? Number(total.toFixed(2)) : 0),
          isHold ? 'HOLD' : (body.payment_mode === 'CREDIT' || body.payment_mode === 'PAY_LATER' ? 'DUE' : 'PAID'),
          isHold ? 'HOLD' : 'COMPLETED',
          JSON.stringify(items),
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

router.get('/invoices', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || req.query.pageSize, 10) || 20));
    const offset = (page - 1) * limit;

    const search = String(req.query.search || '').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;
    const branchName = String(req.query.branchName || '').trim();
    const paymentMode = String(req.query.paymentMode || '').trim().toUpperCase();
    const status = String(req.query.status || '').trim().toUpperCase();
    const salesmanId = req.query.salesmanId ? Number(req.query.salesmanId) : null;
    const createdBy = String(req.query.createdBy || '').trim();
    const includeHolds = String(req.query.includeHolds || '').toLowerCase() === 'true';

    const where = [];
    const params = [];

    if (!includeHolds && !status) {
      where.push(`inv.status <> 'HOLD'`);
    }

    // Branch RBAC scoping for non-admin users
    if (!isUnrestrictedAdmin(req.crmUser) && req.crmUser?.branchId) {
      params.push(Number(req.crmUser.branchId));
      where.push(`(inv.branch_id = $${params.length} OR inv.branch_id IS NULL)`);
    } else if (branchId && Number.isFinite(branchId)) {
      params.push(branchId);
      const bIdx = params.length;
      where.push(`(inv.branch_id = $${bIdx} OR LOWER(inv.branch_name) = (SELECT LOWER(name) FROM "CrmBranch" WHERE id = $${bIdx} LIMIT 1))`);
    }

    if (branchName && branchName.toUpperCase() !== 'ALL') {
      params.push(branchName);
      where.push(`LOWER(inv.branch_name) = LOWER($${params.length})`);
    }

    if (search) {
      params.push(`%${search}%`);
      const sIdx = params.length;
      where.push(
        `(inv.invoice_no ILIKE $${sIdx}
          OR inv.customer_name ILIKE $${sIdx}
          OR COALESCE(inv.customer_mobile, c.mobile, '') ILIKE $${sIdx}
          OR COALESCE(inv.salesman_name, '') ILIKE $${sIdx}
          OR COALESCE(inv.created_by_name, '') ILIKE $${sIdx})`
      );
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      params.push(startDate);
      where.push(`inv.invoice_date >= $${params.length}`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      params.push(endDate);
      where.push(`inv.invoice_date <= $${params.length}`);
    }

    if (paymentMode && paymentMode !== 'ALL') {
      if (paymentMode === 'CREDIT' || paymentMode === 'PAY_LATER') {
        where.push(`UPPER(inv.payment_mode) IN ('CREDIT', 'PAY_LATER', 'PAY LATER')`);
      } else {
        params.push(paymentMode);
        where.push(`UPPER(inv.payment_mode) = $${params.length}`);
      }
    }

    if (status && status !== 'ALL') {
      params.push(status);
      where.push(`UPPER(inv.status) = $${params.length}`);
    }

    if (salesmanId && Number.isFinite(salesmanId)) {
      params.push(salesmanId);
      where.push(`inv.salesman_id = $${params.length}`);
    }

    if (createdBy && createdBy.toUpperCase() !== 'ALL') {
      params.push(createdBy);
      where.push(`LOWER(COALESCE(inv.created_by_name, '')) = LOWER($${params.length})`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const countRes = await crmPool.query(
      `SELECT COUNT(*)::int AS total
       FROM "CrmInvoice" inv
       LEFT JOIN "CrmCustomer" c ON c.id = inv.customer_id
       ${whereSql}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, limit, offset];
    const listRes = await crmPool.query(
      `
        SELECT inv.*,
               COALESCE(NULLIF(inv.customer_mobile, ''), c.mobile) AS customer_mobile,
               b.address AS branch_address,
               b.city AS branch_city,
               b.state AS branch_state,
               b.phone AS branch_phone,
               b.email AS branch_email,
               b.gstin AS branch_gstin
        FROM "CrmInvoice" inv
        LEFT JOIN "CrmCustomer" c ON c.id = inv.customer_id
        LEFT JOIN "CrmBranch" b ON (
          (inv.branch_id IS NOT NULL AND b.id = inv.branch_id)
          OR (inv.branch_id IS NULL AND LOWER(b.name) = LOWER(inv.branch_name))
        )
        ${whereSql}
        ORDER BY inv.id DESC
        LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
      `,
      listParams
    );

    const creatorsRes = await crmPool.query(
      `SELECT DISTINCT created_by_name FROM "CrmInvoice" WHERE created_by_name IS NOT NULL AND created_by_name <> '' ORDER BY created_by_name ASC`
    );

    return res.json({
      success: true,
      items: listRes.rows,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      filters: {
        createdByOptions: creatorsRes.rows.map((r) => r.created_by_name),
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/invoices/:id', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const result = await fetchInvoiceWithDetails(req.params.id);
    if (!result) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (!canAccessBranch(req.crmUser, result.invoice)) {
      return res.status(403).json({ success: false, error: 'Not authorized to access invoices from this branch' });
    }
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'VIEW', module: 'POS', entityType: 'CrmInvoice', entityId: result.invoice.id,
      description: `Viewed POS invoice ${result.invoice.invoice_no}`,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

router.get('/invoices/:id/print', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const result = await fetchInvoiceWithDetails(req.params.id);
    if (!result) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (!canAccessBranch(req.crmUser, result.invoice)) {
      return res.status(403).json({ success: false, error: 'Not authorized to print invoices from this branch' });
    }
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'PRINT', module: 'POS', entityType: 'CrmInvoice', entityId: result.invoice.id,
      description: `Printed POS invoice ${result.invoice.invoice_no}`,
    });
    return res.json({
      success: true,
      invoice: result.invoice,
      items: result.items,
      branch: result.branch,
      adjustments: result.invoice.adjustments || {},
      printedAt: new Date().toISOString(),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/invoices/:id/pdf', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const result = await fetchInvoiceWithDetails(req.params.id);
    if (!result) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (!canAccessBranch(req.crmUser, result.invoice)) {
      return res.status(403).json({ success: false, error: 'Not authorized to download invoices from this branch' });
    }
    const pdfBuffer = buildInvoicePdfBuffer(result);
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'EXPORT', module: 'POS', entityType: 'CrmInvoice', entityId: result.invoice.id,
      description: `Downloaded PDF for POS invoice ${result.invoice.invoice_no}`,
    });
    const safeNo = String(result.invoice.invoice_no || 'invoice').replace(/[^a-zA-Z0-9\-_]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Invoice-${safeNo}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    return next(err);
  }
});

router.patch('/invoices/:id', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const existing = await fetchInvoiceWithDetails(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (!canAccessBranch(req.crmUser, existing.invoice)) {
      return res.status(403).json({ success: false, error: 'Not authorized to edit invoices from this branch' });
    }
    if (String(existing.invoice.status).toUpperCase() === 'CANCELLED') {
      return res.status(400).json({ success: false, error: 'Cancelled invoices cannot be edited' });
    }

    const b = req.body || {};
    const customerName = b.customer_name !== undefined ? String(b.customer_name).trim() || 'Walk-in Customer' : existing.invoice.customer_name;
    const customerMobile = b.customer_mobile !== undefined ? String(b.customer_mobile).trim() || null : existing.invoice.customer_mobile;
    const paymentMode = b.payment_mode !== undefined ? String(b.payment_mode).trim().toUpperCase() : existing.invoice.payment_mode;
    const refNo = b.ref_no !== undefined ? String(b.ref_no).trim() || null : existing.invoice.ref_no;
    const notes = b.notes !== undefined ? String(b.notes).trim() || null : existing.invoice.notes;

    let salesmanId = existing.invoice.salesman_id;
    let salesmanCode = existing.invoice.salesman_code;
    let salesmanName = existing.invoice.salesman_name;
    if (b.salesman_name !== undefined && !b.salesman_id) {
      salesmanName = String(b.salesman_name).trim() || null;
    } else if (b.salesman_id) {
      const v = await validateEligibleSalesman(b.salesman_id, existing.invoice.branch_id);
      if (!v.valid) return res.status(400).json({ success: false, error: v.error });
      salesmanId = v.salesman.id;
      salesmanCode = v.salesman.employeeCode;
      salesmanName = v.salesman.name;
    }

    const upd = await crmPool.query(
      `
        UPDATE "CrmInvoice"
        SET customer_name = $1,
            customer_mobile = $2,
            salesman_id = $3,
            salesman_code = $4,
            salesman_name = $5,
            payment_mode = $6,
            ref_no = $7,
            notes = $8,
            "updatedAt" = NOW()
        WHERE id = $9
        RETURNING *
      `,
      [customerName, customerMobile, salesmanId, salesmanCode, salesmanName, paymentMode, refNo, notes, existing.invoice.id]
    );

    await recordCrmAudit({
      req, actor: req.crmUser, action: 'UPDATE', module: 'POS', entityType: 'CrmInvoice', entityId: existing.invoice.id,
      description: `Updated POS invoice ${existing.invoice.invoice_no}`,
      oldValues: {
        customer_name: existing.invoice.customer_name,
        customer_mobile: existing.invoice.customer_mobile,
        salesman_name: existing.invoice.salesman_name,
        payment_mode: existing.invoice.payment_mode,
        ref_no: existing.invoice.ref_no,
      },
      newValues: { customer_name: customerName, customer_mobile: customerMobile, salesman_name: salesmanName, payment_mode: paymentMode, ref_no: refNo },
    });

    return res.json({ success: true, invoice: upd.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.post('/invoices/:id/cancel', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const existing = await fetchInvoiceWithDetails(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (!canAccessBranch(req.crmUser, existing.invoice)) {
      return res.status(403).json({ success: false, error: 'Not authorized to cancel invoices from this branch' });
    }
    if (String(existing.invoice.status).toUpperCase() === 'CANCELLED') {
      return res.status(400).json({ success: false, error: 'Invoice is already cancelled' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ success: false, error: 'Cancellation reason is required' });
    }

    const upd = await crmPool.query(
      `
        UPDATE "CrmInvoice"
        SET status = 'CANCELLED',
            payment_status = 'CANCELLED',
            cancel_reason = $1,
            cancelled_by = $2,
            cancelled_at = NOW(),
            "updatedAt" = NOW()
        WHERE id = $3
        RETURNING *
      `,
      [reason, req.crmUser?.name || req.crmUser?.username || 'Admin', existing.invoice.id]
    );

    await recordCrmAudit({
      req, actor: req.crmUser, action: 'CANCEL', module: 'POS', entityType: 'CrmInvoice', entityId: existing.invoice.id,
      description: `Cancelled POS invoice ${existing.invoice.invoice_no}. Reason: ${reason}`,
      oldValues: { status: existing.invoice.status },
      newValues: { status: 'CANCELLED', cancel_reason: reason },
    });

    return res.json({ success: true, invoice: upd.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.delete('/invoices/:id', (_req, res) => {
  return res.status(405).json({
    success: false,
    error: 'Invoices cannot be permanently deleted. Use POST /invoices/:id/cancel with a reason.',
  });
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

// Branch-isolated POS Incoming Online Orders
router.get('/online-orders', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const effectiveUser = {
      ...req.crmUser,
      branchId: req.crmUser?.branchId || (req.query.branchId ? Number(req.query.branchId) : null),
    };
    const data = await listOnlineOrders({
      query: req.query,
      user: effectiveUser,
      enforceBranchIsolation: true,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

router.get('/online-orders/:id', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const effectiveUser = {
      ...req.crmUser,
      branchId: req.crmUser?.branchId || (req.query.branchId ? Number(req.query.branchId) : null),
    };
    const data = await getOnlineOrderById(req.params.id, {
      user: effectiveUser,
      enforceBranchIsolation: true,
    });
    if (!data) return res.status(404).json({ success: false, error: 'Online order not found' });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

router.patch('/online-orders/:id/status', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const effectiveUser = {
      ...req.crmUser,
      branchId: req.crmUser?.branchId || (req.body?.branchId ? Number(req.body.branchId) : null),
    };
    const result = await updateOrderStatus(
      req.params.id,
      { status: req.body?.status, reason: req.body?.reason || null },
      { actor: effectiveUser, requestId: req.requestId, enforceBranchIsolation: true }
    );
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'POS_ORDER_STATUS',
      module: 'POS',
      entityType: 'OnlineOrder',
      entityId: result.order.id,
      description: `POS updated order ${result.order.order_no} to ${result.order.order_status}`,
      newValues: { order_status: result.order.order_status, reason: req.body?.reason || null },
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

router.post('/online-orders/:id/handover', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const result = await assignDeliveryAgent(
      req.params.id,
      { agentId: req.body?.agentId ?? null, agentName: req.body?.agentName || 'Delivery Agent' },
      { actor: req.crmUser, requestId: req.requestId }
    );
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'POS_HANDOVER',
      module: 'POS',
      entityType: 'OnlineOrder',
      entityId: result.order.id,
      description: `Handed over ${result.order.order_no} to ${result.order.delivery_agent_name}`,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
