/**
 * Works out what an online coupon gives. Pure functions without database access, so the same
 * rules price the cart preview and the final order, and tests can cover them directly.
 */
const { money } = require('../../common/utils/documentNumber');

const CHANNELS = { ECOM_WEB: 'ECOM_WEB', WEBSITE: 'ECOM_WEB', WEB: 'ECOM_WEB', ECOM_APP: 'ECOM_APP', APP: 'ECOM_APP', FLUTTER_APP: 'ECOM_APP', POS: 'POS' };
const channelCode = (value) => CHANNELS[String(value || 'ECOM_WEB').toUpperCase()] || 'ECOM_WEB';

const listOf = (json) => (Array.isArray(json) ? json.map(String) : []);

/** The reason a coupon can't be used right now, or null. */
function unavailableReason(coupon, { channel, now = new Date() }) {
  if (!['ACTIVE', 'SCHEDULED'].includes(coupon.status)) return 'This coupon is not active.';
  if (coupon.status === 'SCHEDULED' && !coupon.starts_at) return 'This coupon is not active yet.';
  if (coupon.starts_at && coupon.starts_at > now) return 'This coupon is not active yet.';
  if (coupon.ends_at && coupon.ends_at < now) return 'This coupon has expired.';
  if (coupon.usage_limit && coupon.used_count >= coupon.usage_limit) return 'This coupon has reached its usage limit.';
  const channels = listOf(coupon.channels);
  if (channels.length && channel && !channels.includes(channelCode(channel))) return 'This coupon cannot be used here.';
  return null;
}

const isTargeted = (coupon) => listOf(coupon.target_category_ids).length > 0 || listOf(coupon.target_brand_ids).length > 0;

/** Lines the coupon applies to. line = { categoryId, brandId, quantity, unitPrice, lineTotal } */
function eligibleLines(coupon, lines) {
  if (!isTargeted(coupon)) return lines;
  const categories = listOf(coupon.target_category_ids);
  const brands = listOf(coupon.target_brand_ids);
  return lines.filter((l) => categories.includes(String(l.categoryId)) || brands.includes(String(l.brandId)));
}

/** Of every (buy + get) items, the cheapest `get` are discounted. */
function buyGetDiscount(lines, buy, get, percent) {
  const prices = lines.flatMap((l) => Array(l.quantity).fill(l.unitPrice)).sort((a, b) => b - a);
  const group = buy + get;
  let total = 0;
  for (let start = 0; start + group <= prices.length; start += group) {
    total += prices.slice(start + buy, start + group).reduce((sum, p) => sum + p, 0);
  }
  return (total * percent) / 100;
}

/**
 * Returns { discountTotal, freeShipping } or { error }.
 */
function priceCoupon(coupon, lines) {
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  const items = lines.reduce((sum, l) => sum + l.quantity, 0);
  if (coupon.min_order_amount > subtotal) return { error: `Add ₹${money(coupon.min_order_amount - subtotal)} more to use this coupon.` };
  if (coupon.min_item_quantity > items) return { error: `This coupon needs at least ${coupon.min_item_quantity} items.` };

  const eligible = eligibleLines(coupon, lines);
  if (!eligible.length) return { error: 'This coupon does not apply to the items in your cart.' };
  const base = eligible.reduce((sum, l) => sum + l.lineTotal, 0);

  let discount = 0;
  let freeShipping = false;
  switch (coupon.type) {
    case 'FREE_SHIPPING':
      freeShipping = true;
      break;
    case 'BOGO':
    case 'BUY_X_GET_Y': {
      const buy = coupon.buy_quantity || 1;
      const get = coupon.get_quantity || 1;
      discount = buyGetDiscount(eligible, buy, get, coupon.reward_discount_percent ?? 100);
      if (!discount) return { error: `Add ${buy + get} eligible items to use this coupon.` };
      break;
    }
    case 'FIXED':
      discount = coupon.discount_value;
      break;
    default:
      // PERCENTAGE and the types that only differ in who can use them (FIRST_ORDER, BUNDLE...).
      discount = (base * coupon.discount_value) / 100;
  }
  if (coupon.max_discount_amount > 0) discount = Math.min(discount, coupon.max_discount_amount);
  return { discountTotal: money(Math.min(discount, base)), freeShipping };
}

module.exports = { channelCode, unavailableReason, priceCoupon };
