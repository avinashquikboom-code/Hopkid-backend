/**
 * One view of all sales for the reports: online orders and till bills together.
 *
 * salesSql(filters, period, usesLines) returns { with, params }. `with` defines two tables that a report selects from:
 *   sales  one row per order or bill
 *   lines  one row per item, with its category and brand
 * Totals only count rows with is_sale, which leaves cancelled orders out.
 * The items of the bills are most of the data, so they are only read when a report uses `lines`.
 */
const { crmPool } = require('../../database');
const { idOf } = require('../../common/validators/fields');
const { badRequest } = require('../../common/http/errors');
const { SHOP_STATUSES } = require('../orders/orderStatus');

/** Shops and customers are in India, so a report day runs from midnight to midnight there. */
const ZONE = 'Asia/Kolkata';
const ZONE_OFFSET = '+05:30';
const DAY_MS = 86400000;
const localTime = (column) => `(${column} AT TIME ZONE 'UTC' AT TIME ZONE '${ZONE}')`;

const list = (values) => values.map((v) => `'${v}'`).join(', ');
const STATUS_CASE = `CASE
  WHEN o.delivery_status = 'RETURNED' THEN CASE WHEN o.payment_status = 'REFUNDED' THEN 'REFUNDED' ELSE 'RETURNED' END
  WHEN o.order_status = 'DISPATCHED' AND o.delivery_status = 'OUT_FOR_DELIVERY' THEN 'OUT_FOR_DELIVERY'
  ${Object.entries(SHOP_STATUSES).map(([shop, stored]) => `WHEN o.order_status IN (${list(stored)}) THEN '${shop}'`).join('\n  ')}
  ELSE 'PENDING' END`;

const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);

/** Reads startDate and endDate (days). Without them it is the last 30 days. */
function readPeriod(query, defaultDays = 30) {
  const day = (value, fallback) => {
    const text = value ? String(value).slice(0, 10) : fallback;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) throw badRequest('Dates must look like 2026-12-31.');
    return text;
  };
  const endDay = day(query.endDate, today());
  const to = new Date(Date.parse(`${endDay}T00:00:00${ZONE_OFFSET}`) + DAY_MS);
  const startDay = day(query.startDate, new Date(Date.parse(endDay) - (defaultDays - 1) * DAY_MS).toISOString().slice(0, 10));
  const from = new Date(`${startDay}T00:00:00${ZONE_OFFSET}`);
  if (from >= to) throw badRequest('The start date must be before the end date.');
  return { from, to };
}

const previousPeriod = ({ from, to }) => ({ from: new Date(from - (to - from)), to: from });

