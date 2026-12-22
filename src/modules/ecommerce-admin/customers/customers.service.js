/** Customers as the ecommerce admin sees them, with totals from their online orders. */
const { crm, crmPool } = require('../../../database');
const { conflict, notFound } = require('../../../common/http/errors');
const { findPage, parsePage, pageMeta } = require('../../../common/http/pagination');
const { f, parseFields } = require('../../../common/validators/fields');
const { money } = require('../../../common/utils/documentNumber');
const { mobileOf } = require('../../auth/customerAuth.service');
const { formatAddress } = require('../../customers/address.service');
const loyalty = require('../../loyalty/loyalty.service');
const { toAdminOrder } = require('../../orders/order.presenter');

const NEW_DAYS = 30;

/** Orders that count as a purchase: everything that was not cancelled. */
const FROM_CUSTOMERS = `
  FROM "CrmCustomer" c
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS orders, COALESCE(SUM(o.grand_total - o.refunded_amount), 0)::float AS spent, MAX(o."createdAt") AS last_order
    FROM "OnlineOrder" o WHERE o.customer_id = c.id AND o.order_status <> 'CANCELLED'
  ) t ON true`;

const toCustomer = (c) => ({
  id: String(c.id),
  fullName: c.name,
  customerCode: `HK-${String(c.id).padStart(5, '0')}`,
  phone: mobileOf(c),
  email: c.email,
  city: c.city,
  totalOrders: c.orders,
  totalSpent: money(c.spent),
  averageOrderValue: c.orders ? money(c.spent / c.orders) : 0,
  storePurchases: money(Math.max(0, c.total_purchase - c.spent)),
  loyaltyPoints: c.loyalty_points,
  membershipTier: c.membership_tier,
  lastOrderDate: c.last_order,
  lastLoginAt: c.last_login_at,
  createdAt: c.createdAt,
  isActive: c.active === 1 && c.is_active,
  statusReason: c.status_reason,
  notes: c.notes,
});

const SORTS = { createdAt: 'c."createdAt" DESC', totalSpent: 't.spent DESC', totalOrders: 't.orders DESC', name: 'c.name ASC', fullName: 'c.name ASC', lastOrderDate: 't.last_order DESC NULLS LAST' };

function buildFilter(query) {
  const [where, params] = [[], []];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (query.search) add('(c.name ILIKE ? OR c.mobile ILIKE ? OR c.email ILIKE ?)', `%${String(query.search).trim()}%`);
  if (query.status === 'ACTIVE') where.push('c.active = 1 AND c.is_active');
  if (query.status === 'INACTIVE') where.push('NOT (c.active = 1 AND c.is_active)');
  if (query.customerType === 'NEW') add('c."createdAt" >= ?', daysAgo(NEW_DAYS));
  if (query.customerType === 'REPEAT' || query.customerType === 'RETURNING') where.push('t.orders > 1');
  if (/^\d{4}-\d{2}-\d{2}/.test(query.registrationStartDate || '')) add('c."createdAt" >= ?::timestamp', query.registrationStartDate);
  if (/^\d{4}-\d{2}-\d{2}/.test(query.registrationEndDate || '')) add(`c."createdAt" < ?::timestamp + interval '1 day'`, query.registrationEndDate);
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}
const daysAgo = (days) => new Date(Date.now() - days * 86400000);

