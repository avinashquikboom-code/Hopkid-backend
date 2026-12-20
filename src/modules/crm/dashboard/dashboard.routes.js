const express = require('express');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const { crmPool } = require('../config/crmDatabase');

const router = express.Router();
router.use(authenticateCrm);
const canViewDashboard = requireCrmPermission('dashboard', 'canView');
const round2 = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

const resolveBranchName = async (branchId) => {
  if (!branchId || String(branchId).toLowerCase() === 'all') return null;
  const numericId = Number(branchId);
  if (Number.isFinite(numericId) && numericId > 0) {
    const r = await crmPool.query(`SELECT name FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [numericId]);
    if (r.rows[0]?.name) return r.rows[0].name;
    const m = await crmPool.query(`SELECT name FROM "CrmMasterRecord" WHERE id = $1 AND collection = 'branches' LIMIT 1`, [numericId]);
    return m.rows[0]?.name || null;
  }
  return String(branchId).trim() || null;
};

const resolveDateBounds = ({ financialYear, fromDate, toDate }) => {
  if (fromDate || toDate) {
    return { gte: fromDate ? String(fromDate).slice(0, 10) : null, lte: toDate ? String(toDate).slice(0, 10) : null };
  }
  if (financialYear && /^\d{4}-\d{4}$/.test(String(financialYear).trim())) {
    const [s, e] = String(financialYear).trim().split('-');
    return { gte: `${s}-04-01`, lte: `${e}-03-31` };
  }
  return null;
};

const getInvoices = async ({ branchId, financialYear, fromDate, toDate }) => {
  const branchName = await resolveBranchName(branchId);
  const bounds = resolveDateBounds({ financialYear, fromDate, toDate });
  const params = [];
  const where = [`status NOT IN ('HOLD', 'CANCELLED')`];
  if (branchName) { params.push(branchName); where.push(`branch_name = $${params.length}`); }
  if (bounds?.gte) { params.push(bounds.gte); where.push(`invoice_date >= $${params.length}`); }
  if (bounds?.lte) { params.push(bounds.lte); where.push(`invoice_date <= $${params.length}`); }
  const res = await crmPool.query(`SELECT * FROM "CrmInvoice" WHERE ${where.join(' AND ')} ORDER BY id DESC`, params);
  return { invoices: res.rows, branchName, bounds };
};

const buildTrendPoints = (invoices, period = 'daily') => {
  const p = ['daily', 'weekly', 'monthly'].includes(String(period).toLowerCase()) ? String(period).toLowerCase() : 'daily';
  const map = new Map();
  for (const inv of invoices) {
    const d = String(inv.invoice_date || '').slice(0, 10);
    if (!d) continue;
    let key = d;
    if (p === 'monthly') key = d.slice(0, 7);
    else if (p === 'weekly') {
      const dt = new Date(`${d}T00:00:00Z`);
      if (!Number.isNaN(dt.getTime())) {
        const day = dt.getUTCDay();
        dt.setUTCDate(dt.getUTCDate() + (day === 0 ? -6 : 1 - day));
        key = dt.toISOString().slice(0, 10);
      }
    }
    const cur = map.get(key) || { date: key, sales: 0, bills: 0 };
    cur.sales = round2(cur.sales + Number(inv.total_amount || 0));
    cur.bills += 1;
    map.set(key, cur);
  }
  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
};

const buildPaymentModes = (invoices) => {
  const map = new Map();
  let totalAmount = 0;
  for (const inv of invoices) {
    const mode = String(inv.payment_mode || 'CASH').toUpperCase();
    const amt = Number(inv.total_amount || 0);
    totalAmount += amt;
    const cur = map.get(mode) || { name: mode, value: 0, count: 0 };
    cur.value = round2(cur.value + amt);
    cur.count += 1;
    map.set(mode, cur);
  }
  return {
    totalAmount: round2(totalAmount),
    modes: Array.from(map.values())
      .map((m) => ({ ...m, percentage: totalAmount > 0 ? round2((m.value / totalAmount) * 100) : 0 }))
      .sort((a, b) => b.value - a.value),
  };
};

const handleOverview = async (req, res, next) => {
  try {
    const { invoices, branchName, bounds } = await getInvoices(req.query);
    const [custRes, supRes, purRes, expRes, prodRes, varRes, regRes, bankRes] = await Promise.all([
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmCustomer" WHERE active = 1`),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmSupplier" WHERE active = 1`),
      crmPool.query(`SELECT * FROM "CrmPurchase"`),
      crmPool.query(`SELECT * FROM "CrmExpense"`),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmProduct" WHERE active = 1`),
      crmPool.query(
        branchName
          ? `SELECT * FROM "CrmVariant" WHERE active = 1 AND branch_name = $1`
          : `SELECT * FROM "CrmVariant" WHERE active = 1`,
        branchName ? [branchName] : []
      ),
      crmPool.query(
        branchName
          ? `SELECT * FROM "CrmPosRegister" WHERE status = 'OPEN' AND branch_name = $1`
          : `SELECT * FROM "CrmPosRegister" WHERE status = 'OPEN'`,
        branchName ? [branchName] : []
      ),
      crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'banks' AND active = 1`),
    ]);

    const purchases = purRes.rows.filter((p) => (!bounds?.gte || p.purchase_date >= bounds.gte) && (!bounds?.lte || p.purchase_date <= bounds.lte));
    const expenses = expRes.rows.filter((e) => (!bounds?.gte || e.expense_date >= bounds.gte) && (!bounds?.lte || e.expense_date <= bounds.lte));
    const variants = varRes.rows;

    const totalSales = round2(invoices.reduce((s, i) => s + Number(i.total_amount || 0), 0));
    const toReceive = round2(invoices.reduce((s, i) => s + Number(i.due_amount || 0), 0));
    const soldQuantity = invoices.reduce((s, i) => s + (Array.isArray(i.items) ? i.items.reduce((q, it) => q + Number(it.qty || 0), 0) : 0), 0);
    const totalPurchase = round2(purchases.reduce((s, p) => s + Number(p.total_amount || 0), 0));
    const totalPaid = round2(purchases.reduce((s, p) => s + Number(p.paid_amount || 0), 0));
    const toPay = round2(purchases.reduce((s, p) => s + Number(p.due_amount || 0), 0));
    const purchaseQuantity = purchases.reduce((s, p) => s + (Array.isArray(p.items) ? p.items.reduce((q, it) => q + Number(it.qty || 0), 0) : 0), 0);
    const totalExpense = round2(expenses.reduce((s, e) => s + Number(e.amount || 0), 0));
    const stockQuantity = variants.reduce((s, v) => s + Number(v.stock_qty || 0), 0);
    const stockValue = round2(variants.reduce((s, v) => s + Number(v.stock_qty || 0) * Number(v.purchase_price || 0), 0));
    const cashInHand = round2(regRes.rows.reduce((s, r) => s + Number(r.expected_cash || 0), 0));
    const bankBalance = round2(bankRes.rows.reduce((s, b) => s + Number(b.data?.current_balance || 0), 0));
    const onlineOrders = invoices.filter((i) => String(i.invoice_no || '').startsWith('ONL') || i.payment_mode === 'ONLINE').length;

    const varById = new Map(variants.map((v) => [v.id, v]));
    const varByCode = new Map(variants.filter((v) => v.item_code).map((v) => [String(v.item_code), v]));
    let rev = 0; let cost = 0;
    for (const inv of invoices) {
      for (const it of (Array.isArray(inv.items) ? inv.items : [])) {
        const qty = Number(it.qty || 0);
        if (qty <= 0) continue;
        const lineRev = Number(it.net_amount ?? it.total ?? Number(it.unit_price || it.selling_price || it.mrp || 0) * qty);
        const mv = (it.variant_id && varById.get(Number(it.variant_id))) || (it.item_code && varByCode.get(String(it.item_code)));
        rev += lineRev;
        cost += Number(it.purchase_price ?? mv?.purchase_price ?? 0) * qty;
      }
    }
    const grossProfit = rev > 0 ? round2(rev - cost) : 0;
    const avgProfitMargin = rev > 0 ? round2((grossProfit / rev) * 100) : 0;
    const avgCartValue = invoices.length ? round2(totalSales / invoices.length) : 0;
    const activeDays = new Set(invoices.map((i) => i.invoice_date).filter(Boolean)).size;
    const avgBills = activeDays > 0 ? round2(invoices.length / activeDays) : 0;

    const kpis = [
      { key: 'sales', label: 'Sales', value: totalSales, format: 'currency', route: '/sales/invoices' },
      { key: 'invoices', label: 'Invoices', value: invoices.length, format: 'number', route: '/sales/invoices' },
      { key: 'soldQuantity', label: 'Sold Quantity', value: soldQuantity, format: 'number', route: '/reports' },
      { key: 'customers', label: 'Customers', value: custRes.rows[0].c, format: 'number', route: '/contacts/customers' },
      { key: 'toReceive', label: 'To Receive', value: toReceive, format: 'currency', route: '/payments/payment-received' },
      { key: 'salesReturn', label: 'Sales Return', value: 0, format: 'currency', route: '/pos/exchanges' },
      { key: 'purchase', label: 'Purchase', value: totalPurchase, format: 'currency', route: '/purchase/list' },
      { key: 'purchaseBills', label: 'Purchase Bills', value: purchases.length, format: 'number', route: '/purchase/list' },
      { key: 'purchaseQuantity', label: 'Purchase Quantity', value: purchaseQuantity, format: 'number', route: '/purchase/list' },
      { key: 'suppliers', label: 'Suppliers', value: supRes.rows[0].c, format: 'number', route: '/contacts/suppliers' },
      { key: 'toPay', label: 'To Pay', value: toPay, format: 'currency', route: '/purchase/list' },
      { key: 'purchaseReturn', label: 'Purchase Return', value: 0, format: 'currency', route: '/purchase/returns' },
      { key: 'paid', label: 'Paid', value: totalPaid, format: 'currency', route: '/payments/take-money-out' },
      { key: 'expense', label: 'Expense', value: totalExpense, format: 'currency', route: '/payments/expenses' },
      { key: 'products', label: 'Products', value: prodRes.rows[0].c, format: 'number', route: '/inventory/products' },
      { key: 'stockQuantity', label: 'Stock Quantity', value: stockQuantity, format: 'number', route: '/inventory/products' },
      { key: 'stockValue', label: 'Stock Value', value: stockValue, format: 'currency', route: '/inventory/products' },
      { key: 'cashInHand', label: 'Cash in Hand', value: cashInHand, format: 'currency', route: '/pos/sales-register' },
      { key: 'grossProfit', label: 'Gross Profit', value: grossProfit, format: 'currency', route: '/reports' },
      { key: 'avgProfitMargin', label: 'Average Profit Margin', value: avgProfitMargin, format: 'percent', route: '/reports' },
      { key: 'avgCartValue', label: 'Average Cart Value', value: avgCartValue, format: 'currency', route: '/sales/invoices' },
      { key: 'avgBills', label: 'Average Bills', value: avgBills, format: 'number', route: '/sales/invoices' },
      { key: 'bankAccounts', label: 'Bank Accounts', value: bankBalance, format: 'currency', route: '/masters/banks' },
      { key: 'onlineOrders', label: 'Online Orders', value: onlineOrders, format: 'number', route: '/sales/invoices' },
    ];

    const paymentSummary = buildPaymentModes(invoices);
    return res.json({
      success: true,
      kpis,
      salesTrend: buildTrendPoints(invoices, req.query.period || 'daily'),
      paymentBreakdown: paymentSummary.modes,
      paymentTotal: paymentSummary.totalAmount,
      recentInvoices: invoices.slice(0, 10),
    });
  } catch (err) {
    return next(err);
  }
};

router.get('/overview', canViewDashboard, handleOverview);
router.get('/summary', canViewDashboard, handleOverview);

router.get('/sales-trend', canViewDashboard, async (req, res, next) => {
  try {
    const { invoices } = await getInvoices(req.query);
    const period = ['daily', 'weekly', 'monthly'].includes(String(req.query.period).toLowerCase()) ? String(req.query.period).toLowerCase() : 'daily';
    return res.json({ success: true, period, points: buildTrendPoints(invoices, period) });
  } catch (err) {
    return next(err);
  }
});

router.get('/payment-modes', canViewDashboard, async (req, res, next) => {
  try {
    const { invoices } = await getInvoices(req.query);
    return res.json({ success: true, ...buildPaymentModes(invoices) });
  } catch (err) {
    return next(err);
  }
});

router.get('/recent-invoices', canViewDashboard, async (req, res, next) => {
  try {
    const { invoices } = await getInvoices(req.query);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const start = (page - 1) * limit;
    return res.json({
      success: true,
      items: invoices.slice(start, start + limit),
      pagination: { page, limit, total: invoices.length, totalPages: Math.max(1, Math.ceil(invoices.length / limit)) },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/analytics', canViewDashboard, async (req, res, next) => {
  try {
    const { invoices, branchName, bounds } = await getInvoices(req.query);
    const [purRes, prodRes, varRes] = await Promise.all([
      crmPool.query(`SELECT purchase_date, total_amount FROM "CrmPurchase"`),
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmProduct" WHERE active = 1`),
      crmPool.query(
        branchName ? `SELECT stock_qty, purchase_price FROM "CrmVariant" WHERE active = 1 AND branch_name = $1` : `SELECT stock_qty, purchase_price FROM "CrmVariant" WHERE active = 1`,
        branchName ? [branchName] : []
      ),
    ]);
    const purchases = purRes.rows.filter((p) => (!bounds?.gte || p.purchase_date >= bounds.gte) && (!bounds?.lte || p.purchase_date <= bounds.lte));

    const monthlyMap = new Map();
    for (const i of invoices) {
      const m = String(i.invoice_date || '').slice(0, 7);
      if (!m) continue;
      const cur = monthlyMap.get(m) || { month: m, sales: 0, purchase: 0 };
      cur.sales = round2(cur.sales + Number(i.total_amount || 0));
      monthlyMap.set(m, cur);
    }
    for (const p of purchases) {
      const m = String(p.purchase_date || '').slice(0, 7);
      if (!m) continue;
      const cur = monthlyMap.get(m) || { month: m, sales: 0, purchase: 0 };
      cur.purchase = round2(cur.purchase + Number(p.total_amount || 0));
      monthlyMap.set(m, cur);
    }

    const smMap = new Map();
    for (const i of invoices) {
      const name = i.salesman_name || 'Walk-in / Direct';
      const cur = smMap.get(name) || { name, code: i.salesman_code || null, invoices: 0, sales: 0 };
      cur.invoices += 1;
      cur.sales = round2(cur.sales + Number(i.total_amount || 0));
      smMap.set(name, cur);
    }

    let stockQuantity = 0; let stockValue = 0; let lowStockCount = 0; let outOfStockCount = 0;
    for (const v of varRes.rows) {
      const q = Number(v.stock_qty || 0);
      stockQuantity += q;
      stockValue += q * Number(v.purchase_price || 0);
      if (q <= 0) outOfStockCount += 1;
      else if (q <= 5) lowStockCount += 1;
    }

    return res.json({
      success: true,
      purchaseVsSales: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
      topSalesmen: Array.from(smMap.values()).sort((a, b) => b.sales - a.sales).slice(0, 5),
      inventory: {
        totalProducts: prodRes.rows[0].c,
        totalVariants: varRes.rows.length,
        stockQuantity,
        stockValue: round2(stockValue),
        lowStockCount,
        outOfStockCount,
      },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
