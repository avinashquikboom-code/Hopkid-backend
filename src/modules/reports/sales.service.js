/** Sales reports of the ecommerce admin. */
const { parsePage, pageMeta } = require('../../common/http/pagination');
const { money } = require('../../common/utils/documentNumber');
const { localTime, readPeriod, previousPeriod, querySales, percent, changeOf } = require('./sales.query');

const totalsFor = async (query, period) => {
  const [row] = await querySales(query, period, `
    SELECT COALESCE(SUM(subtotal), 0) AS gross, COALESCE(SUM(discount), 0) AS discounts, COALESCE(SUM(refunded), 0) AS refunds,
           COALESCE(SUM(tax), 0) AS tax, COALESCE(SUM(shipping), 0) AS shipping, COALESCE(SUM(total), 0) AS total, COUNT(*)::int AS orders,
           (SELECT COALESCE(SUM(qty), 0) FROM lines WHERE is_sale)::int AS items
    FROM sales WHERE is_sale`);
  return {
    grossSales: money(row.gross),
    totalDiscounts: money(row.discounts),
    totalRefunds: money(row.refunds),
    netSales: money(row.total - row.shipping - row.refunds),
    totalOrders: row.orders,
    averageOrderValue: row.orders ? money(row.total / row.orders) : 0,
    itemsSold: row.items,
    taxCollected: money(row.tax),
    shippingRevenue: money(row.shipping),
  };
};

async function overview(query) {
  const period = readPeriod(query);
  const [metrics, before] = await Promise.all([totalsFor(query, period), totalsFor(query, previousPeriod(period))]);
  return {
    metrics,
    changes: Object.fromEntries(Object.keys(metrics).map((key) => [key, changeOf(metrics[key], before[key])])),
    lastUpdatedAt: new Date(),
  };
}

const STEPS = { daily: ['day', '1 day'], weekly: ['week', '1 week'], monthly: ['month', '1 month'] };

/** Days without sales are included with zeros, so charts show real gaps. */
async function trends(query) {
  const [unit, step] = STEPS[query.granularity] || STEPS.daily;
  const rows = await querySales(query, readPeriod(query), `
    SELECT to_char(d, 'YYYY-MM-DD') AS date, COALESCE(SUM(s.total - s.refunded), 0) AS revenue, COUNT(s.key)::int AS orders
    FROM generate_series(date_trunc('${unit}', ${localTime('$1::timestamp')}), ${localTime('$2::timestamp')} - interval '1 second', interval '${step}') d
    LEFT JOIN sales s ON s.is_sale AND date_trunc('${unit}', ${localTime('s.at')}) = d
    GROUP BY d ORDER BY d`);
  return rows.map((r) => ({ ...r, revenue: money(r.revenue) }));
}

async function channels(query) {
  const rows = await querySales(query, readPeriod(query), `
    SELECT channel, COUNT(*)::int AS orders, SUM(total - refunded) AS revenue,
           (SELECT COALESCE(SUM(l.qty), 0)::int FROM lines l JOIN sales x ON x.key = l.key WHERE l.is_sale AND x.channel = s.channel) AS units
    FROM sales s WHERE is_sale GROUP BY channel ORDER BY revenue DESC`);
  const total = rows.reduce((sum, r) => sum + r.revenue, 0);
  return rows.map((r) => ({
    channel: r.channel, orders: r.orders, unitsSold: r.units, revenue: money(r.revenue), aov: money(r.revenue / r.orders), sharePercent: percent(r.revenue, total),
  }));
}

async function categories(query) {
  const rows = await querySales(query, readPeriod(query), `
    SELECT category_id, category_name, SUM(qty)::int AS units, SUM(net) AS revenue FROM lines WHERE is_sale GROUP BY category_id, category_name ORDER BY revenue DESC`);
  const total = rows.reduce((sum, r) => sum + r.revenue, 0);
  return rows.map((r) => ({
    categoryId: r.category_id ? String(r.category_id) : null, categoryName: r.category_name, unitsSold: r.units, revenue: money(r.revenue), contributionPercent: percent(r.revenue, total),
  }));
}

