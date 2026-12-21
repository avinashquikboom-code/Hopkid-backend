const express = require('express');
const { authenticate } = require('../auth/authorization/authorize.middleware');
const { moduleErrorHandler } = require('../../common/middleware/errorHandler');
const {
  listOnlineOrders,
  assignDeliveryAgent,
  updateOrderStatus,
} = require('../crm/online-orders/onlineOrders.service');

const subRouter = (subDomain) => {
  const r = express.Router();
  r.use(authenticate);
  r.get('/', (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', module: subDomain, items: [] }));
  return r;
};

const createDeliveryAgentRouter = () => {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', status: 'UP' }));

  router.get('/orders', authenticate, async (req, res, next) => {
    try {
      const status = req.query.status || 'READY_FOR_DISPATCH';
      const data = await listOnlineOrders({ query: { ...req.query, status }, user: { roleName: 'Super Admin' }, enforceBranchIsolation: false });
      return res.json({ success: true, ...data });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/orders/:id/assign', authenticate, async (req, res, next) => {
    try {
      const result = await assignDeliveryAgent(
        req.params.id,
        { agentId: req.body?.agentId ?? req.user?.id, agentName: req.body?.agentName ?? req.user?.name },
        { actor: req.user, requestId: req.requestId }
      );
      return res.json({ success: true, ...result });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/orders/:id/status', authenticate, async (req, res, next) => {
    try {
      const result = await updateOrderStatus(
        req.params.id,
        { status: req.body?.status, reason: req.body?.reason || null },
        { actor: { ...req.user, roleName: 'Super Admin' }, requestId: req.requestId }
      );
      return res.json({ success: true, ...result });
    } catch (err) {
      return next(err);
    }
  });

  router.use('/agents', subRouter('agents'));
  router.use('/assignments', subRouter('assignments'));
  router.use('/deliveries', subRouter('deliveries'));
  router.use('/tracking', subRouter('tracking'));
  router.use('/proof-of-delivery', subRouter('proof-of-delivery'));
  router.use('/settlements', subRouter('settlements'));

  router.use(moduleErrorHandler('DELIVERY_AGENT'));
  return router;
};

module.exports = { createDeliveryAgentRouter };
