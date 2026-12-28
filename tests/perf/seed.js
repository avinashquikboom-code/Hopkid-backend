#!/usr/bin/env node
/**
 * Fills an empty local database with about two years of made-up trade, to measure speed on.
 * It writes with SQL and not through the API, so never use it to check business rules.
 *
 * Refuses to run in production, on a database that is not on this machine, or when there are products.
 * Usage:  node tests/perf/seed.js            (reads DATABASE_URL and CRM_DATABASE_URL, after `npm run setup`)
 */
const env = require('../../src/config/env');

const isLocal = (url) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
if (env.nodeEnv === 'production' || !isLocal(env.databaseUrl) || !isLocal(env.crmDatabaseUrl)) {
  console.error('[perf] Refused: this data is only for databases on this machine.');
  process.exit(1);
}
const { crmPool, mainPool, closeDatabases } = require('../../src/database');

const SIZE = { branches: 8, products: 3000, customers: 30000, bills: 80000, orders: 15000, purchases: 3000, staff: 80, movements: 300000, audits: 200000 };
/** A number from 1 to n that depends only on the row, so that every run makes the same data. */
const pick = (n, seed, row = 'g') => `(1 + abs(hashint4(${row} * 31 + ${seed})) % ${n})`;
/** Row g of n rows, spread evenly over the last two years. */
const when = (n) => `(now() - interval '730 days' + interval '730 days' * g / ${n + 1})`;
const day = (n) => `to_char(${when(n)}, 'YYYY-MM-DD')`;
const branchName = (id) => `(SELECT name FROM "CrmBranch" WHERE id = ${id})`;

const line = (seed) => `
  SELECT jsonb_agg(jsonb_build_object('variant_id', v.id, 'product_id', v.product_id, 'product_name', v.product_name, 'item_code', v.item_code, 'sku', v.item_code, 'barcode', v.barcode, 'qty', q.qty,
    'mrp', v.mrp, 'unit_cost', v.selling_price, 'unit_price', v.selling_price, 'purchase_price', v.purchase_price, 'discount', 0, 'discount_percent', 0, 'additional_discount_percent', 0, 'tax_rate', 5,
    'gross_amount', v.selling_price * q.qty, 'net_amount', v.selling_price * q.qty, 'total', v.selling_price * q.qty, 'tax_amount', round((v.selling_price * q.qty * 5 / 105)::numeric, 2), 'salesman_id', ${pick(SIZE.staff, 7)}, 'stock_qty', 5)) AS items,
    SUM(v.selling_price * q.qty)::float AS total
  FROM generate_series(1, ${pick(4, seed)}) n CROSS JOIN LATERAL (SELECT ${pick(2, seed + 1, '(g * 7 + n)')} AS qty) q
  JOIN "CrmVariant" v ON v.id = ${pick(SIZE.products * 8, seed + 2, '(g * 5 + n)')}`;

