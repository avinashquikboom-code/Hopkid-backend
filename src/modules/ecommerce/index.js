const express = require('express');
const { crmPool } = require('../../common/services/db.service');
const { moduleErrorHandler } = require('../../common/middleware/errorHandler');
const productsRoutes = require('./products/products.routes');
const ordersRoutes = require('./orders/orders.routes');

const masterListRouter = (collection) => {
  const r = express.Router();
  r.get('/', async (_req, res, next) => {
    try {
      const rows = await crmPool.query(
        `SELECT id, code, name, data, active FROM "CrmMasterRecord" WHERE collection = $1 AND active = 1 ORDER BY id DESC`,
        [collection]
      );
      return res.json({ success: true, items: rows.rows });
    } catch (err) {
      return next(err);
    }
  });
  return r;
};

const placeholderRouter = (subDomain) => {
  const r = express.Router();
  r.get('/', (_req, res) => res.json({ success: true, domain: 'ECOMMERCE', module: subDomain, items: [] }));
  return r;
};

const createEcommerceRouter = () => {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ success: true, domain: 'ECOMMERCE', status: 'UP' }));

  router.use('/products', productsRoutes);
  router.use('/categories', masterListRouter('categories'));
  router.use('/brands', masterListRouter('brands'));
  router.use('/customers', placeholderRouter('customers'));
  router.use('/cart', placeholderRouter('cart'));
  router.use('/wishlist', placeholderRouter('wishlist'));
  router.use('/orders', ordersRoutes);
  router.use('/payments', placeholderRouter('payments'));
  router.use('/coupons', masterListRouter('coupons'));
  router.use('/reviews', placeholderRouter('reviews'));
  router.use('/shipping', placeholderRouter('shipping'));
  router.use('/returns', placeholderRouter('returns'));

  router.use(moduleErrorHandler('ECOMMERCE'));
  return router;
};

module.exports = { createEcommerceRouter };
