/** The figures of the CRM dashboard. The database adds them up, so no list of bills is loaded. */
const { crmPool } = require('../../../database');
const { money } = require('../../../common/utils/documentNumber');

const DAY = /^\d{4}-\d{2}-\d{2}/;
const items = (column) => `jsonb_array_elements(CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]' END)`;
/** The variant id of a bill line as a number, so that the primary key finds the variant. Comparing ids as text reads the whole table for every bill. */
const variantIdOf = (value) => `(CASE WHEN (${value}) ~ '^[0-9]{1,9}$' THEN (${value})::int END)`;

function readFilter({ branchId, financialYear, fromDate, toDate }) {
  let from = DAY.test(fromDate) ? fromDate.slice(0, 10) : null;
  let to = DAY.test(toDate) ? toDate.slice(0, 10) : null;
  const year = !from && !to && String(financialYear || '').trim().match(/^(\d{4})-(\d{4})$/);
  if (year) [from, to] = [`${year[1]}-04-01`, `${year[2]}-03-31`];
  return { branchId: Number(branchId) > 0 ? Number(branchId) : null, from, to };
}

/** $1 branch id, $2 first day, $3 last day. Older rows have the name of the branch and not its id. */
const inPeriod = (column) => `($2::text IS NULL OR ${column} >= $2) AND ($3::text IS NULL OR ${column} <= $3)`;
const inBranch = (alias) => `($1::int IS NULL OR ${alias}.branch_id = $1 OR (${alias}.branch_id IS NULL AND ${alias}.branch_name = (SELECT name FROM "CrmBranch" WHERE id = $1)))`;
const orNoBranch = (alias) => `($1::int IS NULL OR ${alias}.branch_id = $1 OR ${alias}.branch_id IS NULL)`;
// The bills are wide (items and adjustments), so a report that uses them twice is faster reading them twice than writing them all to a temporary file.
const BILLS = `bills AS NOT MATERIALIZED (SELECT * FROM "CrmInvoice" i WHERE i.status NOT IN ('HOLD', 'CANCELLED') AND ${inBranch('i')} AND ${inPeriod('i.invoice_date')})`;
const PURCHASES = `purchases AS (SELECT * FROM "CrmPurchase" p WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')})`;

async function query(sql, filter, extra = []) {
  return (await crmPool.query(sql, [filter.branchId, filter.from, filter.to, ...extra])).rows;
}

const sumOf = (column) => `COALESCE(SUM(${column}), 0)::float`;
const sum = (column, from) => `(SELECT COALESCE(SUM(${column}), 0)::float FROM ${from})`;
const count = (from) => `(SELECT COUNT(*)::int FROM ${from})`;

