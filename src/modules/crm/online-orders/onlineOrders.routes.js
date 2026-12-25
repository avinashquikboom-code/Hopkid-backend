/** Online orders for head office: choosing the store, following the order and the delivery. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const orders = require('../../orders/onlineOrder.service');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('pos', action);

const get = (req) => orders.getOnlineOrderById(req.params.id, { user: req.crmUser });
const context = (req) => ({ actor: req.crmUser, requestId: req.requestId });
const audit = (req, action, order, description, newValues) =>
  recordCrmAudit({ req, action, module: 'Online Orders', entityType: 'OnlineOrder', entityId: order.id, description, newValues });

router.get('/', can('canView'), handle(async (req, res) => res.json({ success: true, ...(await orders.listOnlineOrders({ query: req.query, user: req.crmUser })) })));
router.get('/:id', can('canView'), handle(async (req, res) => res.json({ success: true, ...(await get(req)) })));
router.get('/:id/assignment-history', can('canView'), handle(async (req, res) => res.json({ success: true, items: (await get(req)).history })));
router.get('/:id/check-stock', can('canView'), handle(async (req, res) => {
  const { order } = await get(req);
  return res.json({ success: true, ...(await orders.checkOrderStockForBranch(crm, order, Number(req.query.branchId) || null)) });
}));

router.patch('/:id/assign-store', can('canEdit'), handle(async (req, res) => {
  const { branchId, branch_id, storeId, reason = null, force = false } = req.body || {};
  const result = await orders.assignOrderToStore(req.params.id, { branchId: branchId ?? branch_id ?? storeId, reason, force: Boolean(force) }, context(req));
  await audit(req, 'ASSIGN_STORE', result.order, `Assigned online order ${result.order.order_no} to ${result.branch.name}`, {
    assigned_branch_id: result.branch.id, assigned_branch_name: result.branch.name, order_status: result.order.order_status,
  });
  return res.json({ success: true, ...result });
}));

router.post('/:id/reassign', can('canEdit'), handle(async (req, res) => {
  const { branchId, branch_id, storeId, reason = 'Store reassignment', force = false } = req.body || {};
  const { order: before } = await orders.getOnlineOrderById(req.params.id, { user: req.crmUser });
  const result = await orders.assignOrderToStore(
    req.params.id,
    { branchId: branchId ?? branch_id ?? storeId, reason, force: Boolean(force) },
    context(req)
  );
  await audit(req, 'REASSIGN_STORE', result.order, `Reassigned online order ${result.order.order_no} from ${before.assigned_branch_name || 'Unassigned'} to ${result.branch.name}`, {
    previousStoreId: before.assigned_branch_id,
    assignedStoreId: result.branch.id,
    assigned_branch_name: result.branch.name,
    acceptanceStatus: 'PENDING',
    reason,
  });
  return res.json({
    success: true,
    message: 'Order reassigned successfully',
    data: {
      orderId: result.order.id,
      orderNo: result.order.order_no,
      previousStoreId: before.assigned_branch_id,
      assignedStoreId: result.branch.id,
      assignedStoreName: result.branch.name,
      acceptanceStatus: 'PENDING',
    },
    ...result,
  });
}));

router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const { status, reason = null } = req.body || {};
  const result = await orders.updateOrderStatus(req.params.id, { status, reason }, context(req));
  await audit(req, 'STATUS_CHANGE', result.order, `Updated online order ${result.order.order_no} to ${result.order.order_status}`, { order_status: result.order.order_status, reason });
  return res.json({ success: true, ...result });
}));

router.post('/:id/cancel', can('canEdit'), handle(async (req, res) => {
  const { items = null, reason = null } = req.body || {};
  const result = await orders.cancelOrder(req.params.id, { items, reason }, context(req));
  await audit(
    req,
    result.partial ? 'PARTIAL_CANCEL_ORDER' : 'CANCEL_ORDER',
    result.order,
    `${result.partial ? 'Partially cancelled' : 'Cancelled'} online order ${result.order.order_no} (restored ${result.restored?.length || 0} variant(s))`,
    { order_status: result.order.order_status, reason, restored: result.restored, branchId: result.branchId }
  );
  return res.json({ success: true, ...result });
}));

router.post('/:id/assign-delivery', can('canEdit'), handle(async (req, res) => {
  const { agentId, agent_id, agentName, agent_name } = req.body || {};
  const result = await orders.assignDeliveryAgent(req.params.id, { agentId: agentId ?? agent_id, agentName: agentName ?? agent_name }, context(req));
  await audit(req, 'ASSIGN_DELIVERY', result.order, `Assigned delivery agent ${result.order.delivery_agent_name} to ${result.order.order_no}`);
  return res.json({ success: true, ...result });
}));

module.exports = router;
