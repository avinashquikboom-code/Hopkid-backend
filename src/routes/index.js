/** All addresses under /api/v1. */
const express = require('express');
const { ok, handle } = require('../common/http/respond');
const { listBrands } = require('../modules/catalog/catalog.service');
const { cartRouter, wishlistRouter } = require('../modules/cart/cart.routes');
const { ecommerceRouter, giftVoucherRouter } = require('../modules/ecommerce');

const router = express.Router();

router.use('/health', require('../modules/health/health.routes'));
router.use('/logs', require('../modules/logs/logs.routes'));
router.use('/auth', require('../modules/auth/auth.routes'));
router.use('/files', require('../modules/files/files.routes'));

// Website and customer app
router.use('/storefront', require('../modules/storefront/storefront.routes'));
router.use('/customers', require('../modules/customers/customers.routes'));
router.use('/cart', cartRouter);
router.use('/wishlist', wishlistRouter);
router.use('/orders', require('../modules/orders/orders.routes'));
router.post('/webhooks/razorpay', handle(async (req, res) => {
  const razorpayPayments = require('../modules/orders/razorpayPayment.service');
  return ok(res, await razorpayPayments.handleWebhook({
    rawBody: req.rawBody || req.body,
    signature: req.headers['x-razorpay-signature'],
  }));
}));
router.use('/marketing', require('../modules/marketing/marketing.routes'));
router.use('/hopkid/coupons', giftVoucherRouter);
router.get('/brands', handle(async (_req, res) => ok(res, await listBrands())));

// Ecommerce admin
router.use('/ecommerce', ecommerceRouter);
router.use('/reports', require('../modules/reports/reports.routes'));
router.use('/admin', require('../modules/ecommerce-admin'));

// Stores, till and delivery
router.use('/crm', require('../modules/crm'));
router.use('/pos', require('../modules/pos'));
router.use('/delivery-agent', require('../modules/delivery-agent'));
router.use('/delivery', require('../modules/delivery/deliveryApp.routes'));
router.use('/partner', require('../modules/delivery/deliveryApp.routes'));

module.exports = router;
