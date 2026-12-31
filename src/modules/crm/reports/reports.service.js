/** Unified SQL report engine for Hopkid CRM Reports (Sales, Purchase, Inventory, Other & Vasy). */
const { crmPool } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { BILLS, inPeriod, inBranch, orNoBranch, items, variantIdOf } = require('../dashboard/dashboard.service');
const { num, int, sellerOf, RETURN_SELLER, RATE_JOINS, SQL_RATE_TYPE, SQL_RATE, baseOf, commissionOf } = require('../../hr/commission/commission.sql');
const { getSettings } = require('../../hr/shared/settings');

const MAX_ROWS = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const INDIA_DAY = (column) => `to_char(${column} + INTERVAL '330 minutes', 'YYYY-MM-DD')`;
const rupees = (sql) => `ROUND((${sql})::numeric, 2)::float`;

const NOBODY = 'Not assigned';
/** The person behind a line: the employee, and for old bills the name that was written on it. */
const NAME = `COALESCE(NULLIF(TRIM(CONCAT(s."firstName", ' ', s."lastName")), ''), NULLIF(n.salesman_name, ''), '${NOBODY}')`;
/** Only employees earn. It is the same sum as on the commission page. */
const EARNED = `CASE WHEN s.id IS NULL THEN 0 ELSE ${commissionOf(SQL_RATE_TYPE, SQL_RATE, 'n.earn_qty', baseOf('n.earn_amount'))} END::float`;

const LINES = `lines AS (
  SELECT n.invoice_date, n.invoice_no, n.customer_name, n.customer_mobile, n.branch_name, n.payment_mode, n.payment_status,
         s.id AS employee_id, COALESCE(s."employeeCode", '') AS employee_code, ${NAME} AS salesman,
         COALESCE(p.brand_name, 'No brand') AS brand, COALESCE(p.category_name, '') AS category, COALESCE(p.sub_category_name, '') AS sub_category,
         COALESCE(v.item_code, n.e->>'item_code') AS item_code,
         COALESCE(v.product_name, n.e->>'product_name', 'Item') AS product,
         n.qty, n.mrp, n.discount, n.tax, n.price, n.net, n.tax_rate,
         n.net / (1 + n.tax_rate / 100) AS taxable,
         n.net - n.qty * COALESCE((n.e->>'landing_cost')::float, (n.e->>'purchase_price')::float, v.purchase_price, p.purchase_price, 0) AS profit,
         ${EARNED} AS commission
  FROM (
    SELECT b.invoice_date, b.invoice_date AS sold_day, b.invoice_no, b.customer_name, b.customer_mobile, b.branch_id, b.branch_name, b.payment_mode, b.payment_status, e,
           ${sellerOf('e', 'b')} AS employee_id, COALESCE(NULLIF(e->>'salesman_name', ''), b.salesman_name) AS salesman_name, ${variantIdOf("e->>'variant_id'")} AS variant_id,
           COALESCE(${num("e->>'qty'")}, 1) AS earn_qty, COALESCE(${num("e->>'net_amount'")}, ${num("e->>'total'")}, 0) AS earn_amount,
           q.*, COALESCE((e->>'net_amount')::float, (e->>'total')::float, q.qty * q.price) AS net, COALESCE((e->>'tax_rate')::float, 0) AS tax_rate
    FROM bills b CROSS JOIN LATERAL ${items('b.items')} e
    CROSS JOIN LATERAL (
      SELECT COALESCE((e->>'qty')::float, 1) AS qty,
             COALESCE((e->>'mrp')::float, (e->>'selling_price')::float, (e->>'unit_cost')::float, 0) AS mrp,
             COALESCE((e->>'discount_amount')::float, (e->>'discount')::float, 0) AS discount,
             COALESCE((e->>'tax_amount')::float, 0) AS tax,
             COALESCE((e->>'unit_cost')::float, (e->>'selling_price')::float, (e->>'mrp')::float, 0) AS price
    ) q
  ) n ${RATE_JOINS}
)`;