async function totals(filter) {
  const [row] = await query(
    `WITH ${BILLS}, ${PURCHASES},
     head AS (
       SELECT ${sumOf('total_amount')} AS sales, COUNT(*)::int AS invoices, ${sumOf('due_amount')} AS "toReceive", COUNT(DISTINCT invoice_date)::int AS "activeDays" FROM bills
     ),
     lines AS (
       SELECT COALESCE((e->>'qty')::float, 0) AS qty,
              COALESCE((e->>'net_amount')::float, (e->>'total')::float, COALESCE((e->>'unit_price')::float, (e->>'unit_cost')::float, (e->>'selling_price')::float, (e->>'mrp')::float, 0) * COALESCE((e->>'qty')::float, 0)) AS revenue,
              COALESCE((e->>'purchase_price')::float, v.purchase_price, 0) * COALESCE((e->>'qty')::float, 0) AS cost
       FROM bills CROSS JOIN LATERAL ${items('bills.items')} e LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("e->>'variant_id'")}
     ),
     sold AS (SELECT ${sumOf('qty')} AS "soldQuantity", ${sumOf('revenue')} AS revenue, ${sumOf('cost')} AS cost FROM lines),
     bought AS (
       SELECT ${sumOf('total_amount')} AS purchase, COUNT(*)::int AS "purchaseBills", ${sumOf('paid_amount')} AS paid, ${sumOf('due_amount')} AS "toPay",
              ${sumOf(`(SELECT SUM((e->>'qty')::float) FROM ${items('purchases.items')} e)`)} AS "purchaseQuantity" FROM purchases
     ),
     stock AS (
       SELECT ${sumOf('l.on_hand')} AS "stockQuantity", ${sumOf('l.on_hand * v.purchase_price')} AS "stockValue" FROM "CrmInventoryLevel" l JOIN "CrmVariant" v ON v.id = l.variant_id
       WHERE v.active = 1 AND ($1::int IS NULL OR l.branch_id = $1)
     )
     SELECT head.*, sold.*, bought.*, stock.*,
            ${count('"CrmCustomer" WHERE active = 1')} AS customers, ${count('"CrmSupplier" WHERE active = 1')} AS suppliers, ${count('"CrmProduct" WHERE active = 1')} AS products,
            ${sum("(r.data->>'total_amount')::float", `"CrmMasterRecord" r WHERE r.collection = 'purchase-returns' AND ${inPeriod("r.data->>'return_date'")} AND ($1::int IS NULL OR r.data->>'branch_id' = $1::text)`)} AS "purchaseReturn",
            ${sum('x.amount', `"CrmExpense" x WHERE ${orNoBranch('x')} AND ${inPeriod('x.expense_date')}`)} AS expense,
            ${sum('g.expected_cash', `"CrmPosRegister" g WHERE g.status = 'OPEN' AND ${inBranch('g')}`)} AS "cashInHand",
            ${sum("NULLIF(b.data->>'current_balance', '')::float", `"CrmMasterRecord" b WHERE b.collection = 'banks' AND b.active = 1`)} AS "bankAccounts",
            ${count(`"OnlineOrder" o WHERE o.order_status <> 'CANCELLED' AND ($1::int IS NULL OR o.assigned_branch_id = $1) AND ${inPeriod(`to_char(o."createdAt" + INTERVAL '330 minutes', 'YYYY-MM-DD')`)}`)} AS "onlineOrders",
            ${sum('f.amount', `"OnlineOrderRefund" f JOIN "OnlineOrder" o ON o.id = f.order_id WHERE f.processed_at IS NOT NULL AND ($1::int IS NULL OR o.assigned_branch_id = $1) AND ${inPeriod(`to_char(f.processed_at + INTERVAL '330 minutes', 'YYYY-MM-DD')`)}`)} AS "salesReturn"
     FROM head, sold, bought, stock`,
    filter
  );
  const grossProfit = row.revenue > 0 ? row.revenue - row.cost : 0;
  return {
    ...row,
    grossProfit,
    avgProfitMargin: row.revenue > 0 ? (grossProfit / row.revenue) * 100 : 0,
    avgCartValue: row.invoices ? row.sales / row.invoices : 0,
    avgBills: row.activeDays ? row.invoices / row.activeDays : 0,
  };
}

/** [key, label, format, page] in the order of the dashboard. */
const KPIS = [
  ['sales', 'Sales', 'currency', '/sales/invoices'],
  ['invoices', 'Invoices', 'number', '/sales/invoices'],
  ['soldQuantity', 'Sold Quantity', 'number', '/reports'],
  ['customers', 'Customers', 'number', '/contacts/customers'],
  ['toReceive', 'To Receive', 'currency', '/payments/payment-received'],
  ['salesReturn', 'Sales Return', 'currency', '/pos/exchanges'],
  ['purchase', 'Purchase', 'currency', '/purchase/list'],
  ['purchaseBills', 'Purchase Bills', 'number', '/purchase/list'],
  ['purchaseQuantity', 'Purchase Quantity', 'number', '/purchase/list'],
  ['suppliers', 'Suppliers', 'number', '/contacts/suppliers'],
  ['toPay', 'To Pay', 'currency', '/purchase/list'],
  ['purchaseReturn', 'Purchase Return', 'currency', '/purchase/returns'],
  ['paid', 'Paid', 'currency', '/payments/take-money-out'],
  ['expense', 'Expense', 'currency', '/payments/expenses'],
  ['products', 'Products', 'number', '/inventory/products'],
  ['stockQuantity', 'Stock Quantity', 'number', '/inventory/products'],
  ['stockValue', 'Stock Value', 'currency', '/inventory/products'],
  ['cashInHand', 'Cash in Hand', 'currency', '/pos/sales-register'],
  ['grossProfit', 'Gross Profit', 'currency', '/reports'],
  ['avgProfitMargin', 'Average Profit Margin', 'percent', '/reports'],
  ['avgCartValue', 'Average Cart Value', 'currency', '/sales/invoices'],
  ['avgBills', 'Average Bills', 'number', '/sales/invoices'],
  ['bankAccounts', 'Bank Accounts', 'currency', '/masters/banks'],
  ['onlineOrders', 'Online Orders', 'number', '/sales/invoices'],
];

const periodOf = (period) => (['daily', 'weekly', 'monthly'].includes(String(period).toLowerCase()) ? String(period).toLowerCase() : 'daily');
/** Weeks start on Monday. */
const BUCKETS = { daily: 'invoice_date', weekly: `to_char(date_trunc('week', invoice_date::date), 'YYYY-MM-DD')`, monthly: 'left(invoice_date, 7)' };

