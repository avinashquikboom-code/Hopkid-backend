/** The reports of the CRM reports page. Each one is a query whose column names become the table headings. */
const { crmPool } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { BILLS, inPeriod, orNoBranch, items } = require('../dashboard/dashboard.service');

const MAX_ROWS = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const INDIA_DAY = (column) => `to_char(${column} + INTERVAL '330 minutes', 'YYYY-MM-DD')`;
const rupees = (sql) => `ROUND((${sql})::numeric, 2)::float`;

/** One row per item of a bill, with its brand. */
const LINES = `lines AS (
  SELECT b.invoice_date, b.invoice_no, b.customer_name, b.branch_name, b.payment_mode, COALESCE(p.brand_name, 'No brand') AS brand,
         COALESCE(v.item_code, e->>'item_code') AS item_code, COALESCE(v.product_name, e->>'product_name', 'Item') AS product,
         q.qty, q.price, COALESCE((e->>'net_amount')::float, (e->>'total')::float, q.qty * q.price) AS net, COALESCE((e->>'tax_rate')::float, 0) AS tax_rate
  FROM bills b CROSS JOIN LATERAL ${items('b.items')} e
  CROSS JOIN LATERAL (SELECT COALESCE((e->>'qty')::float, 1) AS qty, COALESCE((e->>'unit_cost')::float, (e->>'selling_price')::float, (e->>'mrp')::float, 0) AS price) q
  LEFT JOIN "CrmVariant" v ON v.id::text = e->>'variant_id' LEFT JOIN "CrmProduct" p ON p.id = v.product_id
)`;

/** Items of returned online orders, as negative quantities. */
const RETURNED = `returned AS (
  SELECT ${INDIA_DAY('r."createdAt"')} AS day, o.order_no, o.customer_name, COALESCE(p.brand_name, 'No brand') AS brand, COALESCE(v.item_code, e->>'sku') AS item_code,
         COALESCE(v.product_name, e->>'product_name', 'Item') AS product, COALESCE((e->>'qty')::float, (e->>'quantity')::float, 1) AS qty,
         COALESCE((e->>'unit_price')::float, (e->>'unitPrice')::float, 0) AS price
  FROM "OnlineOrderReturn" r JOIN "OnlineOrder" o ON o.id = r.order_id CROSS JOIN LATERAL ${items('r.items')} e
  LEFT JOIN "CrmVariant" v ON v.id::text = COALESCE(e->>'variant_id', e->>'variantId') LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  WHERE r.status NOT IN ('REJECTED', 'CANCELLED') AND ($1::int IS NULL OR o.assigned_branch_id = $1) AND ${inPeriod(INDIA_DAY('r."createdAt"'))}
)`;

const itemRegister = `SELECT invoice_date AS date, invoice_no, customer_name AS customer, brand, item_code, product, qty, ${rupees('price')} AS rate, ${rupees('net')} AS amount FROM lines`;
const itemRegisterWithReturns = `SELECT * FROM (
  SELECT invoice_date AS date, 'SALE' AS type, invoice_no AS document, customer_name AS customer, brand, item_code, product, qty, ${rupees('net')} AS amount FROM lines
  UNION ALL SELECT day, 'RETURN', order_no, customer_name, brand, item_code, product, -qty, ${rupees('-qty * price')} FROM returned) x`;

const STOCK = `SELECT v.item_code, v.product_name AS product, COALESCE(p.brand_name, '') AS brand, COALESCE(p.category_name, '') AS category, v.size_name AS size, v.color_name AS color,
  COALESCE(SUM(l.on_hand), 0)::int AS on_hand, COALESCE(SUM(l.reserved), 0)::int AS reserved, COALESCE(SUM(l.on_hand - l.reserved), 0)::int AS available, COALESCE(MAX(l.low_stock_threshold), 5)::int AS low_stock_level,
  ${rupees('v.purchase_price')} AS cost, ${rupees('v.selling_price')} AS price, ${rupees('COALESCE(SUM(l.on_hand), 0) * v.purchase_price')} AS stock_value
  FROM "CrmVariant" v JOIN "CrmProduct" p ON p.id = v.product_id LEFT JOIN "CrmInventoryLevel" l ON l.variant_id = v.id AND ($1::int IS NULL OR l.branch_id = $1)
  WHERE v.active = 1 AND p.active = 1 GROUP BY v.id, p.id`;