/** Goods that came back at the till or left it in an exchange. sign is - for what came back. */
const tillGoods = ({ type, list, day, seller, qty, status, where, sign = '' }) => `
    SELECT '${type}' AS type, ${day} AS day, ${sign ? 'i.invoice_date' : day} AS sold_day, m.code AS document, i.customer_name, i.branch_id, i.branch_name, ${status} AS mode, e,
           ${seller} AS employee_id, i.salesman_name, ${variantIdOf("e->>'variant_id'")} AS variant_id,
           ${sign}COALESCE(${qty}, 1) AS earn_qty, ${sign}COALESCE(${num("e->>'net_amount'")}, 0) AS earn_amount, ${num("e->>'tax_rate'")} AS tax_rate
    FROM "CrmMasterRecord" m JOIN "CrmInvoice" i ON i.id = ${int("m.data->>'invoice_id'")} CROSS JOIN LATERAL ${items(`m.data->'${list}'`)} e
    WHERE ${where} AND i.status NOT IN ('HOLD', 'CANCELLED') AND ${inBranch('i')} AND ${inPeriod(day)}`;
const EXCHANGED = { day: "m.data->>'exchange_date'", status: `'EXCHANGE'`, where: `m.collection = 'exchanges'` };
/** The same returns and exchanges that the commission page counts. */
const TILL = `till AS (
  SELECT n.type, n.day, n.document, n.customer_name, n.branch_name, n.mode, s.id AS employee_id, COALESCE(s."employeeCode", '') AS employee_code, ${NAME} AS salesman,
         COALESCE(p.brand_name, 'No brand') AS brand, COALESCE(v.item_code, n.e->>'item_code') AS item_code, COALESCE(v.product_name, n.e->>'product_name', 'Item') AS product,
         n.earn_qty::float AS qty, n.earn_amount::float AS amount, ${EARNED} AS commission
  FROM (${[
    tillGoods({ ...EXCHANGED, type: 'RETURN', list: 'returned_items', seller: RETURN_SELLER, qty: `${num("e->>'return_qty'")}, ${num("e->>'qty'")}`, sign: '-' }),
    tillGoods({ ...EXCHANGED, type: 'EXCHANGE', list: 'exchange_items', seller: 'i.salesman_id', qty: num("e->>'qty'") }),
    tillGoods({ type: 'RETURN', list: 'returned_items', day: "m.data->>'return_date'", seller: RETURN_SELLER, qty: `${num("e->>'accepted_qty'")}, ${num("e->>'return_qty'")}`, status: "m.data->>'status'", where: `m.collection = 'sale_returns' AND m.data->>'status' IN ('COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED')`, sign: '-' }),
  ].join('\n    UNION ALL')}
  ) n ${RATE_JOINS}
)`;

const RETURNED = `returned AS (
  SELECT ${INDIA_DAY('r."createdAt"')} AS day, o.order_no, o.customer_name,
         COALESCE(o.assigned_branch_name, '') AS branch_name,
         COALESCE(p.brand_name, 'No brand') AS brand,
         COALESCE(v.item_code, e->>'sku') AS item_code,
         COALESCE(v.product_name, e->>'product_name', 'Item') AS product,
         COALESCE((e->>'qty')::float, (e->>'quantity')::float, 1) AS qty,
         COALESCE((e->>'unit_price')::float, (e->>'unitPrice')::float, 0) AS price,
         r.status AS return_status
  FROM "OnlineOrderReturn" r
  JOIN "OnlineOrder" o ON o.id = r.order_id
  CROSS JOIN LATERAL ${items('r.items')} e
  LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("COALESCE(e->>'variant_id', e->>'variantId')")}
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  WHERE r.status NOT IN ('REJECTED', 'CANCELLED')
    AND ($1::int IS NULL OR o.assigned_branch_id = $1)
    AND ${inPeriod(INDIA_DAY('r."createdAt"'))}
)`;

