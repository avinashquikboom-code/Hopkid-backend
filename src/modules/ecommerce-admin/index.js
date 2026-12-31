/** Everything the ecommerce admin panel calls under /admin. Each route checks its own permission. */
const express = require('express');
const { okPage, handle } = require('../../common/http/respond');
const { authenticateAdmin, requirePermission } = require('../auth/authenticate');
const banners = require('../marketing/banner.service');
const { categoriesRouter, brandsRouter } = require('./catalog/taxonomy.routes');
const { returnsRouter, refundsRouter, reviewsRouter } = require('./orders/returns.routes');
const { usersRouter, rolesRouter, permissionsRouter } = require('./users/users.routes');
const auditRoutes = require('./audit/audit.routes');

const router = express.Router();
router.use(authenticateAdmin);

router.use('/products', require('./catalog/products.routes'));
router.use('/categories', categoriesRouter);
router.use('/brands', brandsRouter);
router.use('/size-guides', require('./catalog/sizeGuides.routes'));
router.use('/inventory', require('./inventory/inventory.routes'));
router.use('/customers', require('./customers/customers.routes'));
router.use('/returns', returnsRouter);
router.use('/refunds', refundsRouter);
router.use('/product-reviews', reviewsRouter);
router.use('/marketing', require('./marketing/marketing.routes'));
router.use('/store-settings', require('./settings/settings.routes'));
router.use('/audit-logs', auditRoutes);
router.use('/ai', require('./ai/ai.routes'));

// The panel calls these under /admin/ecommerce.
const ecommerce = express.Router();
ecommerce.use('/dashboard', require('./dashboard/dashboard.routes'));
ecommerce.use('/orders', require('./orders/orders.routes'));
ecommerce.use('/categories', categoriesRouter);
ecommerce.get('/banners', requirePermission('marketing.view', 'dashboard.view'), handle(async (req, res) => okPage(res, await banners.listAdmin(req.query))));
ecommerce.use('/users', usersRouter);
ecommerce.use('/roles', rolesRouter);
ecommerce.use('/permissions', permissionsRouter);
ecommerce.use('/me', require('./profile/profile.routes'));
ecommerce.use('/integrations', require('./integrations/integrations.routes'));
ecommerce.use('/audit-logs', auditRoutes);
ecommerce.use('/data-reset', require('./data-reset/dataReset.routes'));
router.use('/ecommerce', ecommerce);

module.exports = router;
