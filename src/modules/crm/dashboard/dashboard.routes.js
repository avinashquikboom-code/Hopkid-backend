const express = require('express');
const { handle } = require('../../../common/http/respond');
const { parsePage } = require('../../../common/http/pagination');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const dashboard = require('./dashboard.service');

const router = express.Router();
router.use(authenticateCrm, requireCrmPermission('dashboard', 'canView'));

const send = (load) => handle(async (req, res) => res.json({ success: true, ...(await load(req.query, dashboard.readFilter(req.query))) }));

router.get('/overview', send((query) => dashboard.overview(query)));
router.get('/summary', send((query) => dashboard.overview(query)));
router.get('/analytics', send((query) => dashboard.analytics(query)));
router.get('/sales-trend', send(async (query, filter) => ({ period: dashboard.periodOf(query.period), points: await dashboard.salesTrend(filter, query.period) })));
router.get('/payment-modes', send((_query, filter) => dashboard.paymentModes(filter)));
router.get('/recent-invoices', send((query, filter) => dashboard.recentInvoices(filter, parsePage(query, 10, 50))));

module.exports = router;