/** Everything that was sold, given in exchange or came back. What came back is negative. Returns of the website earn nothing back, as on the commission page. */
const GOODS = `goods AS (
  SELECT invoice_date AS day, 'SALE' AS type, invoice_no AS document, customer_name, branch_name, employee_id, employee_code, salesman, brand, item_code, product, qty, net AS amount, commission, payment_mode AS mode FROM lines
  UNION ALL SELECT day, type, document, customer_name, branch_name, employee_id, employee_code, salesman, brand, item_code, product, qty, amount, commission, mode FROM till
  UNION ALL SELECT day, 'RETURN', order_no, customer_name, branch_name, NULL, '', '${NOBODY}', brand, item_code, product, -qty, -qty * price, 0, return_status FROM returned
)`;
const sumOfType = (type, column, sign = '') => `COALESCE(SUM(${sign}${column}) FILTER (WHERE type ${type}), 0)`;

const STOCK = `SELECT v.item_code, v.product_name AS product, COALESCE(p.pattern_code, '') AS design_no,
  COALESCE(p.brand_name, '') AS brand, COALESCE(p.category_name, '') AS category, COALESCE(p.sub_category_name, '') AS subcategory,
  v.size_name AS size, v.color_name AS color,
  COALESCE(SUM(l.on_hand), 0)::int AS current_stock,
  COALESCE(SUM(l.reserved), 0)::int AS reserved_stock,
  COALESCE(SUM(l.on_hand - l.reserved), 0)::int AS available_stock,
  COALESCE(MAX(l.low_stock_threshold), 5)::int AS min_stock,
  ${rupees('v.mrp')} AS mrp,
  ${rupees('v.purchase_price')} AS cost,
  ${rupees('v.selling_price')} AS selling_price,
  ${rupees('COALESCE(SUM(l.on_hand), 0) * v.purchase_price')} AS stock_value
  FROM "CrmVariant" v
  JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmInventoryLevel" l ON l.variant_id = v.id AND ($1::int IS NULL OR l.branch_id = $1)
  WHERE v.active = 1 AND p.active = 1
  GROUP BY v.id, p.id`;

