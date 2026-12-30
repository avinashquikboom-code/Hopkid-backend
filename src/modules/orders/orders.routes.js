/** The signed-in customer's orders. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../common/http/respond');
const { idOf } = require('../../common/validators/fields');
const { authenticateCustomer } = require('../auth/authenticate');
const orders = require('./customerOrder.service');
const returns = require('./return.service');
const razorpayPayments = require('./razorpayPayment.service');
const deliveryService = require('../delivery/delivery.service');

const router = express.Router();
router.use(authenticateCustomer);

router.get('/', handle(async (req, res) => okPage(res, await orders.list(req.customer.id, req.query))));
router.post('/', handle(async (req, res) => {
  const { order, duplicate } = await orders.place(req.customer, req.body, req.requestId);
  return ok(res, order, { status: duplicate ? 200 : 201, message: 'Order placed' });
}));
router.get('/:id', handle(async (req, res) => ok(res, await orders.get(req.customer.id, req.params.id))));
router.get('/:id/tracking', handle(async (req, res) => ok(res, await deliveryService.getCustomerOrderTracking(req.customer.id, req.params.id))));
router.post('/:id/cancel', handle(async (req, res) => ok(res, await orders.cancel(req.customer.id, req.params.id, req.body, req.requestId), { message: 'Order cancellation processed' })));
router.post('/:id/returns', handle(async (req, res) => created(res, await returns.requestReturn(req.customer.id, idOf(req.params.id, 'order ID'), req.body), 'Return requested')));

// Shared Razorpay payment endpoints (Website + Flutter Customer App)
router.post('/:id/razorpay/order', handle(async (req, res) =>
  ok(res, await razorpayPayments.createOrderForOnlineOrder({ customerId: req.customer.id, orderIdOrNo: req.params.id }))
));
router.post('/:id/razorpay/verify', handle(async (req, res) =>
  ok(res, await razorpayPayments.verifyPayment({
    customerId: req.customer.id,
    orderIdOrNo: req.params.id,
    razorpayOrderId: req.body?.razorpayOrderId ?? req.body?.razorpay_order_id,
    razorpayPaymentId: req.body?.razorpayPaymentId ?? req.body?.razorpay_payment_id,
    razorpaySignature: req.body?.razorpaySignature ?? req.body?.razorpay_signature,
    requestId: req.requestId,
  }))
));
router.post('/:id/razorpay/failure', handle(async (req, res) =>
  ok(res, await razorpayPayments.recordFailure({
    customerId: req.customer.id,
    orderIdOrNo: req.params.id,
    razorpayOrderId: req.body?.razorpayOrderId ?? req.body?.razorpay_order_id,
    code: req.body?.code,
    description: req.body?.description ?? req.body?.reason,
  }))
));

module.exports = router;