function salesSql(query, { from, to }, usesLines) {
  const params = [from, to];
  const param = (value) => `$${params.push(value)}`;
  const where = [];
  const lineWhere = [];
  const filter = (value) => (value && value !== 'ALL' ? String(value) : null);
  if (filter(query.channel)) where.push(`channel = ${param(filter(query.channel))}`);
  if (filter(query.orderStatus)) where.push(`status = ${param(filter(query.orderStatus))}`);
  if (filter(query.paymentStatus)) where.push(`payment_status = ${param(filter(query.paymentStatus))}`);
  if (filter(query.paymentMethod)) where.push(`payment_mode = ${param(filter(query.paymentMethod).toUpperCase())}`);
  if (query.warehouseId) where.push(`branch_id = ${param(idOf(query.warehouseId, 'warehouse'))}`);
  if (query.categoryId) lineWhere.push(`category_id = ${param(idOf(query.categoryId, 'category'))}`);
  if (query.brandId) lineWhere.push(`brand_id = ${param(idOf(query.brandId, 'brand'))}`);
  const and = (conditions) => (conditions.length ? `WHERE ${conditions.join(' AND ')}` : '');

  const needsLines = usesLines || lineWhere.length > 0;
  return {
    params,
    with: `WITH raw_sales AS NOT MATERIALIZED (
      SELECT 'O' || o.id AS key, o.id, o.order_no AS number, o."createdAt" AS at,
             CASE WHEN o.source_channel ILIKE '%APP%' THEN 'ECOM_APP' ELSE 'ECOM_WEB' END AS channel,
             o.customer_id, o.customer_name, o.assigned_branch_id AS branch_id,
             o.subtotal, o.discount_amount + o.voucher_amount AS discount, o.tax_amount AS tax, o.shipping_charges AS shipping,
             o.refunded_amount AS refunded, o.grand_total AS total, UPPER(o.payment_mode) AS payment_mode,
             CASE WHEN o.payment_status IN ('PAID', 'PARTIALLY_REFUNDED') THEN 'PAID' WHEN o.payment_status IN ('FAILED', 'REFUNDED') THEN o.payment_status ELSE 'PENDING' END AS payment_status,
             o.paid_amount AS paid, ${STATUS_CASE} AS status, o.order_status <> 'CANCELLED' AS is_sale, o.items
      FROM "OnlineOrder" o WHERE o."createdAt" >= $1 AND o."createdAt" < $2
      UNION ALL
      SELECT 'P' || i.id, i.id, i.invoice_no, i."createdAt", 'POS', i.customer_id, i.customer_name, i.branch_id,
             COALESCE((i.adjustments->>'gross_total')::float, i.total_amount), COALESCE((i.adjustments->>'discount_total')::float, 0),
             COALESCE((i.adjustments->>'tax_total')::float, 0), 0, 0, i.total_amount, UPPER(i.payment_mode),
             CASE WHEN i.payment_status = 'PAID' THEN 'PAID' ELSE 'PENDING' END, i.paid_amount,
             CASE WHEN i.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'DELIVERED' END, i.status <> 'CANCELLED', i.items
      FROM "CrmInvoice" i WHERE i.status <> 'HOLD' AND i."createdAt" >= $1 AND i."createdAt" < $2
    ), filtered AS NOT MATERIALIZED (SELECT * FROM raw_sales ${and(where)}),
    ${needsLines ? `lines AS (
      SELECT * FROM (
        SELECT f.key, f.is_sale, l.qty, l.gross, l.net, l.gross - l.net AS discount, COALESCE(v.item_code, l.sku) AS sku, COALESCE(p.name, l.name) AS name,
               p.id AS product_id, p.category_id, p.brand_id, COALESCE(p.category_name, 'Uncategorised') AS category_name, COALESCE(p.brand_name, 'No brand') AS brand_name
        FROM filtered f
        CROSS JOIN LATERAL (
          SELECT e->>'variant_id' AS variant_id, COALESCE(e->>'sku', e->>'item_code') AS sku, COALESCE(e->>'product_name', e->>'name', 'Item') AS name,
                 COALESCE((e->>'qty')::float, 1) AS qty,
                 COALESCE((e->>'qty')::float, 1) * COALESCE((e->>'unit_price')::float, (e->>'unit_cost')::float, (e->>'selling_price')::float, 0) AS gross,
                 COALESCE((e->>'total')::float, COALESCE((e->>'qty')::float, 1) * COALESCE((e->>'unit_price')::float, (e->>'unit_cost')::float, (e->>'selling_price')::float, 0)) AS net
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.items) = 'array' THEN f.items ELSE '[]'::jsonb END) e
        ) l
        LEFT JOIN "CrmVariant" v ON v.id = CASE WHEN l.variant_id ~ '^[0-9]{1,9}$' THEN l.variant_id::int END
        LEFT JOIN "CrmProduct" p ON p.id = v.product_id
      ) x ${and(lineWhere)}
    ),` : ''} sales AS (
      SELECT key, id, number, at, channel, customer_id, customer_name, branch_id, subtotal, discount, tax, shipping, refunded, total, payment_mode, payment_status, paid, status, is_sale
      FROM filtered ${lineWhere.length ? 'WHERE key IN (SELECT key FROM lines)' : ''})`,
  };
}

/** Runs `select` (which may use `sales` and `lines`) and returns the rows. */
async function querySales(query, period, select, extraParams = []) {
  // How many placeholders the filters take does not depend on whether the report reads the lines.
  const { params } = salesSql(query, period, false);
  const sql = typeof select === 'function' ? select(extraParams.map((_, i) => `$${params.length + i + 1}`)) : select;
  const { with: tables } = salesSql(query, period, /\blines\b/.test(sql));
  return (await crmPool.query(`${tables} ${sql}`, [...params, ...extraParams])).rows;
}

const percent = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
/** Change against the previous period in percent. Null when there is nothing to compare with. */
const changeOf = (now, before) => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);

module.exports = { ZONE, localTime, today, readPeriod, previousPeriod, querySales, percent, changeOf };
