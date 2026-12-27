const express = require('express');
const { handle } = require('../../../common/http/respond');
const { forbidden } = require('../../../common/http/errors');
const { parsePage } = require('../../../common/http/pagination');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');
const dashboard = require('./dashboard.service');
const customerInsight = require('./customerInsight.service');

const router = express.Router();
router.use(authenticateCrm, requireCrmPermission('dashboard', 'canView'));

/** Enforces store-level access on every dashboard request. */
function scopedQuery(req) {
  const user = req.crmUser;
  const requested = Number(req.query.branchId) > 0 ? Number(req.query.branchId) : null;
  if (!isUnrestrictedAdmin(user) && user?.branchId) {
    if (requested && requested !== Number(user.branchId)) {
      throw forbidden('You are not authorized to view dashboard data for another store.');
    }
    return { ...req.query, branchId: String(user.branchId) };
  }
  return req.query;
}

const send = (load) =>
  handle(async (req, res) => {
    const query = scopedQuery(req);
    return res.json({ success: true, ...(await load(query, dashboard.readFilter(query))) });
  });

router.get('/overview', send((query) => dashboard.overview(query)));
router.get('/summary', send((query) => dashboard.overview(query)));
router.get('/analytics', send((query) => dashboard.analytics(query)));
router.get('/sales-trend', send(async (query, filter) => ({ period: dashboard.periodOf(query.period), points: await dashboard.salesTrend(filter, query.period) })));
router.get('/payment-modes', send((_query, filter) => dashboard.paymentModes(filter)));
router.get('/recent-invoices', send((query, filter) => dashboard.recentInvoices(filter, parsePage(query, 10, 100), query)));
router.get('/customer-insight', send((query) => customerInsight.getCustomerInsightSummary(query)));
router.get('/customer-insight/customers', send((query) => customerInsight.getCustomerInsightCustomers(query)));

module.exports = router;
