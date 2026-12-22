const express = require('express');
const { ok, handle } = require('../../common/http/respond');
const { f, idOf } = require('../../common/validators/fields');
const { authenticateCustomer } = require('../auth/authenticate');
const cart = require('./cart.service');

const cartRouter = express.Router();
cartRouter.use(authenticateCustomer);
cartRouter.get('/', handle(async (req, res) => ok(res, await cart.getCart(req.customer.id))));
cartRouter.delete('/', handle(async (req, res) => {
  await cart.clearCart(req.customer.id);
  return ok(res, await cart.getCart(req.customer.id), { message: 'Cart cleared' });
}));
cartRouter.post('/merge', handle(async (req, res) => ok(res, await cart.mergeCart(req.customer.id, req.body?.items))));
cartRouter.post('/items', handle(async (req, res) => ok(res, await cart.addItem(req.customer.id, req.body))));
cartRouter.patch('/items/:id', handle(async (req, res) => ok(res, await cart.updateItem(req.customer.id, idOf(req.params.id, 'cart item'), req.body))));
cartRouter.delete('/items/:id', handle(async (req, res) => ok(res, await cart.removeItem(req.customer.id, idOf(req.params.id, 'cart item')))));

const wishlistRouter = express.Router();
wishlistRouter.use(authenticateCustomer);
wishlistRouter.get('/', handle(async (req, res) => ok(res, await cart.getWishlist(req.customer.id))));
wishlistRouter.post('/merge', handle(async (req, res) => {
  const ids = f.list({ max: 200 }).convert(req.body?.productIds ?? [], 'productIds').map((id) => idOf(id, 'product ID'));
  return ok(res, ids.length ? await cart.addToWishlist(req.customer.id, ids) : await cart.getWishlist(req.customer.id));
}));
wishlistRouter.post('/:productId', handle(async (req, res) => ok(res, await cart.addToWishlist(req.customer.id, [idOf(req.params.productId, 'product ID')]))));
wishlistRouter.delete('/:productId', handle(async (req, res) => ok(res, await cart.removeFromWishlist(req.customer.id, idOf(req.params.productId, 'product ID')))));

module.exports = { cartRouter, wishlistRouter };
