/** Online orders in the shape the storefront and the ecommerce admin use. */
const { itemsOf } = require('./onlineOrder.service');
const { shopStatus, shopPaymentStatus, SHOP_TRANSITIONS, SHOP_STATUSES } = require('./orderStatus');
const { money } = require('../../common/utils/documentNumber');

const idText = (id) => (id === null || id === undefined ? null : String(id));

/** Orders come from the website, the app and the CRM, which name the address fields differently. */
function toShippingAddress(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  return {
    recipientName: a.fullName ?? a.recipientName ?? a.name ?? null,
    phone: a.phone ?? a.mobileNumber ?? a.mobile ?? null,
    line1: a.line1 ?? a.houseNumber ?? a.address ?? a.street ?? '',
    line2: a.line2 ?? a.streetAddress ?? '',
    landmark: a.landmark ?? '',
    city: a.city ?? '',
    state: a.state ?? '',
    postalCode: a.postalCode ?? a.pincode ?? a.zip ?? '',
    country: a.country ?? 'India',
  };
}

const toItem = (it, index) => {
  const quantity = Number(it.qty) || 1;
  const unitPrice = Number(it.unit_price) || 0;
  return {
    id: String(index + 1),
    variantId: idText(it.variant_id),
    productName: it.product_name,
    sku: it.sku ?? null,
    unitPrice,
    quantity,
    discount: Number(it.discount) || 0,
    lineTotal: Number(it.total ?? money(unitPrice * quantity)),
    variant: {
      id: idText(it.variant_id),
      sku: it.sku ?? null,
      productId: idText(it.product_id),
      size: it.size ?? null,
      color: it.color ?? null,
      title: it.variant_label ?? null,
      product: { id: idText(it.product_id), name: it.product_name, images: it.image_url ? [it.image_url] : [] },
    },
  };
};

/** Fields both sides show. */
const toOrder = (o) => ({
  id: String(o.id),
  orderNumber: o.order_no,
  channel: o.source_channel,
  status: shopStatus(o),
  paymentStatus: shopPaymentStatus(o),
  subtotal: o.subtotal,
  discountTotal: money(o.discount_amount + o.voucher_amount),
  taxTotal: o.tax_amount,
  shippingTotal: o.shipping_charges,
  grandTotal: o.grand_total,
  couponCode: o.coupon_code,
  giftCouponCode: o.voucher_code,
  giftCouponAmount: o.voucher_amount,
  deliveryMethod: o.delivery_method,
  assignmentType:
    o.assigned_by === 'AUTO_SYSTEM'
      ? 'AUTOMATIC'
      : o.assigned_branch_id
        ? 'MANUAL'
        : 'UNASSIGNED',
  assignedBranchId: idText(o.assigned_branch_id),
  assignedBranchName: o.assigned_branch_name || null,
  assignedAt: o.assigned_at || null,
  assignedBy: o.assigned_by || null,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
  items: itemsOf(o).map(toItem),
  payments: [{ id: String(o.id), method: o.payment_mode, provider: null, transactionRef: o.payment_txn_id, amount: o.grand_total, status: shopPaymentStatus(o) }],
  shippingAddress: toShippingAddress(o.delivery_address),
});

const SHOP_STATUS_OF = Object.fromEntries(Object.entries(SHOP_STATUSES).flatMap(([shop, stored]) => stored.map((s) => [s, shop])));

/** The detailed steps joined into the shorter list. Steps that change nothing there are left out. */
function toStatusHistory(history) {
  const entries = [];
  for (const h of [...history].sort((a, b) => a.id - b.id)) {
    const to = SHOP_STATUS_OF[h.new_status] || h.new_status;
    const from = entries.at(-1)?.to ?? null;
    if (to && to !== from) entries.push({ id: String(h.id), from, to, note: h.reason, changedBy: h.actor_name, changedAt: h.createdAt });
  }
  return entries;
}

const toWarehouse = (o) => (o.assigned_branch_id ? { id: String(o.assigned_branch_id), name: o.assigned_branch_name, code: o.assigned_branch_code ?? null } : null);

function toAdminOrder(o) {
  const amountPaid = money(o.paid_amount);
  return {
    ...toOrder(o),
    storeStatus: o.order_status,
    amountPaid,
    outstandingAmount: money(Math.max(0, o.grand_total - amountPaid)),
    refundedAmount: o.refunded_amount,
    allowedTransitions: SHOP_TRANSITIONS[shopStatus(o)] || [],
    customer: { id: idText(o.customer_id), fullName: o.customer_name, email: o.customer_email, phone: o.customer_mobile },
    warehouse: toWarehouse(o),
    invoice: o.invoice_no ? { id: String(o.id), invoiceNumber: o.invoice_no, issuedAt: o.invoice_issued_at } : null,
    delivery: o.delivery_status || o.delivery_agent_name
      ? { status: o.delivery_status, agentName: o.delivery_agent_name, dispatchedAt: o.dispatched_at, deliveredAt: o.delivered_at }
      : null,
    cancelReason: o.cancel_reason,
    customerNote: o.special_instructions,
    internalNotes: o.internal_notes,
  };
}

module.exports = { toOrder, toAdminOrder, toStatusHistory, toShippingAddress };
