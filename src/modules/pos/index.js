const express = require('express');
const crmPosRoutes = require('../crm/pos/pos.routes');
const { crmPool } = require('../../common/services/db.service');
const { authenticate } = require('../auth/authorization/authorize.middleware');
const { moduleErrorHandler } = require('../../common/middleware/errorHandler');

const createPosRouter = () => {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ success: true, domain: 'POS', status: 'UP' }));

  // Reuse canonical POS routes & expose domain submodules
  router.use('/', crmPosRoutes);
  router.use('/billing', crmPosRoutes);

  router.get('/invoices', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmInvoice" ORDER BY id DESC LIMIT 100`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/payments', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmPayment" ORDER BY id DESC LIMIT 100`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/returns', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'exchanges' ORDER BY id DESC`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/cash-management', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmCashControlLog" ORDER BY id DESC LIMIT 100`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/loyalty', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE collection = 'loyalty-rules' ORDER BY id DESC`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/shifts', authenticate, async (_req, res, next) => {
    try {
      const r = await crmPool.query(`SELECT * FROM "CrmPosRegister" ORDER BY id DESC LIMIT 50`);
      return res.json({ success: true, items: r.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.use(moduleErrorHandler('POS'));
  return router;
};

module.exports = { createPosRouter };
