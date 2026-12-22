/** Returns of online orders, from the customer's request to restocking and the refund. */
const { crm, crmTransaction } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { findPage } = require('../../common/http/pagination');
const { f, parseFields, idOf } = require('../../common/validators/fields');
const { money } = require('../../common/utils/documentNumber');
const stock = require('../inventory/stock.service');
const loyalty = require('../loyalty/loyalty.service');
const { itemsOf, lockOrder, recordHistory } = require('./onlineOrder.service');
const { toAdminOrder } = require('./order.presenter');

const STATUSES = [
  'REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'INSPECTED', 'COMPLETED', 'REFUNDED', 'CANCELLED',
];
const TRANSITIONS = {
  REQUESTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED'],
  UNDER_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: ['PICKUP_SCHEDULED', 'RECEIVED'],
  PICKUP_SCHEDULED: ['RECEIVED'],
  PICKED_UP: ['RECEIVED'],
  RECEIVED: ['INSPECTED'],
  INSPECTED: ['REFUNDED'],
};
const RETURN_WINDOW_DAYS = 15;
const REFUND_METHODS = ['ORIGINAL_PAYMENT', 'BANK_TRANSFER', 'UPI', 'STORE_CREDIT', 'CASH'];
const DETAIL = { order: { include: { branch: true } }, refunds: { orderBy: { id: 'desc' } } };

const toRefund = (r) => ({
  id: String(r.id),
  orderId: String(r.order_id),
  returnRequestId: r.return_id ? String(r.return_id) : null,
  refundAmount: r.amount,
  refundMethod: r.method,
  gatewayRefundId: r.gateway_refund_id,
  note: r.notes,
  status: r.status,
  processedAt: r.processed_at,
  createdAt: r.createdAt,
});

const toReturn = (r) => ({
  id: String(r.id),
  orderId: String(r.order_id),
  status: r.status,
  reason: r.reason,
  description: r.description,
  items: r.items,
  refundAmount: r.refund_amount,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const toAdminReturn = (r) => ({
  ...toReturn(r),
  order: toAdminOrder(r.order),
  customer: toAdminOrder(r.order).customer,
  adminNotes: r.admin_notes,
  pickupScheduledAt: r.pickup?.scheduledAt || null,
  allowedTransitions: TRANSITIONS[r.status] || [],
  refunds: r.refunds.map(toRefund),
  statusHistory: r.status_history,
});

const entry = (from, to, note, by) => ({ from, to, note: note || null, changedBy: by, changedAt: new Date().toISOString() });

/** What the returned lines cost the customer, after their share of the order's discounts. */
function paidFor(order, items) {
  const lines = itemsOf(order);
  const goods = lines.reduce((sum, l) => sum + Number(l.total), 0);
  const returned = items.reduce((sum, i) => {
    const line = lines[Number(i.orderItemId) - 1];
    return sum + (Number(line.total) / Number(line.qty)) * i.quantity;
  }, 0);
  const paidShare = goods > 0 ? Math.max(0, goods - order.coupon_discount - order.voucher_amount) / goods : 0;
  return money(returned * paidShare);
}

/** Numbers of each order line that are already part of an open or finished return. */
async function returnedQuantities(tx, orderId) {
  const earlier = await tx.onlineOrderReturn.findMany({ where: { order_id: orderId, status: { notIn: ['REJECTED', 'CANCELLED'] } } });
  const counts = new Map();
  earlier.flatMap((r) => r.items).forEach((i) => counts.set(String(i.orderItemId), (counts.get(String(i.orderItemId)) || 0) + i.quantity));
  return counts;
}

/** Items are optional: without them the whole order is returned. */
function readItems(order, wanted, already) {
  const left = (line, index) => Number(line.qty) - (already.get(String(index + 1)) || 0);
  const lines = itemsOf(order);
  const list = Array.isArray(wanted) && wanted.length ? wanted : lines.map((line, i) => ({ orderItemId: i + 1, quantity: left(line, i) })).filter((i) => i.quantity > 0);
  if (!list.length) throw conflict('A return for this order was already requested.');
  const seen = new Set();
  return list.map((item) => {
    const index = idOf(item.orderItemId ?? item.id, 'order item') - 1;
    const line = lines[index];
    if (!line || seen.has(index)) throw badRequest('Choose the items of this order that you want to return.');
    seen.add(index);
    const quantity = f.int({ min: 1 }).convert(item.quantity ?? 1, 'quantity');
    if (quantity > left(line, index)) throw badRequest(`Only ${Math.max(0, left(line, index))} of ${line.product_name} can be returned.`);
    return { orderItemId: String(index + 1), variantId: line.variant_id ? String(line.variant_id) : null, productName: line.product_name, sku: line.sku, quantity };
  });
}

async function requestReturn(customerId, orderId, body) {
  const { reason, description } = parseFields(body, {
    reason: f.string({ required: true, max: 200, message: 'Please tell us why you are returning this order.' }),
    description: f.string({ max: 2000, nullable: true }),
  });
  return crmTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (order.customer_id !== customerId) throw notFound('Order not found.');
    if (!['DELIVERED', 'COMPLETED'].includes(order.order_status)) throw badRequest('Only delivered orders can be returned.');
    if (order.delivered_at && Date.now() - order.delivered_at.getTime() > RETURN_WINDOW_DAYS * 86400000) {
      throw badRequest(`Orders can be returned within ${RETURN_WINDOW_DAYS} days of delivery.`);
    }
    const items = readItems(order, body?.items, await returnedQuantities(tx, order.id));
    const request = await tx.onlineOrderReturn.create({
      data: {
        order_id: order.id, customer_id: customerId, reason, description, items, refund_amount: paidFor(order, items),
        status_history: [entry(null, 'REQUESTED', null, order.customer_name)],
      },
    });
    await tx.crmNotification.create({ data: { title: 'Return requested', message: `${order.order_no}: ${reason}`, type: 'ONLINE_ORDER' } });
    return toReturn(request);
  });
}

