const express = require('express');
const { crm, crmPool } = require('../../../database');
const { ok, handle } = require('../../../common/http/respond');
const { money } = require('../../../common/utils/documentNumber');
const { requirePermission } = require('../../auth/authenticate');
const { today, readPeriod, querySales } = require('../../reports/sales.query');
const { trends } = require('../../reports/sales.service');
const { toAdminOrder } = require('../../orders/order.presenter');

const router = express.Router();
const DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90, '12m': 365, '1y': 365 };
const dayBefore = (days) => new Date(Date.parse(today()) - (days - 1) * 86400000).toISOString().slice(0, 10);

router.get('/', requirePermission('dashboard.view'), handle(async (req, res) => {
  const days = DAYS[req.query.range] || 30;
  const query = { startDate: dayBefore(days), granularity: days > 90 ? 'monthly' : 'daily' };
  const period = readPeriod(query);

  const [[totals], topProducts, series, counts, recentOrders, lowStock] = await Promise.all([
    querySales(query, period, `
      SELECT COALESCE(SUM(total - refunded) FILTER (WHERE is_sale), 0) AS revenue, COALESCE(SUM(paid - refunded) FILTER (WHERE is_sale), 0) AS paid, COUNT(*)::int AS orders,
             COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending, COUNT(*) FILTER (WHERE status IN ('CONFIRMED', 'PROCESSING', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY'))::int AS processing,
             COUNT(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered, COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled
      FROM sales`),
    querySales(query, period, `
      SELECT MIN(sku) AS sku, name, SUM(qty)::int AS "unitsSold", SUM(net) AS revenue FROM lines WHERE is_sale GROUP BY product_id, name ORDER BY "unitsSold" DESC, revenue DESC LIMIT 5`),
    trends(query),
    crmPool.query(
      `SELECT (SELECT COUNT(*)::int FROM "CrmCustomer") AS customers, (SELECT COUNT(*)::int FROM "CrmCustomer" WHERE "createdAt" >= $1) AS new_customers,
              (SELECT COUNT(*)::int FROM "CrmProduct" WHERE status = 'ACTIVE') AS active_products, (SELECT COUNT(*)::int FROM "CrmProduct" WHERE status <> 'ARCHIVED') AS products`,
      [period.from]
    ),
    crm.onlineOrder.findMany({ orderBy: { id: 'desc' }, take: 6 }),
    crmPool.query(
      `SELECT v.id AS "variantId", v.item_code AS sku, v.product_name AS "productName", v.stock_qty AS "quantityOnHand", COUNT(*) OVER()::int AS total
       FROM "CrmVariant" v JOIN "CrmProduct" p ON p.id = v.product_id
       WHERE v.active = 1 AND p.status = 'ACTIVE' AND p.track_inventory AND v.stock_qty <= 5 ORDER BY v.stock_qty, v.id LIMIT 8`
    ),
  ]);
  const count = counts.rows[0];

  return ok(res, {
    metrics: {
      totalSales: money(totals.revenue),
      revenue: money(totals.revenue),
      totalOrders: totals.orders,
      totalCustomers: count.customers,
      newCustomers: count.new_customers,
      activeProducts: count.active_products,
      totalProducts: count.products,
      pendingPayments: money(Math.max(0, totals.revenue - totals.paid)),
      pendingOrders: totals.pending,
      processingOrders: totals.processing,
      deliveredOrders: totals.delivered,
      cancelledOrders: totals.cancelled,
      lowStockProducts: lowStock.rows[0]?.total || 0,
    },
    salesSeries: series.map((s) => ({ date: s.date, sales: s.revenue, orders: s.orders })),
    recentOrders: recentOrders.map(toAdminOrder),
    topProducts: topProducts.map((p) => ({ ...p, revenue: money(p.revenue) })),
    lowStockAlerts: lowStock.rows.map(({ total, ...row }) => ({ ...row, variantId: String(row.variantId) })),
  });
}));

module.exports = router;