const salesTrend = (filter, period) =>
  query(
    `WITH ${BILLS} SELECT ${BUCKETS[periodOf(period)]} AS date, ROUND(SUM(total_amount)::numeric, 2)::float AS sales, COUNT(*)::int AS bills
     FROM bills WHERE invoice_date ~ '^\\d{4}-\\d{2}-\\d{2}' GROUP BY 1 ORDER BY 1`,
    filter
  );

/** Bills paid in several ways are split over those ways. */
async function paymentModes(filter) {
  const rows = await query(
    `WITH ${BILLS} SELECT mode AS name, ROUND(SUM(amount)::numeric, 2)::float AS value, COUNT(*)::int AS count FROM (
       SELECT UPPER(p->>'payment_mode') AS mode, (p->>'amount')::float AS amount FROM bills, jsonb_array_elements(adjustments->'payments') p
         WHERE payment_mode = 'MULTIPLE' AND jsonb_typeof(adjustments->'payments') = 'array'
       UNION ALL
       SELECT UPPER(payment_mode), total_amount FROM bills WHERE NOT (payment_mode = 'MULTIPLE' AND jsonb_typeof(adjustments->'payments') IS NOT DISTINCT FROM 'array')
     ) x GROUP BY 1 ORDER BY 2 DESC`,
    filter
  );
  const totalAmount = money(rows.reduce((total, r) => total + r.value, 0));
  return { totalAmount, modes: rows.map((r) => ({ ...r, percentage: totalAmount > 0 ? money((r.value / totalAmount) * 100) : 0 })) };
}

/** A bill of the list, with where its payment stands. */
function toRecent(r) {
  const paid = String(r.payment_status || '').toUpperCase() === 'PAID' && Number(r.due_amount || 0) <= 0;
  const dueDate = r.adjustments?.dueDate || null;
  const today = new Date().toISOString().slice(0, 10);
  const overdue =
    String(r.payment_status || '').toUpperCase() === 'OVERDUE' ||
    (Number(r.due_amount || 0) > 0 && Boolean(dueDate) && String(dueDate).slice(0, 10) < today);
  return {
    ...r,
    customer_mobile: r.adjustments?.customerMobile || r.customer_mobile || '',
    due_date: dueDate,
    computed_status: paid ? 'PAID' : overdue ? 'OVERDUE' : (String(r.payment_status || 'PENDING').toUpperCase() === 'PARTIAL' ? 'PARTIAL' : 'PENDING'),
  };
}

