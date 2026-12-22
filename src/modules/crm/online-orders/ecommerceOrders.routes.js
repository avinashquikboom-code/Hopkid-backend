/** Online orders in the short form that the CRM's ecommerce page lists. */
const express = require('express');
const { handle } = require('../../../common/http/respond');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const orders = require('../../orders/onlineOrder.service');

const router = express.Router();
router.use(authenticateCrm);

const toRow = (o) => ({
  ...o,
  order_date: o.createdAt.toISOString().slice(0, 10),
  customer_phone: o.customer_mobile,
  total_amount: o.grand_total,
  fulfillment_status: o.order_status,
});

router.get('/orders', requireCrmPermission('pos', 'canView'), handle(async (req, res) => {
  const data = await orders.listOnlineOrders({ query: { limit: 100, ...req.query }, user: req.crmUser });
  return res.json({ ...data, items: data.items.map(toRow) });
}));

const updateStatus = handle(async (req, res) => {
  const { status, fulfillment_status, reason = null } = req.body || {};
  const { order } = await orders.updateOrderStatus(req.params.id, { status: status ?? fulfillment_status, reason }, { actor: req.crmUser, requestId: req.requestId });
  await recordCrmAudit({ req, action: 'STATUS_CHANGE', module: 'Online Orders', entityType: 'OnlineOrder', entityId: order.id, description: `Updated online order ${order.order_no} to ${order.order_status}` });
  return res.json({ item: toRow(order) });
});
router.patch('/orders/:id/status', requireCrmPermission('pos', 'canEdit'), updateStatus);
router.put('/orders/:id/status', requireCrmPermission('pos', 'canEdit'), updateStatus);

module.exports = router;
