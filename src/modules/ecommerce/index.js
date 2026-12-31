/** Everything under /ecommerce. The storefront's own pages are under /storefront. */
const express = require('express');
const { crm } = require('../../database');
const { ok, handle } = require('../../common/http/respond');
const { findPage } = require('../../common/http/pagination');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { authenticateCrm, requireCrmPermission } = require('../crm/middleware/crmAuth');
const { cartRouter, wishlistRouter } = require('../cart/cart.routes');
const orders = require('../orders/onlineOrder.service');
const giftVouchers = require('../coupons/giftVoucher.service');
const couponsRoutes = require('./coupons.routes');
const bannersRoutes = require('./banners.routes');
const pushDevicesRoutes = require('./pushDevices.routes');

const router = express.Router();
router.get('/health', (_req, res) => res.json({ success: true, domain: 'ECOMMERCE', status: 'UP' }));

/** Older clients read the stored columns under `items`. New ones use /storefront/products. */
router.get('/products', handle(async (req, res) => {
  const search = String(req.query.search || '').trim();
  const contains = { contains: search, mode: 'insensitive' };
  const { rows, meta } = await findPage(crm.crmProduct, req.query, {
    where: { active: 1, status: 'ACTIVE', website_visible: true, ...(search ? { OR: [{ name: contains }, { sku: contains }] } : {}) },
    orderBy: { id: 'desc' },
    omit: { purchase_price: true, commission_percent: true },
  });
  return res.json({ success: true, items: rows, pagination: meta });
}));
for (const collection of ['categories', 'brands']) {
  router.get(`/${collection}`, handle(async (_req, res) => {
    const items = await crm.crmMasterRecord.findMany({ where: { collection, active: 1 }, orderBy: { id: 'desc' }, omit: { createdAt: true, updatedAt: true, collection: true } });
    return res.json({ success: true, items });
  }));
}

router.use('/coupons', couponsRoutes);
router.use('/banners', bannersRoutes);
router.use('/cart', cartRouter);
router.use('/wishlist', wishlistRouter);
router.use('/push-devices', pushDevicesRoutes);

// Staff entering orders for customers. Customers use /orders.
const staffOrders = express.Router();
staffOrders.use(authenticateCrm);
staffOrders.get('/', requireCrmPermission('pos', 'canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await orders.listOnlineOrders({ query: req.query, user: req.crmUser })) })));
staffOrders.post('/', requireCrmPermission('pos', 'canCreate'), handle(async (req, res) => {
  const result = await orders.createOnlineOrder(req.body || {}, { actor: req.crmUser, requestId: req.requestId });
  return res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
}));
staffOrders.get('/:id', requireCrmPermission('pos', 'canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await orders.getOnlineOrderById(req.params.id, { user: req.crmUser })) })));
router.use('/orders', staffOrders);

/** Gift vouchers on the website (/hopkid/coupons). Limited, so codes can't be guessed. */
const giftVoucherRouter = express.Router();
giftVoucherRouter.use(rateLimit({ max: 20 }));
giftVoucherRouter.post('/verify', handle(async (req, res) => ok(res, await giftVouchers.verify(req.body))));
giftVoucherRouter.post('/cash-reward/request', handle(async (req, res) =>
  ok(res, await giftVouchers.requestCash(req.body), { status: 201, message: 'Request received. Our team will contact you.' })));

module.exports = { ecommerceRouter: router, giftVoucherRouter };