/** With `listOnly` it returns just the bills, without the counts and the names for the filters. */
async function recentInvoices(filter, { page: pageNo, limit, skip }, extraFilters = {}, { listOnly = false } = {}) {
  const params = [filter.branchId, filter.from, filter.to];
  const conditions = [];

  const search = String(extraFilters.search || '').trim();
  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    const idx = params.length;
    conditions.push(`(
      LOWER(COALESCE(invoice_no, '')) LIKE $${idx}
      OR LOWER(COALESCE(customer_name, '')) LIKE $${idx}
      OR LOWER(COALESCE(adjustments->>'customerMobile', '')) LIKE $${idx}
      OR LOWER(COALESCE(salesman_name, '')) LIKE $${idx}
    )`);
  }

  const salesman = String(extraFilters.salesman || '').trim();
  if (salesman && salesman.toUpperCase() !== 'ALL') {
    params.push(salesman.toLowerCase());
    conditions.push(`LOWER(COALESCE(salesman_name, '')) = $${params.length}`);
  }

  const paymentMode = String(extraFilters.paymentMode || '').trim().toUpperCase();
  if (paymentMode && paymentMode !== 'ALL') {
    params.push(paymentMode);
    conditions.push(`UPPER(COALESCE(payment_mode, '')) = $${params.length}`);
  }

  // Exact Pending vs Overdue rule: only mark OVERDUE when explicitly flagged OR dueDate is past today.
  const isOverdueExpr = `(
    UPPER(COALESCE(payment_status, '')) = 'OVERDUE'
    OR (
      COALESCE(due_amount, 0) > 0
      AND NULLIF(adjustments->>'dueDate', '') IS NOT NULL
      AND (adjustments->>'dueDate') < to_char(CURRENT_DATE, 'YYYY-MM-DD')
    )
  )`;
  const isPaidExpr = `(UPPER(COALESCE(payment_status, '')) = 'PAID' AND COALESCE(due_amount, 0) <= 0)`;
  const isPendingExpr = `(NOT ${isPaidExpr} AND NOT ${isOverdueExpr})`;

  const statusFilter = String(extraFilters.status || '').trim().toUpperCase();
  if (statusFilter && statusFilter !== 'ALL') {
    if (statusFilter === 'PAID') conditions.push(isPaidExpr);
    else if (statusFilter === 'OVERDUE') conditions.push(isOverdueExpr);
    else if (statusFilter === 'PENDING') conditions.push(isPendingExpr);
    else {
      params.push(statusFilter);
      conditions.push(`UPPER(COALESCE(payment_status, '')) = $${params.length}`);
    }
  }

  const whereFiltered = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const dataParams = [...params, limit, skip];
  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const page = crmPool.query(`WITH ${BILLS} SELECT * FROM bills ${whereFiltered} ORDER BY id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`, dataParams).then((r) => r.rows);
  if (listOnly) return { items: (await page).map(toRecent) };
  const [rows, [summaryRow], salesmanRows] = await Promise.all([
    page,
    crmPool.query(
      `WITH ${BILLS} SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE ${isPaidExpr})::int AS paid,
         COUNT(*) FILTER (WHERE ${isPendingExpr})::int AS pending,
         COUNT(*) FILTER (WHERE ${isOverdueExpr})::int AS overdue
       FROM bills ${whereFiltered}`,
      params
    ).then((r) => r.rows),
    crmPool.query(
      `WITH ${BILLS} SELECT DISTINCT salesman_name AS name FROM bills WHERE NULLIF(TRIM(COALESCE(salesman_name, '')), '') IS NOT NULL ORDER BY 1`,
      [filter.branchId, filter.from, filter.to]
    ).then((r) => r.rows),
  ]);

  const total = Number(summaryRow?.total || 0);
  return {
    items: rows.map(toRecent),
    summary: {
      total,
      paid: Number(summaryRow?.paid || 0),
      pending: Number(summaryRow?.pending || 0),
      overdue: Number(summaryRow?.overdue || 0),
    },
    salesmen: salesmanRows.map((s) => s.name),
    pagination: { page: pageNo, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

async function overview(params) {
  const filter = readFilter(params);
  const [values, trend, payments, recent] = await Promise.all([totals(filter), salesTrend(filter, params.period), paymentModes(filter), recentInvoices(filter, { page: 1, limit: 10, skip: 0 }, {}, { listOnly: true })]);
  return {
    kpis: KPIS.map(([key, label, format, route]) => ({ key, label, value: money(values[key]), format, route })),
    salesTrend: trend,
    paymentBreakdown: payments.modes,
    paymentTotal: payments.totalAmount,
    recentInvoices: recent.items,
  };
}

async function analytics(params) {
  const filter = readFilter(params);
  const [purchaseVsSales, topSalesmen, [inventory]] = await Promise.all([
    query(
      `WITH ${BILLS}, ${PURCHASES} SELECT month, ROUND(SUM(sales)::numeric, 2)::float AS sales, ROUND(SUM(purchase)::numeric, 2)::float AS purchase FROM (
         SELECT left(invoice_date, 7) AS month, total_amount AS sales, 0 AS purchase FROM bills UNION ALL SELECT left(purchase_date, 7), 0, total_amount FROM purchases
       ) x GROUP BY 1 ORDER BY 1`,
      filter
    ),
    query(
      `WITH ${BILLS} SELECT COALESCE(salesman_name, 'Walk-in / Direct') AS name, MAX(salesman_code) AS code, COUNT(*)::int AS invoices, ROUND(SUM(total_amount)::numeric, 2)::float AS sales
       FROM bills GROUP BY 1 ORDER BY sales DESC LIMIT 5`,
      filter
    ),
    crmPool.query(
      `WITH stock AS (
         SELECT v.id, v.purchase_price, COALESCE(SUM(l.on_hand), 0)::int AS qty, COALESCE(MAX(l.low_stock_threshold), 5) AS low
         FROM "CrmVariant" v LEFT JOIN "CrmInventoryLevel" l ON l.variant_id = v.id AND ($1::int IS NULL OR l.branch_id = $1) WHERE v.active = 1 GROUP BY v.id
       )
       SELECT (SELECT COUNT(*)::int FROM "CrmProduct" WHERE active = 1) AS "totalProducts", COUNT(*)::int AS "totalVariants", COALESCE(SUM(qty), 0)::int AS "stockQuantity",
              COALESCE(ROUND(SUM(qty * purchase_price)::numeric, 2), 0)::float AS "stockValue", COUNT(*) FILTER (WHERE qty > 0 AND qty <= low)::int AS "lowStockCount", COUNT(*) FILTER (WHERE qty <= 0)::int AS "outOfStockCount" FROM stock`,
      [filter.branchId]
    ).then((r) => r.rows),
  ]);
  return { purchaseVsSales, topSalesmen, inventory };
}

module.exports = { readFilter, periodOf, overview, analytics, salesTrend, paymentModes, recentInvoices, inBranch, orNoBranch, inPeriod, items, variantIdOf, BILLS };