async function listReturns(query) {
  const and = [];
  if (STATUSES.includes(query.status)) and.push({ status: query.status });
  if (query.refundStatus) and.push({ refunds: { some: { status: String(query.refundStatus) } } });
  if (query.search) {
    const contains = { contains: String(query.search), mode: 'insensitive' };
    and.push({ OR: [{ reason: contains }, { order: { order_no: contains } }, { order: { customer_name: contains } }, { order: { customer_mobile: contains } }] });
  }
  const orderBy = { createdAt: query.sortOrder === 'asc' ? 'asc' : 'desc' };
  const { rows, meta } = await findPage(crm.onlineOrderReturn, query, { where: { AND: and }, orderBy, include: DETAIL });
  return { data: rows.map(toAdminReturn), meta };
}

async function stats() {
  const [groups, refunds] = await Promise.all([
    crm.onlineOrderReturn.groupBy({ by: ['status'], _count: true }),
    crm.onlineOrderRefund.groupBy({ by: ['status'], _count: true, _sum: { amount: true } }),
  ]);
  const count = (...statuses) => groups.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count, 0);
  const refund = (status) => refunds.find((r) => r.status === status);
  return {
    totalRequests: groups.reduce((sum, g) => sum + g._count, 0),
    pendingRequests: count('REQUESTED', 'UNDER_REVIEW'),
    approvedReturns: count('APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'INSPECTED', 'COMPLETED', 'REFUNDED'),
    rejectedReturns: count('REJECTED'),
    refundPending: refund('PENDING')?._count || 0,
    refundCompleted: refund('PROCESSED')?._count || 0,
    totalRefundedAmount: refund('PROCESSED')?._sum.amount || 0,
  };
}

async function findReturn(tx, id) {
  const request = await tx.onlineOrderReturn.findUnique({ where: { id }, include: DETAIL });
  if (!request) throw notFound('Return request not found.');
  return request;
}

const getReturn = async (id) => toAdminReturn(await findReturn(crm, id));

