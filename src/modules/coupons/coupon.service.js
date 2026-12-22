/** Online store coupons: admin management, checking a code against a cart, and redemption. */
const crypto = require('crypto');
const { crm } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { findPage } = require('../../common/http/pagination');
const { f, parseFields } = require('../../common/validators/fields');
const { channelCode, unavailableReason, priceCoupon } = require('./coupon.rules');

const TYPES = ['PERCENTAGE', 'FIXED', 'BUY_X_GET_Y', 'BOGO', 'FREE_SHIPPING', 'BUNDLE', 'FIRST_ORDER'];
const STATUSES = ['ACTIVE', 'DRAFT', 'PAUSED', 'SCHEDULED', 'EXPIRED', 'ARCHIVED'];
const NEAR_LIMIT_SHARE = 0.8;

const FIELDS = {
  name: f.string({ required: true, max: 150 }),
  code: f.string({ max: 40, pattern: /^[A-Za-z0-9_-]+$/, message: 'Coupon codes can only have letters, numbers, - and _.' }),
  description: f.string({ nullable: true }),
  internalNotes: f.string({ nullable: true }),
  type: f.oneOf(TYPES),
  status: f.oneOf(STATUSES),
  discountValue: f.number({ min: 0 }),
  maxDiscountAmount: f.number({ min: 0, nullable: true }),
  minOrderAmount: f.number({ min: 0 }),
  minItemQuantity: f.int({ min: 0 }),
  buyQuantity: f.int({ min: 1, nullable: true }),
  getQuantity: f.int({ min: 1, nullable: true }),
  rewardDiscountPercent: f.number({ min: 0, max: 100, nullable: true }),
  firstOrderOnly: f.bool(),
  customerEligibility: f.oneOf(['ALL', 'NEW', 'EXISTING']),
  targetCategoryIds: f.list({ of: f.string() }),
  targetBrandIds: f.list({ of: f.string() }),
  usageLimit: f.int({ min: 1, nullable: true }),
  perCustomerLimit: f.int({ min: 1, nullable: true }),
  dailyUsageLimit: f.int({ min: 1, nullable: true }),
  oneTimeUse: f.bool(),
  isStackable: f.bool(),
  priority: f.int(),
  startsAt: f.date({ nullable: true }),
  endsAt: f.date({ nullable: true }),
  channels: f.list({ of: f.oneOf(['ECOM_WEB', 'ECOM_APP', 'POS']) }),
};

const snake = (key) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toColumns = (input) => Object.fromEntries(Object.entries(input).map(([k, v]) => [snake(k), v]));

/** ACTIVE coupons whose dates are over or not reached yet show the status that really applies. */
const effectiveStatus = (c, now = new Date()) => {
  if (!['ACTIVE', 'SCHEDULED'].includes(c.status)) return c.status;
  if (c.ends_at && c.ends_at < now) return 'EXPIRED';
  if (c.starts_at && c.starts_at > now) return 'SCHEDULED';
  return 'ACTIVE';
};

const statusWhere = (status, now = new Date()) => {
  const live = { status: { in: ['ACTIVE', 'SCHEDULED'] } };
  switch (status) {
    case 'EXPIRED':
      return { OR: [{ status: 'EXPIRED' }, { ...live, ends_at: { lt: now } }] };
    case 'SCHEDULED':
      return { ...live, starts_at: { gt: now }, OR: [{ ends_at: null }, { ends_at: { gte: now } }] };
    case 'ACTIVE':
      return { ...live, AND: [{ OR: [{ starts_at: null }, { starts_at: { lte: now } }] }, { OR: [{ ends_at: null }, { ends_at: { gte: now } }] }] };
    default:
      return { status };
  }
};

/** What customers may see. */
const toPublic = (c) => ({
  id: String(c.id),
  code: c.code,
  name: c.name,
  description: c.description,
  type: c.type,
  discountValue: c.discount_value,
  maxDiscountAmount: c.max_discount_amount,
  minOrderAmount: c.min_order_amount,
  startsAt: c.starts_at,
  endsAt: c.ends_at,
});

