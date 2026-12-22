/** Online coupons: customers list and check them, admins manage them. */
const express = require('express');
const { crm } = require('../../database');
const { ok, okPage, created, handle } = require('../../common/http/respond');
const { badRequest } = require('../../common/http/errors');
const { f, idOf } = require('../../common/validators/fields');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { authenticateAdmin, optionalCustomer, requirePermission } = require('../auth/authenticate');
const coupons = require('../coupons/coupon.service');

const router = express.Router();
const admin = (permission) => [authenticateAdmin, requirePermission(permission)];
const [view, manage] = [admin('coupons.view'), admin('coupons.manage')];

const couponId = (req) => idOf(req.params.id, 'coupon ID');

/** ?scope=admin asks for the admin table. Everyone else gets the offers that can be used now. */
router.get('/', (req, res, next) => (req.query.scope === 'admin' ? next() : next('route')), view, handle(async (req, res) => okPage(res, await coupons.listAdmin(req.query))));
router.get('/', handle(async (req, res) => ok(res, await coupons.listPublic(req.query.channel))));

/** Prices come from the catalogue. The ones the client sends are ignored. */
async function cartLines(items) {
  const list = f.list({ max: 100 }).convert(items ?? [], 'cartItems');
  if (!list.length) throw badRequest('Your cart is empty.');
  const productIds = list.map((it) => idOf(it?.productId, 'product ID'));
  const products = await crm.crmProduct.findMany({ where: { id: { in: productIds } }, include: { variants: true } });
  const byId = new Map(products.map((p) => [p.id, p]));
  return list.flatMap((it, i) => {
    const product = byId.get(productIds[i]);
    if (!product) return [];
    const quantity = f.int({ min: 1, max: 999 }).convert(it.quantity ?? 1, 'quantity');
    // Variants of one product can have different prices. The sent price picks the matching one.
    const variant = product.variants.find((v) => String(v.id) === String(it.variantId)) || product.variants.find((v) => v.selling_price === Number(it.unitPrice));
    const unitPrice = variant?.selling_price ?? product.selling_price;
    return [{ categoryId: product.category_id, brandId: product.brand_id, quantity, unitPrice, lineTotal: unitPrice * quantity }];
  });
}

router.post('/validate', rateLimit({ max: 60 }), optionalCustomer, handle(async (req, res) => {
  const result = await coupons.evaluate({
    code: req.body?.code, lines: await cartLines(req.body?.cartItems), customerId: req.customer?.id, channel: req.body?.channel,
  });
  return ok(res, { discountTotal: result.discountTotal, freeShipping: result.freeShipping, appliedOffer: coupons.toPublic(result.coupon) });
}));

router.get('/stats', view, handle(async (_req, res) => ok(res, await coupons.stats())));
router.post('/', manage, handle(async (req, res) => created(res, await coupons.create(req.body))));
router.get('/:id', view, handle(async (req, res) => ok(res, coupons.toAdmin(await coupons.getCoupon(couponId(req))))));
router.put('/:id', manage, handle(async (req, res) => ok(res, await coupons.update(couponId(req), req.body))));
router.patch('/:id/status', manage, handle(async (req, res) => ok(res, await coupons.setStatus(couponId(req), req.body || {}))));
router.post('/:id/duplicate', manage, handle(async (req, res) => created(res, await coupons.duplicate(couponId(req)))));
router.delete('/:id', manage, handle(async (req, res) => ok(res, null, { message: await coupons.remove(couponId(req)) })));
router.get('/:id/analytics', view, handle(async (req, res) => ok(res, await coupons.analytics(couponId(req)))));
router.get('/:id/redemptions', view, handle(async (req, res) => okPage(res, await coupons.redemptions(couponId(req), req.query))));

module.exports = router;
