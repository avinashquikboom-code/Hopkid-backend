/** Public pages of the online store. */
const express = require('express');
const { crm } = require('../../database');
const { ok, okPage, created, handle } = require('../../common/http/respond');
const { f, parseFields } = require('../../common/validators/fields');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { authenticateCustomer } = require('../auth/authenticate');
const catalog = require('../catalog/catalog.service');
const sizeGuides = require('../catalog/sizeGuides.service');
const reviews = require('../reviews/review.service');
const { listPublic: listBanners } = require('../marketing/banner.service');
const { shippingOptions } = require('../settings/shipping.service');
const { listMethods, toMethod } = require('../settings/payment.service');
const { getSettings } = require('../settings/store.service');

const router = express.Router();

router.get('/home', handle(async (req, res) => {
  const [home, banners] = await Promise.all([catalog.home(req.query.channel), listBanners(req.query)]);
  return ok(res, { banners, ...home });
}));
router.get('/products', handle(async (req, res) => okPage(res, await catalog.listProducts(req.query))));
router.get('/products/:idOrSlug', handle(async (req, res) => ok(res, await catalog.getProduct(req.params.idOrSlug, req.query.channel))));
router.get('/products/:idOrSlug/size-guide', handle(async (req, res) => ok(res, await sizeGuides.getForProduct(req.params.idOrSlug))));
router.get('/size-guides/product/:productId', handle(async (req, res) => ok(res, await sizeGuides.getForProduct(req.params.productId))));
router.get('/products/:idOrSlug/reviews', handle(async (req, res) => {
  const product = await catalog.findVisibleProduct(req.params.idOrSlug, req.query.channel);
  const { data, meta } = await reviews.listApproved(product.id, req.query);
  return ok(res, data, { meta });
}));
router.post('/products/:idOrSlug/reviews', authenticateCustomer, handle(async (req, res) => {
  const product = await catalog.findVisibleProduct(req.params.idOrSlug, req.query.channel);
  return created(res, await reviews.submit(product, req.customer, req.body), 'Thank you. Your review will show once it is approved.');
}));
router.get('/categories', handle(async (req, res) => ok(res, await catalog.listCategories(req.query.channel))));
router.get('/brands', handle(async (req, res) => ok(res, await catalog.listBrands(req.query.channel))));
router.get('/banners', handle(async (req, res) => ok(res, await listBanners(req.query))));

router.get('/shipping-options', handle(async (req, res) => {
  const query = parseFields(req.query, { cartValue: f.number({ min: 0, default: 0 }), pincode: f.string({ max: 10 }), city: f.string({ max: 100 }), state: f.string({ max: 100 }) });
  return ok(res, await shippingOptions(query));
}));
router.get('/payment-methods', handle(async (_req, res) => ok(res, (await listMethods({ isEnabled: true })).map(toMethod))));

router.get('/settings', handle(async (_req, res) => {
  const s = await getSettings('general');
  const contact = s.displayContactInfo
    ? { email: s.businessEmail, phone: s.businessPhone, addressLine1: s.addressLine1, addressLine2: s.addressLine2, city: s.city, state: s.state, pincode: s.pincode }
    : null;
  return ok(res, {
    storeName: s.storeName, description: s.description, logoUrl: s.logoUrl, faviconUrl: s.faviconUrl, currency: s.currency, currencySymbol: s.currencySymbol,
    maintenanceMode: s.maintenanceMode, allowCustomerRegistration: s.allowCustomerRegistration, contact,
  });
}));

router.post('/newsletter', rateLimit({ max: 20 }), handle(async (req, res) => {
  const { email } = parseFields(req.body, { email: f.email({ required: true }) });
  await crm.newsletterSubscriber.upsert({ where: { email }, create: { email }, update: {} });
  return ok(res, null, { message: 'Thank you for subscribing.' });
}));

module.exports = router;