const REPORTS = {
  // ---- SALES (6) ----
  'daily-sales-summary': `WITH ${BILLS}, ${LINES}, earned AS (SELECT invoice_date AS day, SUM(commission) AS commission FROM lines GROUP BY 1)
    SELECT invoice_date AS date,
           COUNT(*)::int AS total_bills,
           ${rupees('SUM(total_amount)')} AS total_sales,
           ${rupees("SUM(CASE WHEN UPPER(payment_mode) = 'CASH' THEN paid_amount ELSE 0 END)")} AS cash_sales,
           ${rupees("SUM(CASE WHEN UPPER(payment_mode) = 'CARD' THEN paid_amount ELSE 0 END)")} AS card_sales,
           ${rupees("SUM(CASE WHEN UPPER(payment_mode) = 'UPI' THEN paid_amount ELSE 0 END)")} AS upi_sales,
           ${rupees("SUM(CASE WHEN UPPER(payment_mode) IN ('ONLINE','ECOM','RAZORPAY','WALLET') THEN paid_amount ELSE 0 END)")} AS online_sales,
           ${rupees('SUM(due_amount)')} AS credit_sales,
           ${rupees("SUM(COALESCE(NULLIF(adjustments->>'discount_amount', '')::float, 0))")} AS discounts,
           ${rupees("SUM(COALESCE(NULLIF(adjustments->>'tax_amount', '')::float, 0))")} AS tax_collected,
           ${rupees('SUM(total_amount)')} AS net_sales,
           ${rupees('COALESCE(MAX(earned.commission), 0)')} AS commission
    FROM bills LEFT JOIN earned ON earned.day = invoice_date GROUP BY 1 ORDER BY 1 DESC`,

  'sales-item-register': `WITH ${BILLS}, ${LINES}
    SELECT invoice_no, invoice_date AS date, salesman, customer_name AS customer, customer_mobile AS mobile,
           item_code, product, brand, category, sub_category, qty, ${rupees('mrp')} AS mrp, ${rupees('discount')} AS discount,
           ${rupees('taxable')} AS taxable_value, ${rupees('tax')} AS tax, ${rupees('net')} AS net_amount, ${rupees('commission')} AS commission,
           ${rupees('profit')} AS profit, ${rupees('profit - commission')} AS net_profit, branch_name AS branch, payment_status
    FROM lines ORDER BY date DESC, invoice_no DESC, item_code, product, net_amount`,

  'sales-item-register-brand': `WITH ${BILLS}, ${LINES}
    SELECT brand, COUNT(DISTINCT invoice_no)::int AS bills, COUNT(*)::int AS items_sold,
           SUM(qty) AS total_qty, ${rupees('SUM(qty * mrp)')} AS gross_sales,
           ${rupees('SUM(discount)')} AS discount, ${rupees('SUM(tax)')} AS tax, ${rupees('SUM(net)')} AS net_sales, ${rupees('SUM(commission)')} AS commission
    FROM lines GROUP BY 1 ORDER BY net_sales DESC`,

  'sales-return-item-register': `WITH ${BILLS}, ${LINES}, ${TILL}, ${RETURNED}, ${GOODS}
    SELECT day AS date, type, document, salesman, customer_name AS customer, branch_name AS branch, brand, item_code, product, qty,
           ${rupees('amount')} AS amount, ${rupees('commission')} AS commission, mode
    FROM goods ORDER BY date DESC, document DESC, item_code, product, amount`,

  'sales-return-item-register-brand': `WITH ${BILLS}, ${LINES}, ${TILL}, ${RETURNED}, ${GOODS}
    SELECT brand, ${sumOfType("<> 'RETURN'", 'qty')} AS qty_sold, ${sumOfType("= 'RETURN'", 'qty', '-')} AS qty_returned,
           ${rupees(sumOfType("<> 'RETURN'", 'amount'))} AS gross_sales, ${rupees(sumOfType("= 'RETURN'", 'amount', '-'))} AS return_amount,
           ${rupees('SUM(amount)')} AS net_sales, ${rupees('SUM(commission)')} AS commission
    FROM goods GROUP BY 1 ORDER BY net_sales DESC`,

  'sales-summary-brand': `WITH ${BILLS}, ${LINES}, ${TILL}, ${RETURNED}, ${GOODS}, listed AS (SELECT brand, SUM(qty * mrp) AS gross, SUM(discount) AS discount FROM lines GROUP BY 1)
    SELECT g.brand, COUNT(DISTINCT document) FILTER (WHERE type = 'SALE')::int AS bills, ${sumOfType("<> 'RETURN'", 'qty')} AS total_qty,
           ${rupees('COALESCE(MAX(l.gross), 0)')} AS gross_amount, ${rupees('COALESCE(MAX(l.discount), 0)')} AS discount,
           ${rupees(sumOfType("= 'EXCHANGE'", 'amount'))} AS exchange_amount, ${rupees(sumOfType("= 'RETURN'", 'amount', '-'))} AS return_amount,
           ${rupees('SUM(amount)')} AS net_revenue, ${rupees('SUM(commission)')} AS commission
    FROM goods g LEFT JOIN listed l ON l.brand = g.brand GROUP BY g.brand ORDER BY net_revenue DESC`,

  // One row for each person, with the same sums as the commission page.
  'employee-sales-summary': `WITH ${BILLS}, ${LINES}, ${TILL}, ${RETURNED}, ${GOODS}
    SELECT salesman, employee_code, COUNT(DISTINCT document) FILTER (WHERE type = 'SALE')::int AS total_bills,
           ${sumOfType("<> 'RETURN'", 'qty')} AS qty_sold, ${sumOfType("= 'RETURN'", 'qty', '-')} AS qty_returned,
           ${rupees(sumOfType("<> 'RETURN'", 'amount'))} AS gross_sales, ${rupees(sumOfType("= 'RETURN'", 'amount', '-'))} AS return_amount,
           ${rupees('SUM(amount)')} AS net_sales, ${rupees('SUM(commission)')} AS commission
    FROM goods GROUP BY employee_id, employee_code, salesman ORDER BY net_sales DESC, salesman`,

  // ---- PURCHASE (5) ----
  'purchase-summary': `SELECT p.purchase_date AS date, p.bill_no, p.supplier_name AS supplier,
           COALESCE(pb.name, 'Main Branch') AS branch, ${rupees('p.total_amount')} AS total_purchase,
           ${rupees('p.paid_amount')} AS paid_amount, ${rupees('p.due_amount')} AS credit_amount,
           p.payment_status AS status
    FROM "CrmPurchase" p LEFT JOIN "CrmBranch" pb ON pb.id = p.branch_id
    WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,

  'purchase-register': `SELECT p.bill_no AS invoice_no, p.supplier_name AS supplier, p.purchase_date AS date,
           e->>'product_name' AS product, e->>'item_code' AS item_code,
           COALESCE(NULLIF(e->>'qty', '')::float, 0) AS qty,
           ${rupees("COALESCE(NULLIF(e->>'unit_cost', '')::float, 0)")} AS purchase_price,
           ${rupees("COALESCE(NULLIF(e->>'discount_amount', '')::float, 0)")} AS discount,
           ${rupees("COALESCE(NULLIF(e->>'tax_amount', '')::float, 0)")} AS tax,
           ${rupees("COALESCE(NULLIF(e->>'net_amount', '')::float, COALESCE(NULLIF(e->>'qty', '')::float, 0) * COALESCE(NULLIF(e->>'unit_cost', '')::float, 0), 0)")} AS total_amount,
           COALESCE(pb.name, 'Main Branch') AS branch, p.payment_status AS payment_status
    FROM "CrmPurchase" p LEFT JOIN "CrmBranch" pb ON pb.id = p.branch_id CROSS JOIN LATERAL ${items('p.items')} e
    WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,

  'purchase-detailed-summary': `SELECT p.bill_no AS invoice_no, p.purchase_date AS date, p.supplier_name AS supplier,
           COALESCE(pb.name, 'Main Branch') AS branch, e->>'item_code' AS item_code, e->>'product_name' AS product,
           COALESCE(NULLIF(e->>'qty', '')::float, 0) AS qty,
           ${rupees("COALESCE(NULLIF(e->>'unit_cost', '')::float, 0)")} AS unit_cost,
           ${rupees("COALESCE(NULLIF(e->>'net_amount', '')::float, COALESCE(NULLIF(e->>'qty', '')::float, 0) * COALESCE(NULLIF(e->>'unit_cost', '')::float, 0), 0)")} AS line_total,
           ${rupees('p.total_amount')} AS invoice_total, p.payment_status AS status
    FROM "CrmPurchase" p LEFT JOIN "CrmBranch" pb ON pb.id = p.branch_id CROSS JOIN LATERAL ${items('p.items')} e
    WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,

  'purchase-return-summary': `SELECT r.code AS return_no, COALESCE(r.data->>'return_date', ${INDIA_DAY('r."createdAt"')}) AS return_date,
           COALESCE(r.data->>'supplier_name', r.name) AS supplier,
           COALESCE((r.data->>'total_qty')::float, 0) AS return_qty,
           ${rupees("COALESCE((r.data->>'total_amount')::float, 0)")} AS return_amount,
           COALESCE(r.data->>'reason', '') AS reason, COALESCE(r.data->>'status', 'COMPLETED') AS status
    FROM "CrmMasterRecord" r
    WHERE r.collection = 'purchase-returns'
      AND ${inPeriod(`COALESCE(r.data->>'return_date', ${INDIA_DAY('r."createdAt"')})`)}
    ORDER BY r.id DESC`,

  'purchase-return-detailed-summary': `SELECT r.code AS return_no, COALESCE(r.data->>'return_date', ${INDIA_DAY('r."createdAt"')}) AS return_date,
           COALESCE(r.data->>'supplier_name', r.name) AS supplier,
           COALESCE(e->>'item_code', '') AS item_code, COALESCE(e->>'product_name', 'Item') AS product,
           COALESCE((e->>'qty')::float, 0) AS return_qty,
           ${rupees("COALESCE((e->>'unit_cost')::float, 0)")} AS unit_cost,
           ${rupees("COALESCE((e->>'amount')::float, (e->>'qty')::float * (e->>'unit_cost')::float, 0)")} AS return_amount,
           COALESCE(r.data->>'reason', '') AS reason
    FROM "CrmMasterRecord" r
    CROSS JOIN LATERAL ${items("r.data->'items'")} e
    WHERE r.collection = 'purchase-returns'
      AND ${inPeriod(`COALESCE(r.data->>'return_date', ${INDIA_DAY('r."createdAt"')})`)}
    ORDER BY r.id DESC`,

  // ---- INVENTORY (8) ----
  'stock-report': `${STOCK} ORDER BY product, item_code`,
  'stock-summary': `${STOCK} ORDER BY product, item_code`,

  'stock-report-branch-wise': `SELECT COALESCE(b.name, 'Main Branch') AS branch, v.item_code, v.product_name AS product,
           COALESCE(p.brand_name, '') AS brand, COALESCE(p.category_name, '') AS category,
           v.size_name AS size, v.color_name AS color,
           l.on_hand::int AS current_stock, l.reserved::int AS reserved_stock, (l.on_hand - l.reserved)::int AS available_stock,
           ${rupees('v.mrp')} AS mrp, ${rupees('v.selling_price')} AS selling_price
    FROM "CrmInventoryLevel" l
    JOIN "CrmVariant" v ON v.id = l.variant_id
    JOIN "CrmProduct" p ON p.id = v.product_id
    LEFT JOIN "CrmBranch" b ON b.id = l.branch_id
    WHERE ($1::int IS NULL OR l.branch_id = $1)
    ORDER BY branch, product, item_code`,

  'stock-summary-detailed': `SELECT to_char(m."createdAt" + INTERVAL '330 minutes', 'YYYY-MM-DD HH24:MI') AS date,
           m.type, m.item_code, m.product_name AS product, m.branch_name AS branch,
           m.qty_change AS qty, m.balance_after AS balance, m.reference, m.reason
    FROM "CrmStockMovement" m
    WHERE ${orNoBranch('m')} AND ${inPeriod(INDIA_DAY('m."createdAt"'))}
    ORDER BY m.id DESC`,

  'stock-movements': `SELECT to_char(m."createdAt" + INTERVAL '330 minutes', 'YYYY-MM-DD HH24:MI') AS date,
           m.type, m.item_code, m.product_name AS product, m.branch_name AS branch,
           m.qty_change AS qty, m.balance_after AS balance, m.reference, m.reason
    FROM "CrmStockMovement" m
    WHERE ${orNoBranch('m')} AND ${inPeriod(INDIA_DAY('m."createdAt"'))}
    ORDER BY m.id DESC`,

  'stock-transfer-summary': `SELECT t.transfer_no AS transfer_id, t.from_branch_name AS source_branch,
           t.to_branch_name AS destination_branch, t.transfer_date AS date,
           COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END), 0)::int AS total_items,
           COALESCE(t.total_qty, 0)::int AS total_qty, t.status
    FROM "CrmStockTransfer" t
    WHERE ($1::int IS NULL OR t.from_branch_id = $1 OR t.to_branch_id = $1)
      AND ${inPeriod('t.transfer_date')}
    ORDER BY t.id DESC`,

  'stock-transfer-detailed': `SELECT t.transfer_no AS transfer_id, t.transfer_date AS date,
           t.from_branch_name AS source_branch, t.to_branch_name AS destination_branch,
           e->>'item_code' AS item_code, e->>'product_name' AS product,
           COALESCE(e->>'size_name', '') AS size, COALESCE(e->>'color_name', '') AS color,
           COALESCE((e->>'qty')::float, 0) AS qty, t.status
    FROM "CrmStockTransfer" t
    CROSS JOIN LATERAL ${items('t.items')} e
    WHERE ($1::int IS NULL OR t.from_branch_id = $1 OR t.to_branch_id = $1)
      AND ${inPeriod('t.transfer_date')}
    ORDER BY t.id DESC`,

  'auto-replenishment': `SELECT item_code, product, brand, size, color, available_stock, min_stock,
           GREATEST(0, (min_stock * 2) - available_stock)::int AS suggested_reorder_qty,
           CASE WHEN available_stock <= 0 THEN 'OUT_OF_STOCK' ELSE 'LOW_STOCK' END AS replenishment_status
    FROM (${STOCK}) s WHERE available_stock <= min_stock ORDER BY available_stock, product`,

  'low-stock-alert': `SELECT item_code, product, brand, size, color, available_stock, min_stock
    FROM (${STOCK}) s WHERE available_stock <= min_stock ORDER BY available_stock, product`,

  'design-summary': `SELECT COALESCE(NULLIF(p.pattern_code, ''), p.item_code, p.sku) AS design_no,
           p.name AS product_name, COALESCE(p.brand_name, '') AS brand, COALESCE(p.category_name, '') AS category,
           p.variant_count::int AS total_variants,
           COALESCE(p.total_stock, 0)::int AS total_stock,
           COALESCE(p.total_stock, 0)::int AS available_stock,
           ${rupees('p.mrp')} AS mrp
    FROM "CrmProduct" p WHERE p.active = 1 ORDER BY p.total_stock DESC, p.name`,

  // ---- OTHER ----
  'gift-vouchers': `SELECT v.code AS voucher_code,
           COALESCE(NULLIF(v.title, ''), NULLIF(v.style_name, ''), 'Gift Voucher') AS title,
           COALESCE(v.style_name, 'Standard') AS style,
           ${INDIA_DAY('v."createdAt"')} AS issue_date,
           COALESCE(v.expiry_date, '—') AS expiry_date,
           ${rupees('v.min_bill_amount')} AS min_bill_amount,
           ${rupees('v.initial_value')} AS original_amount,
           ${rupees('GREATEST(0, v.initial_value - v.balance_value)')} AS redeemed_amount,
           ${rupees('v.balance_value')} AS remaining_balance,
           v.status
    FROM "CrmVoucher" v
    WHERE ${inPeriod(INDIA_DAY('v."createdAt"'))}
    ORDER BY v.id DESC`,

  'expense-summary': `SELECT x.expense_type AS expense, COUNT(*)::int AS entries, ${rupees('SUM(x.amount)')} AS amount
    FROM "CrmExpense" x WHERE ${orNoBranch('x')} AND ${inPeriod('x.expense_date')} GROUP BY 1 ORDER BY amount DESC`,

  'customer-loyalty-summary': `SELECT c.name AS customer, CASE WHEN c.mobile LIKE 'em\\_%' THEN '' ELSE c.mobile END AS mobile,
           c.membership_tier AS tier, c.loyalty_points AS points, ${rupees('c.credit_balance')} AS store_credit,
           ${rupees('c.total_purchase')} AS total_purchase, COALESCE(c.last_visited, '') AS last_visited
    FROM "CrmCustomer" c WHERE c.active = 1 ORDER BY c.total_purchase DESC`,

  'payment-mode-summary': `WITH ${BILLS} SELECT mode AS payment_mode, COUNT(*)::int AS payments, ${rupees('SUM(amount)')} AS amount FROM (
      SELECT UPPER(p->>'payment_mode') AS mode, (p->>'amount')::float AS amount FROM bills CROSS JOIN LATERAL ${items("bills.adjustments->'payments'")} p
      UNION ALL SELECT UPPER(payment_mode), total_amount FROM bills WHERE jsonb_typeof(adjustments->'payments') IS DISTINCT FROM 'array'
      UNION ALL SELECT 'DUE', due_amount FROM bills WHERE due_amount > 0 AND jsonb_typeof(adjustments->'payments') = 'array'
    ) x GROUP BY 1 ORDER BY amount DESC`,

  // ---- VASY (uses live Hopkid sales/purchase tables; no external Vasy ERP API configured) ----
  'vasy-sales': `WITH ${BILLS}
    SELECT invoice_date AS date, invoice_no, COALESCE(NULLIF(salesman_name, ''), '${NOBODY}') AS salesman, customer_name AS party, branch_name AS branch,
           payment_mode, ${rupees('total_amount')} AS gross_amount,
           ${rupees("COALESCE(NULLIF(adjustments->>'discount_amount', '')::float, 0)")} AS discount,
           ${rupees("COALESCE(NULLIF(adjustments->>'tax_amount', '')::float, 0)")} AS tax_amount,
           ${rupees('paid_amount')} AS paid_amount, ${rupees('due_amount')} AS due_amount,
           payment_status AS status, 'SYNCED_LOCAL' AS sync_status
    FROM bills ORDER BY invoice_date DESC, invoice_no DESC`,

  'vasy-purchases': `SELECT p.purchase_date AS date, p.bill_no, p.supplier_name AS party, COALESCE(pb.name, 'Main Branch') AS branch,
           ${rupees('p.total_amount')} AS total_amount, ${rupees('p.paid_amount')} AS paid_amount,
           ${rupees('p.due_amount')} AS due_amount, p.payment_status AS status, 'SYNCED_LOCAL' AS sync_status
    FROM "CrmPurchase" p LEFT JOIN "CrmBranch" pb ON pb.id = p.branch_id
    WHERE ${orNoBranch('p')} AND ${inPeriod('p.purchase_date')} ORDER BY p.id DESC`,

  'vasy-gst-summary': `WITH ${BILLS}, ${LINES}, taxed AS (SELECT tax_rate, net, net / (1 + tax_rate / 100) AS taxable FROM lines)
    SELECT tax_rate AS gst_percent, ${rupees('SUM(taxable)')} AS taxable_value, ${rupees('SUM(net - taxable) / 2')} AS cgst,
           ${rupees('SUM(net - taxable) / 2')} AS sgst, ${rupees('SUM(net - taxable)')} AS total_gst, ${rupees('SUM(net)')} AS total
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