const CRM = [
  `INSERT INTO "CrmBranch" (code, name, type, city, state, "updatedAt") SELECT 'PF-' || g, 'Perf Store ' || g, 'Retail Store', 'Pune', 'Maharashtra', now() FROM generate_series(1, ${SIZE.branches}) g`,
  `CREATE TEMP TABLE b AS SELECT id, name, row_number() OVER (ORDER BY id) AS n FROM "CrmBranch" WHERE code LIKE 'PF-%'`,
  `INSERT INTO "CrmMasterRecord" (collection, code, name, data, "updatedAt") SELECT 'categories', 'CAT' || g, 'Category ' || g, jsonb_build_object('commission', 1), now() FROM generate_series(1, 25) g`,
  `INSERT INTO "CrmMasterRecord" (collection, code, name, data, "updatedAt") SELECT 'sub-categories', 'SUB' || g, 'Sub category ' || g, '{}', now() FROM generate_series(1, 80) g`,
  `INSERT INTO "CrmMasterRecord" (collection, code, name, data, "updatedAt") SELECT 'brands', 'BR' || g, 'Brand ' || g, '{}', now() FROM generate_series(1, 40) g`,
  `CREATE TEMP TABLE t AS SELECT id, name, collection, row_number() OVER (PARTITION BY collection ORDER BY id) AS n FROM "CrmMasterRecord" WHERE collection IN ('categories', 'sub-categories', 'brands')`,
  `INSERT INTO "CrmProduct" (name, sku, item_code, barcode, slug, brand_id, brand_name, category_id, category_name, sub_category_id, sub_category_name, mrp, purchase_price, selling_price, total_stock, variant_count, description, short_description, is_featured, is_best_seller, is_new_arrival, "createdAt", "updatedAt")
   SELECT 'Perf product ' || g, 'PSKU' || g, 'PIT' || g, 'PBC' || g, 'perf-product-' || g, b.id, b.name, c.id, c.name, s.id, s.name, 500 + g % 900, 200 + g % 300, 400 + g % 800, 0, 8, repeat('A long text about this product. ', 25), 'Comfortable and strong.', g % 40 = 0, g % 50 = 0, g % 45 = 0, ${when(SIZE.products)}, now()
   FROM generate_series(1, ${SIZE.products}) g JOIN t b ON b.collection = 'brands' AND b.n = ${pick(40, 1)} JOIN t c ON c.collection = 'categories' AND c.n = ${pick(25, 2)} JOIN t s ON s.collection = 'sub-categories' AND s.n = ${pick(80, 3)} ORDER BY g`,
  `INSERT INTO "ProductImage" (product_id, url, is_primary, position) SELECT p.id, 'https://img.example/' || p.id || '/' || n || '.jpg', n = 0, n FROM "CrmProduct" p, generate_series(0, 3) n`,
  `INSERT INTO "CrmVariant" (product_id, product_name, item_code, barcode, color_name, size_name, mrp, purchase_price, selling_price, "updatedAt")
   SELECT p.id, p.name, 'PV' || p.id || '-' || n, '89' || lpad((p.id * 10 + n)::text, 10, '0'), (ARRAY['Blue', 'Red'])[1 + n % 2], (n / 2 + 2) || 'Y', p.mrp, p.purchase_price, p.selling_price, now() FROM "CrmProduct" p, generate_series(0, 7) n ORDER BY p.id, n`,
  `INSERT INTO "CrmInventoryLevel" (variant_id, branch_id, on_hand, reserved) SELECT g, b.id, ${pick(12, 4, '(g * 9 + b.n::int)')} - 1, 0 FROM "CrmVariant" v CROSS JOIN LATERAL (SELECT v.id AS g) x, b`,
  `UPDATE "CrmVariant" v SET stock_qty = s.qty FROM (SELECT variant_id, SUM(on_hand)::int AS qty FROM "CrmInventoryLevel" GROUP BY 1) s WHERE s.variant_id = v.id`,
  `UPDATE "CrmProduct" p SET total_stock = s.qty FROM (SELECT product_id, SUM(stock_qty)::int AS qty FROM "CrmVariant" GROUP BY 1) s WHERE s.product_id = p.id`,
  `INSERT INTO "CrmCustomer" (name, mobile, email, city, address, acquisition_channel, "createdAt", "updatedAt") SELECT 'Customer ' || g, '9' || lpad(g::text, 9, '0'), 'c' || g || '@perf.test', (ARRAY['Pune', 'Mumbai', 'Nashik'])[1 + g % 3], 'Street ' || g, (ARRAY['STORE', 'WEBSITE'])[1 + g % 2], ${when(SIZE.customers)}, now() FROM generate_series(1, ${SIZE.customers}) g`,
  `INSERT INTO "CrmCustomerAddress" ("customerId", "fullName", "mobileNumber", pincode, "houseNumber", city, state, "isDefault") SELECT id, name, mobile, '411001', '12', city, 'Maharashtra', true FROM "CrmCustomer" WHERE id % 2 = 0`,
  `INSERT INTO "CrmSupplier" (name, company_name, phone, "updatedAt") SELECT 'Supplier ' || g, 'Company ' || g, '8' || lpad(g::text, 9, '0'), now() FROM generate_series(1, 150) g`,
  `INSERT INTO "CrmEmployee" ("employeeCode", "firstName", "lastName", "mobileNumber", "branchId", salary, "commissionPercentage", department, "joiningDate") SELECT (1000 + g)::text, 'Staff', 'Person ' || g, '7' || lpad(g::text, 9, '0'), b.id, 15000 + g * 100, 1, 'Sales', '2024-01-01' FROM generate_series(1, ${SIZE.staff}) g JOIN b ON b.n = 1 + g % ${SIZE.branches} ORDER BY g`,
  `CREATE TEMP TABLE staff AS SELECT id, "firstName" || ' ' || "lastName" AS name, "employeeCode" AS code, row_number() OVER (ORDER BY id) AS n FROM "CrmEmployee" WHERE "firstName" = 'Staff'`,
  `INSERT INTO "CrmInvoice" (invoice_no, invoice_date, customer_id, customer_name, customer_mobile, salesman_id, salesman_name, salesman_code, branch_id, branch_name, payment_mode, total_amount, paid_amount, due_amount, payment_status, status, items, adjustments, created_by_id, created_by_name, "createdAt", "updatedAt")
   SELECT 'INV-P' || lpad(g::text, 7, '0'), ${day(SIZE.bills)}, CASE WHEN g % 4 > 0 THEN c.id END, COALESCE(CASE WHEN g % 4 > 0 THEN c.name END, 'Walk-in Customer'), CASE WHEN g % 4 > 0 THEN c.mobile END, s.id, s.name, s.code, b.id, b.name,
     (ARRAY['CASH', 'UPI', 'CARD', 'MULTIPLE'])[1 + g % 4], l.total, CASE WHEN g % 50 = 0 THEN 0 ELSE l.total END, CASE WHEN g % 50 = 0 THEN l.total ELSE 0 END, CASE WHEN g % 50 = 0 THEN 'DUE' ELSE 'PAID' END, CASE WHEN g % 200 = 0 THEN 'CANCELLED' WHEN g % 333 = 0 THEN 'HOLD' ELSE 'COMPLETED' END, l.items,
     jsonb_build_object('payments', jsonb_build_array(jsonb_build_object('payment_mode', 'CASH', 'amount', l.total)), 'gross_total', l.total, 'tax_total', 10, 'discount_total', 0, 'customerMobile', CASE WHEN g % 4 > 0 THEN c.mobile END, 'idempotencyKey', md5(g::text), 'flatDiscount', 0, 'roundOff', 0,
       'stockTaken', (SELECT jsonb_agg(jsonb_build_object('variantId', e->'variant_id', 'qty', e->'qty')) FROM jsonb_array_elements(l.items) e)), 1, 'Admin', ${when(SIZE.bills)}, ${when(SIZE.bills)}
   FROM generate_series(1, ${SIZE.bills}) g JOIN b ON b.n = 1 + g % ${SIZE.branches} JOIN staff s ON s.n = ${pick(SIZE.staff, 5)} JOIN "CrmCustomer" c ON c.id = ${pick(SIZE.customers, 6)} CROSS JOIN LATERAL (${line(10)}) l ORDER BY g`,
  `UPDATE "CrmCustomer" c SET total_purchase = s.total, last_bill_no = s.no, last_visited = s.day FROM (SELECT customer_id, SUM(total_amount) AS total, MAX(invoice_no) AS no, MAX(invoice_date) AS day FROM "CrmInvoice" GROUP BY 1) s WHERE s.customer_id = c.id`,
  `INSERT INTO "CrmMasterRecord" (collection, code, name, data, "createdAt", "updatedAt")
   SELECT CASE WHEN i.id % 2 = 0 THEN 'exchanges' ELSE 'sale_returns' END, 'RET' || i.id, i.invoice_no, jsonb_build_object('invoice_id', i.id, 'invoice_no', i.invoice_no, 'exchange_no', 'EXC' || i.id, 'return_no', 'RET' || i.id, 'return_id', 'RET' || i.id, 'exchange_date', i.invoice_date, 'return_date', i.invoice_date, 'branch_id', i.branch_id,
     'branch_name', i.branch_name, 'customer_id', i.customer_id, 'customer_name', i.customer_name, 'customer_mobile', i.customer_mobile, 'status', 'COMPLETED', 'refund_status', 'REFUNDED', 'exchange_items', '[]'::jsonb, 'idempotency_key', md5('r' || i.id), 'refund_amount', 100, 'return_credit', 100,
     'returned_items', jsonb_build_array((i.items->0) || jsonb_build_object('return_qty', 1, 'accepted_qty', 1, 'net_amount', 100))), i."createdAt", i."updatedAt"
   FROM "CrmInvoice" i WHERE i.id % 15 = 0 OR i.id % 15 = 1`,
  `INSERT INTO "CrmPosRegister" (register_name, branch_name, branch_id, opened_by, opening_cash, expected_cash, status, opened_at, closed_at, actual_cash)
   SELECT 'Counter', b.name, b.id, 'Admin', 1000, 5000, CASE WHEN d = 0 THEN 'OPEN' ELSE 'CLOSED' END, now() - make_interval(days => d, hours => 3), CASE WHEN d > 0 THEN now() - make_interval(days => d) + interval '5 hours' END, 5000 FROM b, generate_series(0, 700) d ORDER BY d DESC`,
  `INSERT INTO "OnlineOrder" (order_no, idempotency_key, customer_id, customer_name, customer_mobile, customer_email, delivery_address, items, subtotal, grand_total, payment_mode, payment_status, paid_amount, assigned_branch_id, assigned_branch_name, order_status, "createdAt", "updatedAt")
   SELECT 'ONL-P' || g, 'k' || g, c.id, c.name, c.mobile, c.email, jsonb_build_object('fullName', c.name, 'city', c.city, 'state', 'Maharashtra', 'pincode', '411001'), l.items, l.total, l.total, 'COD', CASE WHEN g % 10 < 8 THEN 'PAID' ELSE 'COD_PENDING' END, CASE WHEN g % 10 < 8 THEN l.total ELSE 0 END, b.id, b.name,
     CASE WHEN g % 10 < 8 THEN 'DELIVERED' WHEN g % 10 = 8 THEN 'CANCELLED' WHEN g % 20 = 9 THEN 'PENDING_STORE_ASSIGNMENT' ELSE 'ASSIGNED' END, ${when(SIZE.orders)}, ${when(SIZE.orders)}
   FROM generate_series(1, ${SIZE.orders}) g JOIN b ON b.n = 1 + g % ${SIZE.branches} JOIN "CrmCustomer" c ON c.id = ${pick(SIZE.customers, 8)} CROSS JOIN LATERAL (${line(20)}) l ORDER BY g`,
  `INSERT INTO "OnlineOrderAssignmentHistory" (order_id, action, new_status, actor_name, "createdAt") SELECT o.id, 'STATUS', o.order_status, 'Admin', o."createdAt" FROM "OnlineOrder" o, generate_series(1, 4)`,
  `INSERT INTO "OnlineOrderReturn" (order_id, customer_id, status, reason, items, "createdAt") SELECT id, customer_id, 'REFUNDED', 'Too small', jsonb_build_array(items->0), "createdAt" FROM "OnlineOrder" WHERE id % 20 = 0`,
  `INSERT INTO "ProductReview" (product_id, customer_id, author_name, rating, title, comment, status, "createdAt") SELECT ${pick(SIZE.products, 9)}, g, 'Customer ' || g, 1 + g % 5, 'Good', 'Nice product', CASE WHEN g % 10 = 0 THEN 'PENDING' ELSE 'APPROVED' END, ${when(12000)} FROM generate_series(1, 12000) g ON CONFLICT DO NOTHING`,
  `INSERT INTO "CrmPurchase" (bill_no, purchase_date, supplier_id, supplier_name, total_amount, paid_amount, due_amount, payment_status, items, branch_id, "createdAt", "updatedAt")
   SELECT 'PUR' || g, ${day(SIZE.purchases)}, s.id, s.name, l.total, l.total, 0, 'PAID', l.items, b.id, ${when(SIZE.purchases)}, now() FROM generate_series(1, ${SIZE.purchases}) g JOIN b ON b.n = 1 + g % ${SIZE.branches} JOIN "CrmSupplier" s ON s.id = ${pick(150, 30)}
   CROSS JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('variant_id', v.id, 'product_name', v.product_name, 'item_code', v.item_code, 'qty', 10, 'unit_cost', v.purchase_price, 'net_amount', v.purchase_price * 10)) AS items, SUM(v.purchase_price * 10)::float AS total FROM "CrmVariant" v WHERE v.id BETWEEN g * 7 AND g * 7 + 24) l`,
  `INSERT INTO "CrmStockTransfer" (transfer_no, from_branch_id, from_branch_name, to_branch_id, to_branch_name, transfer_date, total_qty, items, "createdAt") SELECT 'TR' || g, x.id, x.name, y.id, y.name, ${day(3000)}, 5, jsonb_build_array(jsonb_build_object('variant_id', g, 'qty', 5)), ${when(3000)} FROM generate_series(1, 3000) g JOIN b x ON x.n = 1 + g % 8 JOIN b y ON y.n = 1 + (g + 3) % 8`,
  `INSERT INTO "CrmStockMovement" (variant_id, item_code, product_name, branch_id, branch_name, type, qty_change, reference, previous_quantity, balance_after, reference_type, created_by, "createdAt")
   SELECT v.id, v.item_code, v.product_name, b.id, b.name, CASE WHEN g % 5 = 0 THEN 'STOCK_IN' ELSE 'STOCK_OUT' END, -1, 'INV-P' || g, 5, 4, 'INVOICE', 'Admin', ${when(SIZE.movements)} FROM generate_series(1, ${SIZE.movements}) g JOIN b ON b.n = 1 + g % 8 JOIN "CrmVariant" v ON v.id = ${pick(SIZE.products * 8, 40)} ORDER BY g`,
  `INSERT INTO "CrmPayment" (payment_no, party_type, party_name, payment_mode, amount, payment_date, reference_no, branch_id, invoice_id, txn_type, "createdAt") SELECT 'PAY' || g, 'CUSTOMER', 'Customer ' || g, 'CASH', 100, ${day(12000)}, 'INV-P' || lpad((g * 6)::text, 7, '0'), b.id, g * 6, 'PAYMENT_RECEIVED', ${when(12000)} FROM generate_series(1, 12000) g JOIN b ON b.n = 1 + g % 8`,
  `INSERT INTO "CrmExpense" (expense_no, expense_type, amount, expense_date, branch_id, "createdAt") SELECT 'EXP' || g, 'Rent', 500, ${day(6000)}, b.id, ${when(6000)} FROM generate_series(1, 6000) g JOIN b ON b.n = 1 + g % 8`,
  `INSERT INTO "CrmBarcodeScan" (barcode, variant_id, "createdAt") SELECT '89' || g, g, ${when(20000)} FROM generate_series(1, 20000) g`,
  `INSERT INTO "CrmNotification" (title, message, type, "createdAt") SELECT 'New Online Order', 'Order ' || g, 'ONLINE_ORDER', ${when(15000)} FROM generate_series(1, 15000) g`,
  `INSERT INTO "CrmAuditLog" ("actorId", "actorName", action, module, description, "branchId", "createdAt") SELECT 1, 'Admin', (ARRAY['CREATE', 'UPDATE', 'LOGIN_SUCCESS'])[1 + g % 3], (ARRAY['POS', 'INVENTORY', 'AUTH', 'SETTINGS'])[1 + g % 4], 'Something was changed ' || g, 1 + g % 8, ${when(SIZE.audits)} FROM generate_series(1, ${SIZE.audits}) g ORDER BY g`,
  `INSERT INTO "HrAttendance" (employee_id, branch_id, day, check_in, check_out) SELECT e.id, e."branchId", to_char(d, 'YYYY-MM-DD'), d + interval '4 hours 30 minutes', d + interval '13 hours 30 minutes' FROM "CrmEmployee" e, generate_series(current_date - 365, current_date - 1, interval '1 day') d WHERE extract(dow FROM d) > 0`,
  `INSERT INTO "HrTask" (title, employee_id, status, due_day) SELECT 'Task ' || g, s.id, CASE WHEN g % 3 = 0 THEN 'TODO' ELSE 'DONE' END, ${day(4000)} FROM generate_series(1, 4000) g JOIN staff s ON s.n = 1 + g % ${SIZE.staff}`,
  `INSERT INTO "HrNotification" (employee_id, title, body, "createdAt") SELECT s.id, 'Note', 'Something happened', ${when(20000)} FROM generate_series(1, 20000) g JOIN staff s ON s.n = 1 + g % ${SIZE.staff}`,
  'ANALYZE',
];
const MAIN = [
  `INSERT INTO "EcomAuditLog" ("actorName", action, module, description, "createdAt") SELECT 'Admin', 'UPDATE', (ARRAY['PRODUCTS', 'ORDERS'])[1 + g % 2], 'Something was changed ' || g, ${when(60000)} FROM generate_series(1, 60000) g`,
  'ANALYZE',
];

async function run(pool, statements) {
  const client = await pool.connect();
  try {
    // All or nothing, so that a failed run can simply be started again.
    await client.query('BEGIN');
    for (const sql of statements) {
      const start = Date.now();
      const { rowCount } = await client.query(sql).catch((err) => {
        throw new Error(`${err.message} in ${sql.trim().slice(0, 160)}`);
      });
      if (Date.now() - start > 2000) console.log(`[perf] ${sql.trim().slice(0, 45)}: ${rowCount} rows in ${Date.now() - start} ms`);
    }
    await client.query('COMMIT');
    client.release();
  } catch (err) {
    client.release(err);
    throw err;
  }
}

(async () => {
  const { rows } = await crmPool.query('SELECT EXISTS (SELECT 1 FROM "CrmProduct") AS used');
  if (rows[0].used) throw new Error('There are products already. Nothing was added.');
  await run(crmPool, CRM);
  await run(mainPool, MAIN);
  console.log('[perf] Done.');
})()
  .catch((err) => {
    console.error(`[perf] ${err.message}`);
    process.exitCode = 1;
  })
  .finally(closeDatabases);
