/** Cart and wishlist of a signed-in customer. */
const { crm } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { f, parseFields, idOf } = require('../../common/validators/fields');

const MAX_QUANTITY = 99;
const MAX_LINES = 100;
const quantity = f.int({ min: 1, max: MAX_QUANTITY, default: 1 });

const WITH_VARIANT = {
  variant: { include: { product: { include: { images: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } } } } },
};

const isBuyable = (v) => v.active === 1 && v.product.active === 1 && v.product.status === 'ACTIVE';
const limitOf = (v) => (v.product.track_inventory && !v.product.allow_backorders ? Math.min(MAX_QUANTITY, Math.max(0, v.stock_qty)) : MAX_QUANTITY);

const toLine = (item) => {
  const { variant } = item;
  return {
    id: String(item.id),
    variantId: String(item.variant_id),
    quantity: item.quantity,
    isAvailable: isBuyable(variant) && limitOf(variant) >= item.quantity,
    variant: {
      id: String(variant.id),
      sku: variant.item_code,
      title: [variant.size_name, variant.color_name].filter(Boolean).join(' / ') || null,
      size: variant.size_name,
      color: variant.color_name,
      sellingPrice: variant.selling_price,
      mrp: variant.mrp,
      stockQty: Math.max(0, variant.stock_qty),
      product: { id: String(variant.product_id), slug: variant.product.slug, name: variant.product.name, images: variant.product.images.map((i) => i.url) },
    },
  };
};

async function getCart(customerId) {
  const rows = await crm.customerCartItem.findMany({ where: { customer_id: customerId }, include: WITH_VARIANT, orderBy: { id: 'asc' } });
  const items = rows.map(toLine);
  return {
    items,
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal: Math.round(items.reduce((sum, i) => sum + i.quantity * i.variant.sellingPrice, 0) * 100) / 100,
  };
}

async function findVariant(variantId) {
  const variant = await crm.crmVariant.findUnique({ where: { id: variantId }, include: { product: true } });
  if (!variant || !isBuyable(variant)) throw notFound('This product is no longer available.');
  return variant;
}

function assertInStock(variant, wanted) {
  const limit = limitOf(variant);
  if (wanted > limit) throw conflict(limit ? `Only ${limit} left in stock.` : 'This product is out of stock.', { code: 'INSUFFICIENT_STOCK' });
}

const saveLine = (customerId, variantId, qty) =>
  crm.customerCartItem.upsert({
    where: { customer_id_variant_id: { customer_id: customerId, variant_id: variantId } },
    create: { customer_id: customerId, variant_id: variantId, quantity: qty },
    update: { quantity: qty },
  });

async function addItem(customerId, body) {
  const variant = await findVariant(idOf(body?.variantId, 'product variant'));
  const { quantity: add } = parseFields(body, { quantity });
  const existing = await crm.customerCartItem.findUnique({ where: { customer_id_variant_id: { customer_id: customerId, variant_id: variant.id } } });
  if (!existing && (await crm.customerCartItem.count({ where: { customer_id: customerId } })) >= MAX_LINES) throw badRequest('Your cart is full.');
  const total = (existing?.quantity || 0) + add;
  assertInStock(variant, total);
  await saveLine(customerId, variant.id, total);
  return getCart(customerId);
}

async function findLine(customerId, id) {
  const line = await crm.customerCartItem.findFirst({ where: { id, customer_id: customerId }, include: { variant: { include: { product: true } } } });
  if (!line) throw notFound('This item is not in your cart.');
  return line;
}

async function updateItem(customerId, id, body) {
  const line = await findLine(customerId, id);
  const wanted = parseFields(body, { quantity: f.int({ required: true, min: 1, max: MAX_QUANTITY }) }).quantity;
  // Lowering the number is always allowed, even when stock ran out in the meantime.
  if (wanted > line.quantity) assertInStock(line.variant, wanted);
  await crm.customerCartItem.update({ where: { id: line.id }, data: { quantity: wanted } });
  return getCart(customerId);
}

async function removeItem(customerId, id) {
  await crm.customerCartItem.deleteMany({ where: { id, customer_id: customerId } });
  return getCart(customerId);
}

const clearCart = (customerId) => crm.customerCartItem.deleteMany({ where: { customer_id: customerId } });

/**
 * Adds the cart a visitor filled before signing in. The larger quantity wins, so sending the
 * same cart twice changes nothing. Items that can't be bought any more are left out.
 */
async function mergeCart(customerId, items) {
  const wanted = new Map();
  for (const item of f.list({ max: MAX_LINES }).convert(items ?? [], 'items')) {
    const id = idOf(item?.variantId, 'product variant');
    wanted.set(id, Math.max(wanted.get(id) || 0, quantity.convert(item.quantity ?? 1, 'quantity')));
  }
  const variants = await crm.crmVariant.findMany({ where: { id: { in: [...wanted.keys()] } }, include: { product: true } });
  const existing = await crm.customerCartItem.findMany({ where: { customer_id: customerId } });
  const have = new Map(existing.map((line) => [line.variant_id, line.quantity]));
  for (const variant of variants.filter(isBuyable)) {
    const qty = Math.min(limitOf(variant), Math.max(wanted.get(variant.id), have.get(variant.id) || 0));
    if (qty > 0) await saveLine(customerId, variant.id, qty);
  }
  return getCart(customerId);
}

async function getWishlist(customerId) {
  const rows = await crm.customerWishlistItem.findMany({ where: { customer_id: customerId }, orderBy: { id: 'desc' } });
  return rows.map((r) => ({ id: String(r.id), productId: String(r.product_id), createdAt: r.createdAt }));
}

async function addToWishlist(customerId, productIds) {
  const ids = [...new Set(productIds)];
  const products = await crm.crmProduct.findMany({ where: { id: { in: ids }, active: 1 }, select: { id: true } });
  if (ids.length === 1 && !products.length) throw notFound('Product not found.');
  await crm.customerWishlistItem.createMany({
    data: products.map((p) => ({ customer_id: customerId, product_id: p.id })),
    skipDuplicates: true,
  });
  return getWishlist(customerId);
}

async function removeFromWishlist(customerId, productId) {
  await crm.customerWishlistItem.deleteMany({ where: { customer_id: customerId, product_id: productId } });
  return getWishlist(customerId);
}

module.exports = {
  getCart, addItem, updateItem, removeItem, clearCart, mergeCart, getWishlist, addToWishlist, removeFromWishlist,
};
