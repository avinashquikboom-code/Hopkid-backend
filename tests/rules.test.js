/** Rules that need no database. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { priceCoupon, unavailableReason } = require('../src/modules/coupons/coupon.rules');
const { isPublicAddress } = require('../src/modules/crm/webhooks/delivery');
const { encrypt, decrypt } = require('../src/common/security/secretBox');
const { f, parseFields } = require('../src/common/validators/fields');

const line = (unitPrice, quantity, more = {}) => ({ unitPrice, quantity, lineTotal: unitPrice * quantity, ...more });
const coupon = (more) => ({ type: 'PERCENTAGE', status: 'ACTIVE', discount_value: 10, ...more });

test('a percentage coupon respects its maximum and its targets', () => {
  assert.equal(priceCoupon(coupon(), [line(1000, 2)]).discountTotal, 200);
  assert.equal(priceCoupon(coupon({ max_discount_amount: 150 }), [line(1000, 2)]).discountTotal, 150);
  const onlyShoes = coupon({ target_category_ids: ['7'] });
  assert.equal(priceCoupon(onlyShoes, [line(1000, 1, { categoryId: 7 }), line(500, 1, { categoryId: 8 })]).discountTotal, 100);
  assert.ok(priceCoupon(onlyShoes, [line(500, 1, { categoryId: 8 })]).error);
});

test('a fixed coupon never gives more than the items cost', () => {
  assert.equal(priceCoupon(coupon({ type: 'FIXED', discount_value: 500 }), [line(300, 1)]).discountTotal, 300);
});

test('buy two get one gives the cheapest item of each group', () => {
  const deal = coupon({ type: 'BUY_X_GET_Y', buy_quantity: 2, get_quantity: 1 });
  assert.equal(priceCoupon(deal, [line(500, 2), line(200, 1)]).discountTotal, 200);
  assert.ok(priceCoupon(deal, [line(500, 2)]).error);
});

test('coupons stop working outside their dates, limits and channels', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  assert.equal(unavailableReason(coupon(), { channel: 'WEB', now }), null);
  assert.ok(unavailableReason(coupon({ ends_at: new Date('2026-12-21') }), { now }));
  assert.ok(unavailableReason(coupon({ starts_at: new Date('2026-12-23') }), { now }));
  assert.ok(unavailableReason(coupon({ usage_limit: 5, used_count: 5 }), { now }));
  assert.ok(unavailableReason(coupon({ channels: ['POS'] }), { channel: 'WEB', now }));
});

test('webhooks only go to public addresses', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1', '0.0.0.0']) assert.equal(isPublicAddress(ip), false, ip);
  assert.equal(isPublicAddress('8.8.8.8'), true);
});

test('saved keys are encrypted and come back unchanged', () => {
  const box = encrypt('rzp_live_key');
  assert.equal(JSON.stringify(box).includes('rzp_live_key'), false);
  assert.equal(decrypt(box), 'rzp_live_key');
});

test('fields are converted, limited and required', () => {
  assert.deepEqual(parseFields({ qty: '3' }, { qty: f.int({ required: true, min: 1 }) }), { qty: 3 });
  assert.throws(() => parseFields({}, { qty: f.int({ required: true }) }), { statusCode: 400 });
  assert.throws(() => parseFields({ qty: 0 }, { qty: f.int({ min: 1 }) }), { statusCode: 400 });
});

test('a field left empty in a form gets its default', () => {
  const schema = { name: f.string({ default: '' }), discount: f.number({ default: 0 }), notes: f.string({ nullable: true, default: 'x' }) };
  assert.deepEqual(parseFields({ name: '', discount: '', notes: '' }, schema), { name: '', discount: 0, notes: null });
  assert.deepEqual(parseFields({ name: '' }, schema, { partial: true }), {}, 'an update changes nothing by itself');
});
