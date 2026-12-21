const express = require('express');
const healthRoutes = require('../modules/health/health.routes');
const { createAuthRouter } = require('../modules/auth');
const { createEcommerceRouter } = require('../modules/ecommerce');
const { createDeliveryAgentRouter } = require('../modules/delivery-agent');
const { createPosRouter } = require('../modules/pos');
const { createCrmRouter } = require('../modules/crm');
const logsRoutes = require('../modules/logs/logs.routes');
const customersRoutes = require('../modules/customers/customers.routes');

const router = express.Router();

router.use('/health', healthRoutes);
router.use('/logs', logsRoutes);
router.use('/auth', createAuthRouter());
router.use('/customers', customersRoutes);
router.use('/ecommerce', createEcommerceRouter());
router.use('/delivery-agent', createDeliveryAgentRouter());
router.use('/pos', createPosRouter());
router.use('/crm', createCrmRouter());

module.exports = router;
