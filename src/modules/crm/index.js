const express = require('express');
const authRoutes = require('./auth/auth.routes');
const { usersRouter, rolesRouter } = require('./users/users.routes');
const dashboardRoutes = require('./dashboard/dashboard.routes');
const branchesRoutes = require('./branches/branch.routes');
const mastersRoutes = require('./masters/masters.routes');
const barcodeRoutes = require('./barcode/barcode.routes');
const productsRoutes = require('./products/products.routes');
const contactsRoutes = require('./contacts/contacts.routes');
const posRoutes = require('./pos/pos.routes');
const employeesRoutes = require('./employees/employees.routes');
const activityLogRoutes = require('./activity-logs/activityLog.routes');
const operationsRoutes = require('./operations/operations.routes');
const onlineOrdersRoutes = require('./online-orders/onlineOrders.routes');

const createCrmRouter = () => {
  const router = express.Router();

  router.get('/health', (_req, res) => res.json({ success: true, domain: 'CRM', status: 'UP' }));

  router.use('/auth', authRoutes);
  router.use('/users', usersRouter);
  router.use('/roles', rolesRouter);
  router.use('/dashboard', dashboardRoutes);
  router.use('/branches', branchesRoutes);
  router.use('/masters', mastersRoutes);
  router.use('/inventory', barcodeRoutes);
  router.use('/inventory', productsRoutes);
  router.use('/products', productsRoutes);
  router.use('/contacts', contactsRoutes);
  router.use('/', contactsRoutes);
  router.use('/pos', posRoutes);
  router.use('/online-orders', onlineOrdersRoutes);
  router.use('/employees', employeesRoutes);
  router.use('/activity-logs', activityLogRoutes);
  router.use('/', operationsRoutes);

  router.use((_req, res) => {
    return res.status(404).json({
      success: false,
      error: 'CRM API route not found',
    });
  });

  router.use((err, req, res, _next) => {
    const status = err.statusCode || 500;
    if (status >= 500) {
      console.error(
        JSON.stringify({
          level: 'error',
          domain: 'CRM',
          requestId: req?.requestId || req?.headers?.['x-request-id'] || null,
          method: req?.method,
          endpoint: req?.originalUrl,
          errorName: err?.name || 'Error',
          code: err?.code || null,
          message: err?.message,
          ...(process.env.NODE_ENV !== 'production' ? { stack: err?.stack } : {}),
        })
      );
      return res.status(status).json({
        success: false,
        error: 'Something went wrong on the server. Please try again later.',
      });
    }
    return res.status(status).json({
      success: false,
      error: err.message || 'Request failed',
    });
  });

  return router;
};

module.exports = { createCrmRouter };
