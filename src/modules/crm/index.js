/** Everything the CRM admin panel calls under /crm. */
const express = require('express');
const { crmPool } = require('../../database');
const { logger } = require('../../common/logging');
const { usersRouter, rolesRouter } = require('./users/users.routes');
const { addMasterRoutes } = require('./masters/masterRoutes');
const { authenticateCrm } = require('./middleware/crmAuth');
const contactsRoutes = require('./contacts/contacts.routes');
const inventoryRoutes = require('./inventory/inventory.routes');
const posRoutes = require('./pos/pos.routes');
const { router: invoicesRouter } = require('./pos/invoices.routes');

const router = express.Router();

router.get('/health', async (_req, res) => {
  const answer = (status, state, database, schemaReady) => res.status(status).json({ success: schemaReady, domain: 'CRM', status: state, database, schemaReady });
  try {
    const { rows } = await crmPool.query(`SELECT to_regclass('public."CrmInventoryLevel"') IS NOT NULL AS ready`);
    return rows[0].ready ? answer(200, 'UP', 'connected', true) : answer(503, 'DEGRADED', 'connected', false);
  } catch (err) {
    logger.error('CRM health check failed', { category: 'HEALTH', errorMessage: err.message });
    return answer(503, 'DOWN', 'disconnected', false);
  }
});

router.use('/auth', require('./auth/auth.routes'));
router.use('/users', usersRouter);
router.use('/roles', rolesRouter);
router.use('/dashboard', require('./dashboard/dashboard.routes'));
router.use('/branches', require('./branches/branch.routes'));
router.use('/masters', require('./masters/masters.routes'));
router.use('/departments', require('./masters/departments.routes'));
router.use('/inventory', inventoryRoutes);
router.use('/products', inventoryRoutes);
router.use('/pos', posRoutes);
router.use('/invoices', invoicesRouter);
router.use('/online-orders', require('./online-orders/onlineOrders.routes'));
router.use('/delivery', require('../delivery/delivery.routes'));
router.use('/ecommerce', require('./online-orders/ecommerceOrders.routes'));
router.use('/employees', require('./employees/employees.routes'));
router.use('/activity-logs', require('./activity-logs/activityLog.routes'));
router.use('/reports', require('./reports/reports.routes'));
router.use('/settings', require('./settings/settings.routes'));
router.use('/vouchers', require('./vouchers/vouchers.routes'));
router.use('/discounts', require('./discounts/discounts.routes'));
router.use('/hr', require('../hr'));
router.use('/accounting', require('./accounting/accounting.routes'));
router.use('/ai', require('./ai-assistant/ai.routes'));
router.use('/audit-compliance', require('./audit/audit.routes'));

const voucherStyles = express.Router();
addMasterRoutes(voucherStyles.use(authenticateCrm), '', { collectionOf: () => 'voucher-styles', permission: 'gift_cards' });
router.use('/voucher-styles', voucherStyles);

// These name their full paths themselves, because each list has more than one address.
router.use('/contacts', contactsRoutes);
router.use(contactsRoutes, require('./purchases/purchases.routes'), require('./stock-transfers/stockTransfers.routes'), require('./payments/payments.routes'), require('./webhooks/webhooks.routes'));

module.exports = router;
