const express = require('express');
const { ok, okPage, handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const orders = require('./orders.service');

const router = express.Router();
const id = (req) => idOf(req.params.id, 'order ID');
router.use(auditChanges('Orders'));

router.get('/', can('orders.view'), handle(async (req, res) => okPage(res, await orders.list(req.query))));
router.get('/branches', can('orders.view'), handle(async (_req, res) => ok(res, await orders.listAssignableBranches())));
router.get('/stats', can('orders.view'), handle(async (req, res) => ok(res, await orders.stats(req.query))));
router.get('/export', can('orders.export'), handle(async (req, res) =>
  sendCsv(res, 'orders', [
    ['Order', (o) => o.orderNumber], ['Date', (o) => o.createdAt], ['Customer', (o) => o.customer.fullName], ['Phone', (o) => o.customer.phone], ['Channel', (o) => o.channel],
    ['Items', (o) => o.items.reduce((sum, i) => sum + i.quantity, 0)], ['Subtotal', (o) => o.subtotal], ['Discount', (o) => o.discountTotal], ['Shipping', (o) => o.shippingTotal], ['Total', (o) => o.grandTotal],
    ['Status', (o) => o.status], ['Payment', (o) => o.payments[0].method], ['Payment status', (o) => o.paymentStatus], ['City', (o) => o.shippingAddress.city], ['PIN code', (o) => o.shippingAddress.postalCode],
  ], await orders.exportRows(req.query))));
router.get('/:id', can('orders.view'), handle(async (req, res) => ok(res, await orders.get(id(req)))));
router.get('/:id/invoice', can('orders.view'), handle(async (req, res) => ok(res, await orders.invoice(id(req)))));
router.patch('/:id/assign-store', can('orders.update'), handle(async (req, res) =>
  ok(res, await orders.assignStore(id(req), req.body, { actor: req.admin, requestId: req.requestId }), { message: 'Order assigned to store' })));
router.patch('/:id/status', can('orders.update'), handle(async (req, res) =>
  ok(res, await orders.updateStatus(id(req), req.body, { actor: req.admin, requestId: req.requestId }))));
router.post('/:id/cancel', can('orders.update'), handle(async (req, res) =>
  ok(res, await orders.cancel(id(req), req.body, { actor: req.admin, requestId: req.requestId }), { message: 'Order cancellation processed' })));

module.exports = router;
