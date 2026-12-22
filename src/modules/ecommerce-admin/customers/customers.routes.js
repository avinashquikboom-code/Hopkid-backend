const express = require('express');
const { ok, okPage, handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const customers = require('./customers.service');

const router = express.Router();
const view = requirePermission('customers.view');
const update = requirePermission('customers.update');
const id = (req) => idOf(req.params.id, 'customer ID');
router.use(auditChanges('Customers'));

router.get('/', view, handle(async (req, res) => okPage(res, await customers.list(req.query))));
router.get('/stats', view, handle(async (_req, res) => ok(res, await customers.stats())));
router.get('/export', view, handle(async (req, res) =>
  sendCsv(res, 'customers', [
    ['Code', (c) => c.customerCode], ['Name', (c) => c.fullName], ['Phone', (c) => c.phone], ['Email', (c) => c.email], ['Orders', (c) => c.totalOrders], ['Spent', (c) => c.totalSpent],
    ['Loyalty points', (c) => c.loyaltyPoints], ['Last order', (c) => c.lastOrderDate], ['Joined', (c) => c.createdAt], ['Active', (c) => (c.isActive ? 'Yes' : 'No')],
  ], await customers.exportRows(req.query))));

router.get('/:id', view, handle(async (req, res) => ok(res, await customers.get(id(req)))));
router.put('/:id', update, handle(async (req, res) => ok(res, await customers.update(id(req), req.body))));
router.patch('/:id/status', update, handle(async (req, res) => ok(res, await customers.setStatus(id(req), req.body))));
router.get('/:id/addresses', view, handle(async (req, res) => ok(res, await customers.addresses(id(req)))));
router.get('/:id/orders', view, handle(async (req, res) => okPage(res, await customers.orders(id(req), req.query))));
router.get('/:id/purchase-history', view, handle(async (req, res) => ok(res, await customers.purchaseHistory(id(req)))));
router.get('/:id/loyalty', view, handle(async (req, res) => ok(res, await customers.loyaltySummary(id(req)))));
router.get('/:id/loyalty/transactions', view, handle(async (req, res) => okPage(res, await customers.loyaltyTransactions(id(req), req.query))));
router.get('/:id/activity', view, handle(async (req, res) => ok(res, await customers.activity(id(req)))));

module.exports = router;
