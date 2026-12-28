/** Online orders for the ecommerce admin. The order rules are in modules/orders. */
const { crm, crmPool } = require('../../../database');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const { assignOrderToStore, cancelOrder, moveToShopStatus, withBranch } = require('../../orders/onlineOrder.service');
const { SHOP_TRANSITIONS, shopStatusWhere, paymentStatusWhere } = require('../../orders/orderStatus');
const { toAdminOrder, toStatusHistory } = require('../../orders/order.presenter');
const { readPeriod } = require('../../reports/sales.query');
const { nextInvoiceNumber } = require('../../settings/store.service');

const STATUSES = Object.keys(SHOP_TRANSITIONS);
const SORTS = { createdAt: 'createdAt', grandTotal: 'grand_total', orderNumber: 'id', status: 'order_status' };
const EXPORT_LIMIT = 10000;
const EXPORT_PART = 500;

function buildWhere(query) {
  const and = [];
  if (STATUSES.includes(query.status)) and.push(shopStatusWhere(query.status));
  if (query.paymentStatus) and.push(paymentStatusWhere(String(query.paymentStatus).toUpperCase()));
  if (query.channel) {
    const app = { source_channel: { contains: 'APP', mode: 'insensitive' } };
    and.push(/APP/i.test(query.channel) ? app : { NOT: app });
  }
  if (query.startDate || query.endDate) {
    const { from, to } = readPeriod({ startDate: query.startDate || '2000-01-01', endDate: query.endDate });
    and.push({ createdAt: { gte: from, lt: to } });
  }
  if (query.search) {
    const contains = { contains: String(query.search).trim(), mode: 'insensitive' };
    and.push({ OR: [{ order_no: contains }, { customer_name: contains }, { customer_mobile: contains }, { customer_email: contains }] });
  }
  return { AND: and };
}

const orderOf = (query) => [{ [SORTS[query.sortBy] || 'createdAt']: query.sortOrder === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];

async function list(query) {
  const { rows, meta } = await findPage(crm.onlineOrder, query, {
    where: buildWhere(query),
    orderBy: orderOf(query),
    include: { branch: true },
  });
  return { data: rows.map((r) => toAdminOrder(withBranch(r))), meta };
}

async function listAssignableBranches() {
  const res = await crmPool.query(`
    SELECT id, code, name, city, type, active, pos_login_enabled
    FROM "CrmBranch"
    WHERE active = 1 AND pos_login_enabled = true AND pos_password_hash IS NOT NULL
    ORDER BY is_default DESC, name ASC
  `);
  return res.rows;
}

async function assignStore(id, body, { actor, requestId }) {
  const branchId = Number(body?.branchId ?? body?.branch_id);
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw badRequest('Please select a valid active store/branch.');
  }
  await assignOrderToStore(
    id,
    { branchId, reason: body?.reason ? String(body.reason).trim() : null, force: Boolean(body?.force) },
    { actor: actor ? { id: actor.id, name: actor.fullName || actor.name || actor.email || 'Ecom Admin' } : null, requestId }
  );
  return get(id);
}

/** Only what the file shows. */
const EXPORT_COLUMNS = {
  id: true, order_no: true, createdAt: true, customer_name: true, customer_mobile: true, source_channel: true, items: true, subtotal: true, discount_amount: true, voucher_amount: true,
  shipping_charges: true, grand_total: true, paid_amount: true, order_status: true, delivery_status: true, payment_mode: true, payment_status: true, delivery_address: true,
};
/** Read in parts, because the goods of 10000 orders at once take a quarter of the server's memory. */
async function exportRows(query) {
  const ids = (await crm.onlineOrder.findMany({ where: buildWhere(query), orderBy: orderOf(query), select: { id: true }, take: EXPORT_LIMIT })).map((o) => o.id);
  const rows = [];
  for (let start = 0; start < ids.length; start += EXPORT_PART) {
    const part = ids.slice(start, start + EXPORT_PART);
    const orders = new Map((await crm.onlineOrder.findMany({ where: { id: { in: part } }, select: EXPORT_COLUMNS })).map((o) => [o.id, o]));
    for (const id of part) if (orders.has(id)) rows.push(toExportRow(toAdminOrder(orders.get(id))));
  }
  return rows;
}
const toExportRow = ({ items, orderNumber, createdAt, customer, channel, subtotal, discountTotal, shippingTotal, grandTotal, status, payments, paymentStatus, shippingAddress }) => ({
  items: [{ quantity: items.reduce((sum, i) => sum + i.quantity, 0) }],
  orderNumber, createdAt, customer, channel, subtotal, discountTotal, shippingTotal, grandTotal, status, payments, paymentStatus, shippingAddress,
});

async function stats(query) {
  const where = buildWhere({ ...query, status: undefined });
  const count = (...statuses) => crm.onlineOrder.count({ where: { AND: [where, { OR: statuses.map(shopStatusWhere) }] } });
  const [totalOrders, pendingOrders, processingOrders, deliveredOrders, cancelledOrders, sum] = await Promise.all([
    crm.onlineOrder.count({ where }),
    count('PENDING'),
    count('CONFIRMED', 'PROCESSING', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY'),
    count('DELIVERED'),
    count('CANCELLED'),
    crm.onlineOrder.aggregate({ where: { AND: [where, { order_status: { not: 'CANCELLED' } }] }, _sum: { grand_total: true, refunded_amount: true } }),
  ]);
  return { totalOrders, pendingOrders, processingOrders, deliveredOrders, cancelledOrders, totalRevenue: money((sum._sum.grand_total || 0) - (sum._sum.refunded_amount || 0)) };
}

async function get(id) {
  const order = await crm.onlineOrder.findUnique({ where: { id }, include: { branch: true, history: true } });
  if (!order) throw notFound('Order not found.');
  return { ...toAdminOrder(withBranch(order)), statusHistory: toStatusHistory(order.history) };
}

async function updateStatus(id, body, { actor, requestId }) {
  const input = parseFields(body, {
    status: f.oneOf(STATUSES), note: f.string({ max: 1000 }), reason: f.string({ max: 1000 }), internalNotes: f.string({ max: 5000, allowEmpty: true }),
  });
  if (!input.status && input.internalNotes === undefined) throw badRequest('Choose the new status.');
  await moveToShopStatus(id, input, { actor, requestId });
  return get(id);
}

/** The invoice number is given out the first time the invoice is opened, and then stays. */
async function invoice(id) {
  const order = await get(id);
  if (!order.invoice) {
    if (order.status === 'CANCELLED') throw conflict('A cancelled order has no invoice.');
    await crm.onlineOrder.updateMany({ where: { id, invoice_no: null }, data: { invoice_no: await nextInvoiceNumber(), invoice_issued_at: new Date() } });
  }
  const current = order.invoice ? order : await get(id);
  return { invoice: current.invoice, order: current };
}

async function cancel(id, body = {}, { actor, requestId } = {}) {
  const reason = f.string({ max: 1000 }).convert(body?.reason ?? '', 'reason') || 'Cancelled by admin';
  const items = Array.isArray(body?.items) && body.items.length > 0 ? body.items : null;
  const result = await cancelOrder(id, { items, reason }, { actor, requestId });
  const order = await get(id);
  return {
    ...order,
    alreadyCancelled: result.alreadyCancelled,
    partial: result.partial,
    stockRestored: result.restored,
    restoredBranchId: result.branchId,
  };
}

module.exports = { list, listAssignableBranches, assignStore, exportRows, stats, get, updateStatus, cancel, invoice };
