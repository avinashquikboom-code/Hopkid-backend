/** Orders that are ready for the courier. Used with a CRM login. */
const express = require('express');
const { handle } = require('../../common/http/respond');
const { forbidden } = require('../../common/http/errors');
const { authenticateCrm } = require('../crm/middleware/crmAuth');
const orders = require('../orders/onlineOrder.service');
const delivery = require('../delivery/delivery.service');

const router = express.Router();
router.get('/health', (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', status: 'UP' }));
router.use(authenticateCrm);
// Shop staff have an account for their own HR pages only.
router.use((req, _res, next) => next(req.crmUser.roleName === 'Employee' ? forbidden('This page is for couriers.') : undefined));

/** Couriers pick up at every store, so their list is not limited to one branch. */
const EVERY_BRANCH = { roleName: 'Super Admin' };

router.get('/orders', handle(async (req, res) => {
  const query = { ...req.query, status: req.query.status || 'READY_FOR_DISPATCH' };
  return res.json({ success: true, ...(await orders.listOnlineOrders({ query, user: EVERY_BRANCH })) });
}));
router.post('/orders/:id/assign', handle(async (req, res) => {
  const { agentId = req.crmUser.id, agentName = req.crmUser.name } = req.body || {};
  return res.json({ success: true, ...(await orders.assignDeliveryAgent(req.params.id, { agentId, agentName }, { actor: req.crmUser, requestId: req.requestId })) });
}));
router.patch('/orders/:id/status', handle(async (req, res) => {
  const { status, reason = null } = req.body || {};
  const actor = { ...req.crmUser, ...EVERY_BRANCH };
  return res.json({ success: true, ...(await orders.updateOrderStatus(req.params.id, { status, reason }, { actor, requestId: req.requestId })) });
}));

router.get('/agents', handle(async (req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listAgents(req.query)) })));
router.get('/assignments', handle(async (req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listOrdersByBucket('assigned', req.query)) })));
router.get('/deliveries', handle(async (req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listOrdersByBucket('history', req.query)) })));
router.get('/tracking', handle(async (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listLiveTracking()) })));
router.get('/proof-of-delivery', handle(async (req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listOrdersByBucket('history', req.query)) })));
router.get('/settlements', handle(async (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', ...(await delivery.listCodSettlements()) })));
router.post('/orders/:id/transition', handle(async (req, res) => {
  return res.json({ success: true, ...(await delivery.transitionDelivery(req.params.id, { ...(req.body || {}), actor: req.crmUser, requestId: req.requestId })) });
}));
router.post('/location', handle(async (req, res) => {
  const { agentId, lat, lng } = req.body || {};
  return res.json({ success: true, ...(await delivery.updateAgentLocation(agentId, { lat, lng })) });
}));

module.exports = router;