const REPORTS = {
  'daily-sales-summary': `WITH ${BILLS} SELECT invoice_date AS date, COUNT(*)::int AS bills, ${rupees('SUM(total_amount)')} AS sales, ${rupees('SUM(paid_amount)')} AS paid, ${rupees('SUM(due_amount)')} AS due
    FROM bills GROUP BY 1 ORDER BY 1 DESC`,
  'sales-item-register': `WITH ${BILLS}, ${LINES} ${itemRegister} ORDER BY date DESC, invoice_no DESC`,
  'sales-item-register-brand': `WITH ${BILLS}, ${LINES} ${itemRegister} ORDER BY brand, date DESC, invoice_no DESC`,
  'sales-return-item-register': `WITH ${BILLS}, ${LINES}, ${RETURNED} ${itemRegisterWithReturns} ORDER BY date DESC, document DESC`,
  'sales-return-item-register-brand': `WITH ${BILLS}, ${LINES}, ${RETURNED} ${itemRegisterWithReturns} ORDER BY brand, date DESC, document DESC`,
  'sales-summary-brand': `WITH ${BILLS}, ${LINES} SELECT brand, COUNT(DISTINCT invoice_no)::int AS bills, SUM(qty) AS qty, ${rupees('SUM(net)')} AS sales FROM lines GROUP BY 1 ORDER BY sales DESC`,
  'purchase-summary': `SELECT p.purchase_date AS date, p.bill_no, p.supplier_name AS supplier, ${rupees('p.total_amount')} AS total, ${rupees('p.paid_amount')} AS paid, ${rupees('p.due_amount')} AS due, p.payment_status AS status
    FROM "CrmPurchase" p WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,
  'purchase-item-register': `SELECT p.purchase_date AS date, p.bill_no, p.supplier_name AS supplier, e->>'item_code' AS item_code, e->>'product_name' AS product, (e->>'qty')::float AS qty,
      ${rupees("COALESCE((e->>'unit_cost')::float, 0)")} AS unit_cost, ${rupees("COALESCE((e->>'net_amount')::float, (e->>'qty')::float * (e->>'unit_cost')::float, 0)")} AS amount
    FROM "CrmPurchase" p CROSS JOIN LATERAL ${items('p.items')} e WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,
  'stock-summary': `${STOCK} ORDER BY product, item_code`,
  'low-stock-alert': `SELECT item_code, product, brand, size, color, available, low_stock_level FROM (${STOCK}) s WHERE available <= low_stock_level ORDER BY available, product`,
  'stock-movements': `SELECT to_char(m."createdAt" + INTERVAL '330 minutes', 'YYYY-MM-DD HH24:MI') AS date, m.type, m.item_code, m.product_name AS product, m.branch_name AS branch, m.qty_change AS qty, m.balance_after AS balance, m.reference, m.reason
    FROM "CrmStockMovement" m WHERE ${orNoBranch('m')} AND ${inPeriod(INDIA_DAY('m."createdAt"'))} ORDER BY m.id DESC`,
  'expense-summary': `SELECT x.expense_type AS expense, COUNT(*)::int AS entries, ${rupees('SUM(x.amount)')} AS amount FROM "CrmExpense" x WHERE ${orNoBranch('x')} AND ${inPeriod('x.expense_date')} GROUP BY 1 ORDER BY amount DESC`,
  'customer-loyalty-summary': `SELECT c.name AS customer, CASE WHEN c.mobile LIKE 'em\\_%' THEN '' ELSE c.mobile END AS mobile, c.membership_tier AS tier, c.loyalty_points AS points, ${rupees('c.credit_balance')} AS store_credit,
      ${rupees('c.total_purchase')} AS total_purchase, COALESCE(c.last_visited, '') AS last_visited
    FROM "CrmCustomer" c WHERE c.active = 1 ORDER BY c.total_purchase DESC`,
  'payment-mode-summary': `WITH ${BILLS} SELECT mode AS payment_mode, COUNT(*)::int AS payments, ${rupees('SUM(amount)')} AS amount FROM (
      SELECT UPPER(p->>'payment_mode') AS mode, (p->>'amount')::float AS amount FROM bills CROSS JOIN LATERAL ${items("bills.adjustments->'payments'")} p
      UNION ALL SELECT UPPER(payment_mode), total_amount FROM bills WHERE jsonb_typeof(adjustments->'payments') IS DISTINCT FROM 'array'
      UNION ALL SELECT 'DUE', due_amount FROM bills WHERE due_amount > 0 AND jsonb_typeof(adjustments->'payments') = 'array'
    ) x GROUP BY 1 ORDER BY amount DESC`,
  // Prices include GST. Sales within the state are split evenly into CGST and SGST.
  'vasy-gst-summary': `WITH ${BILLS}, ${LINES}, taxed AS (SELECT tax_rate, net, net / (1 + tax_rate / 100) AS taxable FROM lines)
    SELECT tax_rate AS gst_percent, ${rupees('SUM(taxable)')} AS taxable_value, ${rupees('SUM(net - taxable) / 2')} AS cgst, ${rupees('SUM(net - taxable) / 2')} AS sgst, ${rupees('SUM(net - taxable)')} AS total_gst, ${rupees('SUM(net)')} AS total
    FROM taxed GROUP BY 1 ORDER BY 1`,
  'vasy-daybook': `WITH ${BILLS} SELECT date, type, document, party, ${rupees('money_in')} AS money_in, ${rupees('money_out')} AS money_out FROM (
      SELECT invoice_date AS date, 'SALE' AS type, invoice_no AS document, customer_name AS party,
             CASE WHEN jsonb_typeof(adjustments->'payments') = 'array' THEN (SELECT COALESCE(SUM((p->>'amount')::float), 0) FROM jsonb_array_elements(adjustments->'payments') p) ELSE paid_amount END AS money_in, 0 AS money_out FROM bills
      UNION ALL SELECT p.purchase_date, 'PURCHASE', p.bill_no, p.supplier_name, 0, p.paid_amount FROM "CrmPurchase" p WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')}
      UNION ALL SELECT x.expense_date, 'EXPENSE', x.expense_no, COALESCE(x.vendor_name, x.expense_type), 0, x.amount FROM "CrmExpense" x WHERE ${orNoBranch('x')} AND ${inPeriod('x.expense_date')}
      UNION ALL SELECT y.payment_date, y.txn_type, y.payment_no, y.party_name, CASE WHEN y.txn_type IN ('TAKE_MONEY_OUT', 'ADVANCE_PAYMENT') THEN 0 ELSE y.amount END,
             CASE WHEN y.txn_type IN ('TAKE_MONEY_OUT', 'ADVANCE_PAYMENT') THEN y.amount ELSE 0 END FROM "CrmPayment" y WHERE ${orNoBranch('y')} AND ${inPeriod('y.payment_date')}
    ) d ORDER BY date DESC, document`,
};

const dayOf = (value, fallback) => {
  if (!value) return fallback;
  if (!DAY.test(value)) throw badRequest('Dates must look like 2026-12-31.');
  return value;
};

async function runReport({ report, fromDate, toDate, branchId }) {
  const sql = Object.hasOwn(REPORTS, report || '') ? REPORTS[report] : null;
  if (!sql) throw badRequest(`Unknown report. Choose one of: ${Object.keys(REPORTS).join(', ')}.`);
  const params = [Number(branchId) > 0 ? Number(branchId) : null, dayOf(fromDate, '2000-01-01'), dayOf(toDate, todayIso())];
  // Reports that ignore the branch or the dates still name them, or Postgres can't tell their types.
  const { rows } = await crmPool.query(`SELECT report.* FROM (${sql}) report WHERE ($1::int, $2::text, $3::text) IS NOT NULL OR TRUE LIMIT ${MAX_ROWS}`, params);
  return rows;
}

module.exports = { REPORTS, runReport };
