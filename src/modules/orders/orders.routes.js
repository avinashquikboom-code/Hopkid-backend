/** The signed-in customer's orders. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../common/http/respond');
const { idOf } = require('../../common/validators/fields');
const { authenticateCustomer } = require('../auth/authenticate');
const orders = require('./customerOrder.service');
const returns = require('./return.service');

const router = express.Router();
router.use(authenticateCustomer);

router.get('/', handle(async (req, res) => okPage(res, await orders.list(req.customer.id, req.query))));
router.post('/', handle(async (req, res) => {
  const { order, duplicate } = await orders.place(req.customer, req.body, req.requestId);
  return ok(res, order, { status: duplicate ? 200 : 201, message: 'Order placed' });
}));
router.get('/:id', handle(async (req, res) => ok(res, await orders.get(req.customer.id, req.params.id))));
router.post('/:id/cancel', handle(async (req, res) => ok(res, await orders.cancel(req.customer.id, req.params.id, req.body, req.requestId), { message: 'Order cancellation processed' })));
router.post('/:id/returns', handle(async (req, res) => created(res, await returns.requestReturn(req.customer.id, idOf(req.params.id, 'order ID'), req.body), 'Return requested')));

module.exports = router;
