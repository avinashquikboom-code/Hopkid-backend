const express = require('express');
const { authenticate } = require('../../auth/authorization/authorize.middleware');
const {
  createOnlineOrder,
  listOnlineOrders,
  getOnlineOrderById,
} = require('../../crm/online-orders/onlineOrders.service');

const router = express.Router();
router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const data = await listOnlineOrders({ query: req.query, user: req.user, enforceBranchIsolation: false });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const result = await createOnlineOrder(req.body || {}, { actor: req.user, requestId: req.requestId });
    return res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const data = await getOnlineOrderById(req.params.id, { user: req.user, enforceBranchIsolation: false });
    if (!data) return res.status(404).json({ success: false, error: 'Order not found' });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