async function paymentMethods(query) {
  const rows = await querySales(query, readPeriod(query), `
    SELECT payment_mode AS method, COUNT(*)::int AS "transactionCount",
           COUNT(*) FILTER (WHERE payment_status IN ('PAID', 'REFUNDED'))::int AS "successfulPayments",
           COUNT(*) FILTER (WHERE payment_status = 'FAILED')::int AS "failedPayments",
           COUNT(*) FILTER (WHERE payment_status = 'PENDING' AND is_sale)::int AS "pendingPayments",
           SUM(refunded) AS "refundedAmount", SUM(paid) AS "totalCollected"
    FROM sales GROUP BY payment_mode ORDER BY "totalCollected" DESC`);
  return rows.map((r) => ({ ...r, refundedAmount: money(r.refundedAmount), totalCollected: money(r.totalCollected) }));
}

async function orderStatus(query) {
  const rows = await querySales(query, readPeriod(query), 'SELECT status, COUNT(*)::int AS count FROM sales GROUP BY status ORDER BY count DESC');
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  return rows.map((r) => ({ ...r, percentage: percent(r.count, total) }));
}

const PRODUCT_SORTS = { unitsSold: 'units', netRevenue: 'net', grossRevenue: 'gross', orders: 'orders', productName: 'name' };

async function products(query, paging = parsePage(query)) {
  const direction = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
  const rows = await querySales(
    query,
    readPeriod(query),
    ([limit, offset, search]) => `
    SELECT product_id, name, MIN(sku) AS sku, category_name, SUM(qty)::int AS units, SUM(gross) AS gross, SUM(discount) AS discount, SUM(net) AS net,
           COUNT(DISTINCT key)::int AS orders, COUNT(*) OVER()::int AS total
    FROM lines WHERE is_sale AND (name ILIKE ${search} OR sku ILIKE ${search})
    GROUP BY product_id, name, category_name ORDER BY ${PRODUCT_SORTS[query.sortBy] || 'net'} ${direction}, name LIMIT ${limit} OFFSET ${offset}`,
    [paging.take, paging.skip, `%${String(query.search || '').trim()}%`]
  );
  return {
    data: rows.map((r) => ({
      productId: r.product_id ? String(r.product_id) : null, productName: r.name, sku: r.sku, categoryName: r.category_name, unitsSold: r.units,
      grossRevenue: money(r.gross), discounts: money(r.discount), netRevenue: money(r.net), orders: r.orders,
    })),
    meta: pageMeta(paging, rows[0]?.total || 0),
  };
}

async function transactions(query, paging = parsePage(query)) {
  const rows = await querySales(
    query,
    readPeriod(query),
    ([limit, offset, search]) => `
    SELECT key, number, at, customer_name, channel, subtotal, discount, tax, shipping, refunded, total, status, payment_status, payment_mode, COUNT(*) OVER()::int AS count
    FROM sales WHERE number ILIKE ${search} OR customer_name ILIKE ${search} ORDER BY at DESC, key LIMIT ${limit} OFFSET ${offset}`,
    [paging.take, paging.skip, `%${String(query.search || '').trim()}%`]
  );
  return {
    data: rows.map((r) => ({
      id: r.key, orderNumber: r.number, createdAt: r.at, customerName: r.customer_name, channel: r.channel, subtotal: r.subtotal, discountTotal: money(r.discount), taxTotal: r.tax,
      shippingTotal: r.shipping, refundAmount: r.refunded, netAmount: money(r.total - r.refunded), status: r.status, paymentStatus: r.payment_status, paymentMethod: r.payment_mode,
    })),
    meta: pageMeta(paging, rows[0]?.count || 0),
  };
}

const exportTransactions = async (query) => (await transactions(query, { page: 1, limit: 10000, take: 10000, skip: 0 })).data;

module.exports = { overview, trends, channels, categories, paymentMethods, orderStatus, products, transactions, exportTransactions };
