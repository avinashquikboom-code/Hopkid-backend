const express = require('express');
const { authenticate } = require('../auth/authorization/authorize.middleware');
const { moduleErrorHandler } = require('../../common/middleware/errorHandler');

const subRouter = (subDomain) => {
  const r = express.Router();
  r.use(authenticate);
  r.get('/', (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', module: subDomain, items: [] }));
  return r;
};

const createDeliveryAgentRouter = () => {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ success: true, domain: 'DELIVERY_AGENT', status: 'UP' }));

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
