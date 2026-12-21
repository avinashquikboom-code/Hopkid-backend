const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const {
  checkOrderStockForBranch,
  listOnlineOrders,
  getOnlineOrderById,
  assignOrderToStore,
  updateOrderStatus,
  assignDeliveryAgent,
} = require('./onlineOrders.service');

const router = express.Router();
router.use(authenticateCrm);

router.get('/', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const data = await listOnlineOrders({ query: req.query, user: req.crmUser, enforceBranchIsolation: false });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const data = await getOnlineOrderById(req.params.id, { user: req.crmUser, enforceBranchIsolation: false });
    if (!data) return res.status(404).json({ success: false, error: 'Online order not found' });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/assignment-history', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const data = await getOnlineOrderById(req.params.id, { user: req.crmUser, enforceBranchIsolation: false });
    if (!data) return res.status(404).json({ success: false, error: 'Online order not found' });
    return res.json({ success: true, items: data.history });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/check-stock', requireCrmPermission('pos', 'canView'), async (req, res, next) => {
  try {
    const data = await getOnlineOrderById(req.params.id, { user: req.crmUser, enforceBranchIsolation: false });
    if (!data) return res.status(404).json({ success: false, error: 'Online order not found' });
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;
    const stock = await checkOrderStockForBranch(crmPool, data.order.items || [], branchId);
    return res.json({ success: true, ...stock });
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id/assign-store', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const result = await assignOrderToStore(
      req.params.id,
      {
        branchId: req.body?.branchId ?? req.body?.branch_id,
        reason: req.body?.reason || null,
        force: Boolean(req.body?.force),
      },
      { actor: req.crmUser, requestId: req.requestId }
    );
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'ASSIGN_STORE',
      module: 'Online Orders',
      entityType: 'OnlineOrder',
      entityId: result.order.id,
      description: `Assigned online order ${result.order.order_no} to ${result.branch.name}`,
      newValues: { assigned_branch_id: result.branch.id, assigned_branch_name: result.branch.name, order_status: result.order.order_status },
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    if (err.details) {
      return res.status(err.statusCode || 409).json({ success: false, error: err.message, ...err.details });
    }
    return next(err);
  }
});

router.patch('/:id/status', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const result = await updateOrderStatus(
      req.params.id,
      { status: req.body?.status, reason: req.body?.reason || null },
      { actor: req.crmUser, requestId: req.requestId, enforceBranchIsolation: false }
    );
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'STATUS_CHANGE',
      module: 'Online Orders',
      entityType: 'OnlineOrder',
      entityId: result.order.id,
      description: `Updated online order ${result.order.order_no} to ${result.order.order_status}`,
      newValues: { order_status: result.order.order_status, reason: req.body?.reason || null },
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/assign-delivery', requireCrmPermission('pos', 'canEdit'), async (req, res, next) => {
  try {
    const result = await assignDeliveryAgent(
      req.params.id,
      { agentId: req.body?.agentId ?? req.body?.agent_id, agentName: req.body?.agentName ?? req.body?.agent_name },
      { actor: req.crmUser, requestId: req.requestId }
    );
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'ASSIGN_DELIVERY',
      module: 'Online Orders',
      entityType: 'OnlineOrder',
      entityId: result.order.id,
      description: `Assigned delivery agent ${result.order.delivery_agent_name} to ${result.order.order_no}`,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