async function runReport({ report, fromDate, startDate, toDate, endDate, branchId, search }) {
  const sql = Object.hasOwn(REPORTS, report || '') ? REPORTS[report] : null;
  if (!sql) throw badRequest(`Unknown report "${report}".`);
  const from = dayOf(fromDate || startDate, '2000-01-01');
  const to = dayOf(toDate || endDate, todayIso());
  const { payroll } = await getSettings();
  const params = [Number(branchId) > 0 ? Number(branchId) : null, from, to, payroll.default_commission_percent];
  const q = String(search || '').trim();
  // The search runs before the limit, so that it also finds what stands below the first rows.
  const found = q ? `WHERE EXISTS (SELECT 1 FROM jsonb_each_text(to_jsonb(report)) cell WHERE position(lower($5) IN lower(cell.value)) > 0)` : '';
  if (q) params.push(q);
  // Compiling these long queries would take longer than running them.
  const client = await crmPool.connect();
  try {
    await client.query('BEGIN READ ONLY; SET LOCAL jit = off');
    const { rows } = await client.query(
      `WITH given AS (SELECT $1::int, $2::text, $3::text, $4::numeric) SELECT report.* FROM (${sql}) report ${found} LIMIT ${MAX_ROWS}`,
      params
    );
    await client.query('COMMIT');
    client.release();
    return rows;
  } catch (err) {
    client.release(err);
    throw err;
  }
}

/** These columns are what a person earned, so they need the right to see commission. */
const PERSONAL = 'employee-sales-summary';
const withoutCommission = (rows) => rows.map(({ commission: _commission, net_profit: _netProfit, ...row }) => row);

module.exports = { REPORTS, PERSONAL, runReport, withoutCommission };
