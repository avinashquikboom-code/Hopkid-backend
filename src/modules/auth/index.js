const express = require('express');
const authRoutes = require('./auth.routes');
const { moduleErrorHandler } = require('../../common/middleware/errorHandler');

const createAuthRouter = () => {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ success: true, domain: 'AUTH', status: 'UP' }));
  router.use('/', authRoutes);
  router.use(moduleErrorHandler('AUTH'));
  return router;
};

module.exports = { createAuthRouter };