const toAdmin = (c) => ({
  ...toPublic(c),
  internalNotes: c.internal_notes,
  status: effectiveStatus(c),
  minItemQuantity: c.min_item_quantity,
  buyQuantity: c.buy_quantity,
  getQuantity: c.get_quantity,
  rewardDiscountPercent: c.reward_discount_percent,
  firstOrderOnly: c.first_order_only,
  customerEligibility: c.customer_eligibility,
  targetCategoryIds: c.target_category_ids,
  targetBrandIds: c.target_brand_ids,
  usageLimit: c.usage_limit,
  perCustomerLimit: c.per_customer_limit,
  dailyUsageLimit: c.daily_usage_limit,
  oneTimeUse: c.one_time_use,
  isStackable: c.is_stackable,
  priority: c.priority,
  channels: c.channels,
  usedCount: c.used_count,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

async function listPublic(channel) {
  const rows = await crm.ecomCoupon.findMany({ where: statusWhere('ACTIVE'), orderBy: [{ priority: 'desc' }, { id: 'desc' }], take: 50 });
  return rows.filter((c) => !unavailableReason(c, { channel })).map(toPublic);
}

async function listAdmin(query) {
  const and = [];
  if (query.status) and.push(statusWhere(String(query.status).toUpperCase()));
  else if (String(query.includeArchived) !== 'true') and.push({ status: { not: 'ARCHIVED' } });
  if (query.type) and.push({ type: String(query.type) });
  if (query.channel) and.push({ channels: { array_contains: [String(query.channel)] } });
  if (query.search) {
    const contains = { contains: String(query.search), mode: 'insensitive' };
    and.push({ OR: [{ name: contains }, { code: contains }] });
  }
  const { rows, meta } = await findPage(crm.ecomCoupon, query, { where: { AND: and }, orderBy: { id: 'desc' } });
  return { data: rows.map(toAdmin), meta };
}

async function stats() {
  const [coupons, redemptions] = await Promise.all([
    crm.ecomCoupon.findMany({ where: { status: { not: 'ARCHIVED' } } }),
    crm.couponRedemption.aggregate({ where: { status: 'REDEEMED' }, _count: true, _sum: { discount_amount: true } }),
  ]);
  const count = (status) => coupons.filter((c) => effectiveStatus(c) === status).length;
  return {
    totalCoupons: coupons.length,
    activeCoupons: count('ACTIVE'),
    scheduledCoupons: count('SCHEDULED'),
    expiredCoupons: count('EXPIRED'),
    totalRedemptions: redemptions._count,
    totalDiscountGiven: redemptions._sum.discount_amount || 0,
    nearUsageLimitCount: coupons.filter((c) => c.usage_limit && c.used_count < c.usage_limit && c.used_count >= c.usage_limit * NEAR_LIMIT_SHARE).length,
  };
}

async function getCoupon(id) {
  const coupon = await crm.ecomCoupon.findUnique({ where: { id } });
  if (!coupon) throw notFound('Coupon not found.');
  return coupon;
}

function validate(input, current = {}) {
  const c = { ...current, ...input };
  if (['PERCENTAGE', 'BUNDLE', 'FIRST_ORDER'].includes(c.type || 'PERCENTAGE') && c.discount_value > 100) {
    throw badRequest('A percentage discount can be at most 100%.');
  }
  if (c.starts_at && c.ends_at && c.ends_at <= c.starts_at) throw badRequest('The end date must be after the start date.');
}

const randomCode = () => `HOP${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

async function assertCodeFree(code, exceptId) {
  const clash = await crm.ecomCoupon.findFirst({ where: { code, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (clash) throw conflict(`The coupon code ${code} already exists.`, { code: 'DUPLICATE' });
}

async function create(body) {
  const data = toColumns(parseFields(body, FIELDS));
  data.code = (data.code || randomCode()).toUpperCase();
  validate(data);
  await assertCodeFree(data.code);
  return toAdmin(await crm.ecomCoupon.create({ data }));
}

async function update(id, body) {
  const current = await getCoupon(id);
  const data = toColumns(parseFields(body, FIELDS, { partial: true }));
  if (data.code) {
    data.code = data.code.toUpperCase();
    await assertCodeFree(data.code, id);
  }
  validate(data, current);
  return toAdmin(await crm.ecomCoupon.update({ where: { id }, data }));
}

async function setStatus(id, { status, isActive }) {
  await getCoupon(id);
  const next = status ? f.oneOf(STATUSES).convert(status, 'status') : isActive ? 'ACTIVE' : 'PAUSED';
  return toAdmin(await crm.ecomCoupon.update({ where: { id }, data: { status: next } }));
}

async function duplicate(id) {
  const { id: _id, createdAt, updatedAt, used_count, code, ...fields } = await getCoupon(id);
  return toAdmin(await crm.ecomCoupon.create({ data: { ...fields, name: `${fields.name} (Copy)`, code: randomCode(), status: 'DRAFT' } }));
}

/** Coupons that were used stay in the database, archived, because orders refer to them. */
async function remove(id) {
  await getCoupon(id);
  if (await crm.couponRedemption.count({ where: { coupon_id: id } })) {
    await crm.ecomCoupon.update({ where: { id }, data: { status: 'ARCHIVED' } });
    return 'This coupon has been used, so it was archived.';
  }
  await crm.ecomCoupon.delete({ where: { id } });
  return 'Coupon deleted.';
}

async function redemptions(id, query) {
  await getCoupon(id);
  const { rows, meta } = await findPage(crm.couponRedemption, query, { where: { coupon_id: id }, orderBy: { id: 'desc' } });
  return {
    data: rows.map((r) => ({
      id: String(r.id),
      orderId: r.order_id ? String(r.order_id) : null,
      customerId: r.customer_id ? String(r.customer_id) : null,
      channel: channelCode(r.channel),
      status: r.status,
      discountAmount: r.discount_amount,
      redeemedAt: r.redeemed_at,
    })),
    meta,
  };
}

async function analytics(id) {
  const coupon = await getCoupon(id);
  const { _count: count, _sum: sum } = await crm.couponRedemption.aggregate({
    where: { coupon_id: id, status: 'REDEEMED' },
    _count: true,
    _sum: { discount_amount: true },
  });
  const total = sum.discount_amount || 0;
  return {
    totalRedemptions: count,
    totalDiscountGiven: total,
    averageDiscountPerOrder: count ? Math.round((total / count) * 100) / 100 : 0,
    remainingUsage: coupon.usage_limit ? Math.max(0, coupon.usage_limit - coupon.used_count) : null,
  };
}

const PLACED = { order_status: { notIn: ['CANCELLED'] } };

/** Rules that need the customer's history. */
async function assertCustomerCanUse(tx, coupon, customerId) {
  const limited = coupon.one_time_use || coupon.per_customer_limit;
  const firstOnly = coupon.first_order_only || coupon.type === 'FIRST_ORDER' || coupon.customer_eligibility === 'NEW';
  const existingOnly = coupon.customer_eligibility === 'EXISTING';
  if (!limited && !firstOnly && !existingOnly) return;
  // A guest preview is allowed. Placing an order always has a customer and is checked then.
  if (!customerId) return;

  if (firstOnly || existingOnly) {
    const orders = await tx.onlineOrder.count({ where: { customer_id: customerId, ...PLACED } });
    if (firstOnly && orders > 0) throw badRequest('This coupon is only for your first order.');
    if (existingOnly && orders === 0) throw badRequest('This coupon is only for returning customers.');
  }
  if (limited) {
    const used = await tx.couponRedemption.count({ where: { coupon_id: coupon.id, customer_id: customerId, status: 'REDEEMED' } });
    const allowed = coupon.one_time_use ? 1 : coupon.per_customer_limit;
    if (used >= allowed) throw badRequest('You have already used this coupon.');
  }
}

/** Checks a code against cart lines. Throws a message for the customer when it can't be used. */
async function evaluate({ code, lines, customerId, channel }, tx = crm) {
  const coupon = await tx.ecomCoupon.findUnique({ where: { code: String(code || '').trim().toUpperCase() } });
  if (!coupon || ['DRAFT', 'ARCHIVED'].includes(coupon.status)) throw notFound('This coupon code is not valid.');
  const reason = unavailableReason(coupon, { channel });
  if (reason) throw badRequest(reason);
  if (coupon.daily_usage_limit) {
    const midnight = new Date(new Date().setUTCHours(0, 0, 0, 0));
    const today = await tx.couponRedemption.count({ where: { coupon_id: coupon.id, status: 'REDEEMED', redeemed_at: { gte: midnight } } });
    if (today >= coupon.daily_usage_limit) throw badRequest('This coupon has reached its limit for today. Please try again tomorrow.');
  }
  await assertCustomerCanUse(tx, coupon, customerId);
  const priced = priceCoupon(coupon, lines);
  if (priced.error) throw badRequest(priced.error);
  return { coupon, ...priced };
}

/** Evaluates the coupon again with the row locked, so a usage limit can't be passed by two orders at once. */
async function lockAndEvaluate(tx, input) {
  await tx.$queryRaw`SELECT id FROM "EcomCoupon" WHERE code = ${String(input.code || '').trim().toUpperCase()} FOR UPDATE`;
  return evaluate(input, tx);
}

async function recordRedemption(tx, { coupon, customerId, orderId, channel, discountAmount }) {
  await tx.ecomCoupon.update({ where: { id: coupon.id }, data: { used_count: { increment: 1 } } });
  return tx.couponRedemption.create({
    data: { coupon_id: coupon.id, customer_id: customerId, order_id: orderId, channel: channelCode(channel), discount_amount: discountAmount },
  });
}

/** A cancelled order or bill gives its coupon use back. `where` finds the redemption. */
async function reverseRedemption(tx, where) {
  const redemption = await tx.couponRedemption.findFirst({ where: { ...where, status: 'REDEEMED' } });
  if (!redemption) return;
  await tx.couponRedemption.update({ where: { id: redemption.id }, data: { status: 'REVERSED' } });
  await tx.ecomCoupon.updateMany({ where: { id: redemption.coupon_id, used_count: { gt: 0 } }, data: { used_count: { decrement: 1 } } });
}

module.exports = {
  toPublic, toAdmin, listPublic, listAdmin, stats, getCoupon, create, update, setStatus, duplicate, remove, redemptions, analytics,
  evaluate, lockAndEvaluate, recordRedemption, reverseRedemption,
};
