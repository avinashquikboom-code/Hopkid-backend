/** Orders that customers place and follow in the online store. */
const { crm } = require('../../database');
const { ApiError, badRequest, notFound } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { findPage } = require('../../common/http/pagination');
const payments = require('../settings/payment.service');
const { quote } = require('../settings/shipping.service');
const { getSettings } = require('../settings/store.service');
const { clearCart } = require('../cart/cart.service');
const { channelCode } = require('../coupons/coupon.rules');
const { placeOrder, cancelOrder } = require('./onlineOrder.service');
const { toOrder, toStatusHistory } = require('./order.presenter');

const ADDRESS = {
  fullName: f.string({ required: true, max: 150, message: 'Please enter the name for the delivery address.' }),
  phone: f.string({ required: true, max: 20, pattern: /(\d\D*){10}/, message: 'Please enter a valid 10-digit mobile number.' }),
  line1: f.string({ required: true, max: 300, message: 'Please enter the delivery address.' }),
  line2: f.string({ max: 300, default: '' }),
  landmark: f.string({ max: 300, default: '' }),
  city: f.string({ required: true, max: 100 }),
  state: f.string({ required: true, max: 100 }),
  postalCode: f.string({ required: true, pattern: /^\d{6}$/, message: 'Please enter a valid 6-digit Indian PIN code.' }),
};

function readAddress(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('Please choose a delivery address.');
  const address = parseFields(
    { ...raw, fullName: raw.fullName ?? raw.recipientName ?? raw.name, phone: raw.phone ?? raw.mobileNumber, postalCode: raw.postalCode ?? raw.pincode },
    ADDRESS
  );
  // The CRM reads the PIN code as `pincode`.
  return { ...address, pincode: address.postalCode };
}

async function place(customer, body = {}, requestId) {
  const store = await getSettings('general');
  if (store.maintenanceMode) throw new ApiError(503, 'The store is closed for maintenance. Please try again later.');
  const address = readAddress(body.shippingAddress);
  const method = await payments.findEnabledMethod(body.paymentMethod);
  const deliveryMethod = String(body.deliveryMethod || 'standard').toLowerCase();

  const { order, duplicate } = await placeOrder(
    {
      items: body.items,
      customer: { id: customer.id, name: customer.name || address.fullName, mobile: address.phone, email: customer.email },
      address,
      channel: channelCode(body.channel),
      paymentMode: method.code,
      deliveryMethod,
      couponCode: body.couponCode,
      voucherCode: body.giftCouponCode,
      idempotencyKey: body.idempotencyKey,
      instructions: f.string({ max: 1000 }).convert(body.instructions ?? '', 'instructions') || null,
    },
    {
      storefront: true,
      requestId,
      checkTotal: (total) => payments.assertAmountAllowed(method, total),
      shipping: async (cartValue) =>
        (await quote({ methodCode: deliveryMethod, cartValue, pincode: address.postalCode, city: address.city, state: address.state })).shippingCharge,
    }
  );
  if (!duplicate) await clearCart(customer.id);
  return { order: toOrder(order), duplicate };
}

async function list(customerId, query) {
  const { rows, meta } = await findPage(crm.onlineOrder, query, { where: { customer_id: customerId }, orderBy: { id: 'desc' }, defaultLimit: 50 });
  return { data: rows.map(toOrder), meta };
}

async function get(customerId, idOrNumber) {
  const key = String(idOrNumber);
  const order = await crm.onlineOrder.findFirst({
    where: { customer_id: customerId, ...(/^\d{1,9}$/.test(key) ? { id: Number(key) } : { order_no: key }) },
    include: { history: true, returns: { orderBy: { id: 'desc' } } },
  });
  if (!order) throw notFound('Order not found.');
  return {
    ...toOrder(order),
    // Names of staff stay internal.
    statusHistory: toStatusHistory(order.history).map(({ changedBy, note, ...entry }) => entry),
    returns: order.returns.map((r) => ({ id: String(r.id), status: r.status, reason: r.reason, refundAmount: r.refund_amount, createdAt: r.createdAt })),
  };
}

async function cancel(customerId, idOrNumber, body = {}, requestId = null) {
  const key = String(idOrNumber);
  const existing = await crm.onlineOrder.findFirst({
    where: { customer_id: customerId, ...(/^\d{1,9}$/.test(key) ? { id: Number(key) } : { order_no: key }) },
    select: { id: true },
  });
  if (!existing) throw notFound('Order not found.');
  const reason = f.string({ max: 1000 }).convert(body.reason ?? '', 'reason') || 'Cancelled by customer';
  const items = Array.isArray(body.items) && body.items.length > 0 ? body.items : null;
  const result = await cancelOrder(
    existing.id,
    { items, reason },
    { actor: { id: customerId, name: 'Customer', domain: 'CUSTOMER' }, requestId, isCustomer: true }
  );
  return {
    ...toOrder(result.order),
    alreadyCancelled: result.alreadyCancelled,
    partial: result.partial,
    stockRestored: result.restored,
  };
}

module.exports = { place, list, get, cancel };