const select = async (query, { limit, offset }) => {
  const { sql, params } = buildFilter(query);
  const { rows } = await crmPool.query(
    `SELECT c.*, t.*, COUNT(*) OVER()::int AS total ${FROM_CUSTOMERS} ${sql} ORDER BY ${SORTS[query.sortBy] || SORTS.createdAt}, c.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  return rows;
};

async function list(query) {
  const paging = parsePage(query);
  const rows = await select(query, { limit: paging.take, offset: paging.skip });
  return { data: rows.map(toCustomer), meta: pageMeta(paging, rows[0]?.total || 0) };
}

const exportRows = async (query) => (await select(query, { limit: 10000, offset: 0 })).map(toCustomer);

async function stats() {
  const { rows } = await crmPool.query(
    `SELECT COUNT(*)::int AS "totalCustomers",
            COUNT(*) FILTER (WHERE c.active = 1 AND c.is_active)::int AS "activeCustomers",
            COUNT(*) FILTER (WHERE NOT (c.active = 1 AND c.is_active))::int AS "inactiveCustomers",
            COUNT(*) FILTER (WHERE c."createdAt" >= $1)::int AS "newCustomers",
            COUNT(*) FILTER (WHERE t.orders > 1)::int AS "repeatCustomers",
            COALESCE(SUM(t.orders), 0)::int AS "totalOrders",
            COALESCE(SUM(t.spent), 0)::float AS "totalCustomerRevenue"
     ${FROM_CUSTOMERS}`,
    [daysAgo(NEW_DAYS)]
  );
  return { ...rows[0], totalCustomerRevenue: money(rows[0].totalCustomerRevenue) };
}

async function get(id) {
  const { rows } = await crmPool.query(`SELECT c.*, t.* ${FROM_CUSTOMERS} WHERE c.id = $1`, [id]);
  if (!rows[0]) throw notFound('Customer not found.');
  return toCustomer(rows[0]);
}

async function update(id, body) {
  await get(id);
  const { fullName, phone, ...input } = parseFields(
    body,
    { fullName: f.string({ required: true, max: 150 }), phone: f.string({ max: 20 }), email: f.email({ nullable: true }), city: f.string({ max: 100, nullable: true }), notes: f.string({ max: 5000, nullable: true }) },
    { partial: true }
  );
  const data = { ...input, name: fullName, mobile: phone };
  const same = [phone && { mobile: phone }, input.email && { email: { equals: input.email, mode: 'insensitive' } }].filter(Boolean);
  if (same.length && (await crm.crmCustomer.findFirst({ where: { id: { not: id }, OR: same } }))) throw conflict('Another customer already uses this phone number or email.');
  await crm.crmCustomer.update({ where: { id }, data });
  return get(id);
}

async function setStatus(id, { isActive, reason } = {}) {
  await get(id);
  const active = f.bool().convert(isActive);
  await crm.$transaction([
    crm.crmCustomer.update({ where: { id }, data: { is_active: active, ...(active ? { active: 1 } : {}), status_reason: reason ? String(reason).slice(0, 500) : null } }),
    ...(active ? [] : [crm.customerSession.updateMany({ where: { customer_id: id, revoked_at: null }, data: { revoked_at: new Date() } })]),
  ]);
  return get(id);
}

const addresses = async (id) =>
  (await crm.crmCustomerAddress.findMany({ where: { customerId: id }, orderBy: [{ isDefault: 'desc' }, { id: 'desc' }] })).map((a) => ({
    ...formatAddress(a), isDefaultBilling: false, country: 'India',
  }));

async function orders(id, query) {
  const { rows, meta } = await findPage(crm.onlineOrder, query, { where: { customer_id: id }, orderBy: { id: 'desc' }, defaultLimit: 10 });
  return { data: rows.map(toAdminOrder), meta };
}

async function purchaseHistory(id) {
  const all = (await crm.onlineOrder.findMany({ where: { customer_id: id } })).map(toAdminOrder);
  const count = (...statuses) => all.filter((o) => statuses.includes(o.status)).length;
  const completed = all.filter((o) => o.status === 'DELIVERED');
  return {
    totalPurchases: all.length,
    completedPurchases: completed.length,
    totalQualifyingPurchaseValue: money(completed.reduce((sum, o) => sum + o.grandTotal - o.refundedAmount, 0)),
    cancelledOrders: count('CANCELLED'),
    returnedOrders: count('RETURNED', 'REFUNDED'),
    refundedOrders: count('REFUNDED'),
  };
}

async function loyaltySummary(id) {
  const customer = await get(id);
  const groups = await crm.customerLoyaltyTransaction.groupBy({ by: ['type'], where: { customer_id: id }, _sum: { points: true } });
  const sum = (type) => Math.abs(groups.find((g) => g.type === type)?._sum.points || 0);
  return { currentBalance: customer.loyaltyPoints, membershipTier: customer.membershipTier, totalEarned: sum('EARNED'), totalRedeemed: sum('REDEEMED'), expiredPoints: sum('EXPIRED') };
}

async function loyaltyTransactions(id, query) {
  const paging = parsePage(query);
  const [rows, total] = await Promise.all([loyalty.listTransactions(id, paging), crm.customerLoyaltyTransaction.count({ where: { customer_id: id } })]);
  return { data: rows.map(loyalty.toTransaction), meta: pageMeta(paging, total) };
}

/** The customer's latest orders, returns, reviews and sign-ins as one timeline. */
async function activity(id) {
  const customer = await get(id);
  const latest = { orderBy: { id: 'desc' }, take: 20 };
  const [orderRows, returnRows, reviewRows, sessions] = await Promise.all([
    crm.onlineOrder.findMany({ ...latest, where: { customer_id: id } }),
    crm.onlineOrderReturn.findMany({ ...latest, where: { customer_id: id }, include: { order: true } }),
    crm.productReview.findMany({ ...latest, where: { customer_id: id }, include: { product: true } }),
    crm.customerSession.findMany({ where: { customer_id: id }, orderBy: { created_at: 'desc' }, take: 10 }),
  ]);
  const entry = (kind, key, timestamp, title, description) => ({ id: `${kind}-${key}`, type: kind, timestamp, title, description });
  return [
    ...orderRows.map((o) => entry('order', o.id, o.createdAt, `Placed order ${o.order_no}`, `₹${o.grand_total} by ${o.payment_mode}`)),
    ...returnRows.map((r) => entry('return', r.id, r.createdAt, `Requested a return for ${r.order.order_no}`, r.reason)),
    ...reviewRows.map((r) => entry('review', r.id, r.createdAt, `Reviewed ${r.product.name}`, `${r.rating} of 5 stars`)),
    ...sessions.map((s) => entry('login', s.id, s.created_at, 'Signed in', s.device_name)),
    entry('account', id, customer.createdAt, 'Account created', null),
  ]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 50);
}

module.exports = { list, exportRows, stats, get, update, setStatus, addresses, orders, purchaseHistory, loyaltySummary, loyaltyTransactions, activity };
