/**
 * Coupons at the till. In-store coupons are the master list "coupons". Online coupons work
 * too when they are allowed for the POS channel.
 */
const { badRequest, notFound } = require('../../../common/http/errors');
const { money, todayIso } = require('../../../common/utils/documentNumber');
const onlineCoupons = require('../../coupons/coupon.service');

const day = (value) => String(value || '').slice(0, 10);

/** The lines in the shape the online coupon rules read. */
const storeCouponLines = (lines) =>
  lines.map((l) => ({ categoryId: l.category_id, brandId: l.brand_id, quantity: l.qty, unitPrice: l.total / l.qty, lineTotal: l.total }));

function storeDiscount(record, billAmount) {
  const data = record.data || {};
  const today = todayIso();
  if (!record.active) throw badRequest('This coupon is not active.');
  if (data.valid_from && day(data.valid_from) > today) throw badRequest('This coupon is not active yet.');
  if (data.valid_to && day(data.valid_to) < today) throw badRequest('This coupon has expired.');
  if (Number(data.usage_limit) > 0 && Number(data.used_count || 0) >= Number(data.usage_limit)) throw badRequest('This coupon has reached its usage limit.');
  if (Number(data.min_bill_amount) > billAmount) throw badRequest(`This coupon needs a bill of at least ₹${data.min_bill_amount}.`);
  const value = Number(data.discount_value) || 0;
  const discount = /^PERCENT/i.test(data.discount_type || '') ? (billAmount * value) / 100 : value;
  const max = Number(data.max_discount) || 0;
  return money(Math.min(billAmount, max > 0 ? Math.min(discount, max) : discount));
}

/** Returns { code, name, discountAmount, redeem }. Inside a transaction the coupon stays locked until the bill is saved. */
async function checkStoreCoupon(tx, { code, lines, customerId, lock = true }) {
  const wanted = String(code || '').trim();
  if (!wanted) throw badRequest('Enter a coupon code.');
  const billAmount = lines.reduce((sum, l) => sum + l.lineTotal, 0);

  const where = { collection: 'coupons', code: { equals: wanted, mode: 'insensitive' } };
  const found = await tx.crmMasterRecord.findFirst({ where });
  if (found) {
    if (lock) await tx.$queryRaw`SELECT id FROM "CrmMasterRecord" WHERE id = ${found.id} FOR UPDATE`;
    const record = lock ? await tx.crmMasterRecord.findUnique({ where: { id: found.id } }) : found;
    return {
      code: record.code,
      name: record.name,
      discountAmount: storeDiscount(record, billAmount),
      redeem: async () => {
        await tx.crmMasterRecord.update({ where: { id: record.id }, data: { data: { ...record.data, used_count: Number(record.data?.used_count || 0) + 1 } } });
        return { recordId: record.id };
      },
    };
  }

  const request = { code: wanted, lines, customerId, channel: 'POS' };
  const { coupon, discountTotal } = await (lock ? onlineCoupons.lockAndEvaluate(tx, request) : onlineCoupons.evaluate(request, tx)).catch((err) => {
    throw err.statusCode === 404 ? notFound('This coupon code is not valid.') : err;
  });
  return {
    code: coupon.code,
    name: coupon.name,
    discountAmount: discountTotal,
    redeem: async (discountAmount) => {
      const redemption = await onlineCoupons.recordRedemption(tx, { coupon, customerId, channel: 'POS', discountAmount });
      return { redemptionId: redemption.id };
    },
  };
}

module.exports = { checkStoreCoupon, storeCouponLines };