/** Moves a return to its next status. `change(tx, request)` may return more columns to save. */
const move = (id, to, { notes, actor }, change = async () => ({})) =>
  crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "OnlineOrderReturn" WHERE id = ${id} FOR UPDATE`;
    const request = await findReturn(tx, id);
    if (!(TRANSITIONS[request.status] || []).includes(to)) {
      throw conflict(`This return is ${request.status.toLowerCase().replace(/_/g, ' ')}, so this step is not possible.`);
    }
    const extra = await change(tx, request);
    await tx.onlineOrderReturn.update({
      where: { id },
      data: {
        status: to,
        ...(notes ? { admin_notes: String(notes).slice(0, 2000) } : {}),
        status_history: [...request.status_history, entry(request.status, to, notes, actor.fullName)],
        ...extra,
      },
    });
    return toAdminReturn(await findReturn(tx, id));
  });

const approve = (id, body, actor) => {
  const { refundAmount } = parseFields(body, { refundAmount: f.number({ min: 0 }) });
  return move(id, 'APPROVED', { notes: body?.adminNotes, actor }, async (_tx, request) => {
    if (refundAmount === undefined) return {};
    if (refundAmount > request.order.grand_total) throw badRequest('The refund cannot be more than the order total.');
    return { refund_amount: money(refundAmount) };
  });
};

const reject = (id, body, actor) => {
  if (!String(body?.adminNotes || '').trim()) throw badRequest('Please give a reason for rejecting this return.');
  return move(id, 'REJECTED', { notes: body.adminNotes, actor });
};

const requestInformation = (id, body, actor) => move(id, 'UNDER_REVIEW', { notes: body?.note || body?.adminNotes, actor });

const schedulePickup = (id, body, actor) => {
  const { pickupScheduledAt } = parseFields(body, { pickupScheduledAt: f.date({ required: true }) });
  return move(id, 'PICKUP_SCHEDULED', { notes: body?.adminNotes, actor }, async () => ({ pickup: { scheduledAt: pickupScheduledAt.toISOString() } }));
};

const isWholeOrder = (order, returns) => {
  const back = returns.flatMap((r) => r.items).reduce((sum, i) => sum + i.quantity, 0);
  return back >= itemsOf(order).reduce((sum, l) => sum + Number(l.qty), 0);
};

const receive = (id, body, actor) =>
  move(id, 'RECEIVED', { notes: body?.adminNotes, actor }, async (tx, request) => {
    const received = await tx.onlineOrderReturn.findMany({ where: { order_id: request.order_id, status: { in: ['RECEIVED', 'INSPECTED', 'REFUNDED', 'COMPLETED'] } } });
    // An order only counts as returned when every item came back.
    if (isWholeOrder(request.order, [...received, request])) {
      await tx.onlineOrder.update({ where: { id: request.order_id }, data: { delivery_status: 'RETURNED' } });
      await recordHistory(tx, request.order, { action: 'RETURNED', newStatus: 'RETURNED', reason: request.reason, actor });
    }
    return {};
  });

/** Inspected goods go back on the shelf of the store that sent them. */
const completeInspection = (id, body, actor) =>
  move(id, 'INSPECTED', { notes: body?.adminNotes, actor }, async (tx, request) => {
    const lines = request.items.filter((i) => i.variantId).map((i) => ({ variantId: Number(i.variantId), qty: i.quantity }));
    if (request.restocked || !lines.length) return {};
    const branch = await stock.resolveBranch(tx, request.order.assigned_branch_id);
    await stock.addStock(tx, {
      lines, branch, info: { type: stock.MOVEMENT.RETURN_RESTOCKED, reference: request.order.order_no, referenceType: 'RETURN', reason: request.reason, actor: actor.fullName },
    });
    return { restocked: true };
  });

/** Records a refund to be paid. A return can have one, and an order never gets back more than was paid. */
async function createRefund(body, actor) {
  const input = parseFields(body, {
    refundAmount: f.number({ required: true, min: 0.01 }),
    refundMethod: f.oneOf(REFUND_METHODS, { default: 'ORIGINAL_PAYMENT' }),
    note: f.string({ max: 1000, nullable: true }),
  });
  const returnId = body.returnRequestId ? idOf(body.returnRequestId, 'return request') : null;
  return crmTransaction(async (tx) => {
    const request = returnId ? await findReturn(tx, returnId) : null;
    if (request && !['RECEIVED', 'INSPECTED'].includes(request.status)) throw conflict('Receive the returned items before refunding them.');
    const order = await lockOrder(tx, request?.order_id ?? idOf(body.orderId, 'order ID'));
    if (!request && order.order_status !== 'CANCELLED') throw conflict('Refund an order through its return request, or cancel the order first.');
    const refunds = await tx.onlineOrderRefund.findMany({ where: { order_id: order.id, status: { in: ['PENDING', 'PROCESSED'] } } });
    if (returnId && refunds.some((r) => r.return_id === returnId)) throw conflict('A refund for this return already exists.');
    const refundable = money(order.paid_amount - refunds.reduce((sum, r) => sum + r.amount, 0));
    if (input.refundAmount > refundable) throw badRequest(`At most ₹${Math.max(0, refundable)} can still be refunded for this order.`);
    const refund = await tx.onlineOrderRefund.create({
      data: {
        order_id: order.id, return_id: returnId, amount: money(input.refundAmount), method: input.refundMethod, notes: input.note, processed_by: actor.fullName,
      },
    });
    return toRefund(refund);
  });
}

/** Store credit is paid out here. Every other method needs a person to confirm that the money was sent. */
async function processRefund(id, body, actor) {
  const input = parseFields(body, { manualConfirmed: f.bool(), gatewayRefundId: f.string({ max: 200, nullable: true }), note: f.string({ max: 1000, nullable: true }) });
  return crmTransaction(async (tx) => {
    const found = await tx.onlineOrderRefund.findUnique({ where: { id } });
    if (!found) throw notFound('Refund not found.');
    const order = await lockOrder(tx, found.order_id);
    const refund = await tx.onlineOrderRefund.findUnique({ where: { id } });
    if (refund.status !== 'PENDING') throw conflict('This refund was already processed.');
    if (refund.method === 'STORE_CREDIT') {
      if (!order.customer_id) throw badRequest('This order has no customer account to add store credit to.');
      await tx.crmCustomer.update({ where: { id: order.customer_id }, data: { credit_balance: { increment: refund.amount } } });
    } else if (!input.manualConfirmed && !input.gatewayRefundId) {
      throw badRequest('No payment gateway sends refunds yet. Send the money yourself, then confirm it here.', { code: 'MANUAL_CONFIRMATION_REQUIRED' });
    }

    const refunded = money(order.refunded_amount + refund.amount);
    const isFull = refunded >= order.paid_amount;
    await tx.onlineOrder.update({
      where: { id: order.id },
      data: { refunded_amount: refunded, payment_status: isFull ? 'REFUNDED' : 'PARTIALLY_REFUNDED' },
    });
    await takeBackPoints(tx, order, refund.amount);
    if (refund.return_id) {
      const request = await findReturn(tx, refund.return_id);
      await tx.onlineOrderReturn.update({
        where: { id: request.id },
        data: { status: 'REFUNDED', status_history: [...request.status_history, entry(request.status, 'REFUNDED', input.note, actor.fullName)] },
      });
    }
    const saved = await tx.onlineOrderRefund.update({
      where: { id },
      data: {
        status: 'PROCESSED', processed_at: new Date(), processed_by: actor.fullName, gateway_refund_id: input.gatewayRefundId, notes: input.note ?? refund.notes,
      },
    });
    return toRefund(saved);
  });
}

/** Points earned on the refunded part are taken back, as far as the customer still has them. */
async function takeBackPoints(tx, order, amount) {
  if (!order.customer_id || !order.loyalty_earned || !order.grand_total) return;
  const customer = await tx.crmCustomer.findUnique({ where: { id: order.customer_id } });
  if (!customer) return;
  const share = Math.round(order.loyalty_earned * Math.min(1, amount / order.grand_total));
  const points = Math.min(customer.loyalty_points, share);
  await loyalty.changePoints(tx, { customerId: customer.id, points: -points, type: 'REVERSED', description: `Refund of ${order.order_no}`, referenceId: order.order_no });
  await tx.crmCustomer.update({ where: { id: customer.id }, data: { total_purchase: { decrement: Math.min(amount, customer.total_purchase) } } });
}

module.exports = {
  toReturn, requestReturn, listReturns, stats, getReturn, approve, reject, requestInformation, schedulePickup, receive, completeInspection,
  createRefund, processRefund,
};
