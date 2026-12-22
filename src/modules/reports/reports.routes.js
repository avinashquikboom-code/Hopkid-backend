/** Reports of the ecommerce admin: /reports/sales and /reports/customer-insights. */
const express = require('express');
const { ok, okPage, handle } = require('../../common/http/respond');
const { sendCsv } = require('../../common/http/csv');
const { authenticateAdmin, requirePermission } = require('../auth/authenticate');
const sales = require('./sales.service');
const customers = require('./customers.service');

const router = express.Router();
router.use(authenticateAdmin, requirePermission('reports.view'));
const report = (load) => handle(async (req, res) => ok(res, await load(req.query)));
const paged = (load) => handle(async (req, res) => okPage(res, await load(req.query)));

router.get('/sales/overview', report(sales.overview));
router.get('/sales/trends', report(sales.trends));
router.get('/sales/channels', report(sales.channels));
router.get('/sales/categories', report(sales.categories));
router.get('/sales/payments', report(sales.paymentMethods));
router.get('/sales/order-status', report(sales.orderStatus));
router.get('/sales/products', paged(sales.products));
router.get('/sales/transactions', paged(sales.transactions));
router.get('/sales/export', handle(async (req, res) =>
  sendCsv(res, 'sales', [
    ['Order', (r) => r.orderNumber], ['Date', (r) => r.createdAt], ['Customer', (r) => r.customerName], ['Channel', (r) => r.channel], ['Subtotal', (r) => r.subtotal], ['Discount', (r) => r.discountTotal],
    ['Tax included', (r) => r.taxTotal], ['Shipping', (r) => r.shippingTotal], ['Refunded', (r) => r.refundAmount], ['Net', (r) => r.netAmount], ['Status', (r) => r.status],
    ['Payment', (r) => r.paymentMethod], ['Payment status', (r) => r.paymentStatus],
  ], await sales.exportTransactions(req.query))));

const insights = express.Router();
insights.get('/overview', report(customers.overview));
insights.get('/acquisition', report(customers.acquisition));
insights.get('/retention', report(customers.retention));
insights.get('/cohorts', report(customers.cohorts));
insights.get('/segments', report(customers.segments));
insights.get('/segments/:id/customers', handle(async (req, res) => okPage(res, await customers.segmentCustomers(req.params.id, req.query))));
insights.get('/top-customers', paged(customers.topCustomers));
insights.get('/behavior', report(customers.behavior));
insights.get('/geography', report(customers.geography));
insights.get('/channels', report(customers.channels));
insights.get('/engagement-audiences', report(customers.engagementAudiences));
insights.get('/export', handle(async (req, res) =>
  sendCsv(res, 'customer-insights', [
    ['Name', (c) => c.fullName], ['Phone', (c) => c.phone], ['Email', (c) => c.email], ['Orders', (c) => c.totalOrders], ['Average order', (c) => c.averageOrderValue],
    ['Lifetime value', (c) => c.lifetimeValue], ['Segment', (c) => c.segment], ['Main channel', (c) => c.primaryChannel], ['Last order', (c) => c.lastOrderDate],
  ], await customers.exportCustomers(req.query))));
router.use('/customer-insights', insights);

module.exports = router;
