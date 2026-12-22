/**
 * Online order statuses. The database keeps the detailed steps that the CRM and the stores
 * work with. The ecommerce admin and the customer see a shorter list, mapped here.
 */
const ORDER_STATUSES = [
  'PENDING_STORE_ASSIGNMENT', 'ASSIGNED_TO_STORE', 'ACCEPTED_BY_STORE', 'PREPARING', 'PACKED', 'READY_FOR_DISPATCH',
  'DISPATCHED', 'DELIVERED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REASSIGNMENT_PENDING',
];

const ALLOWED_TRANSITIONS = {
  PENDING_STORE_ASSIGNMENT: ['ASSIGNED_TO_STORE', 'CANCELLED'],
  ASSIGNED_TO_STORE: ['ACCEPTED_BY_STORE', 'REJECTED', 'REASSIGNMENT_PENDING', 'ASSIGNED_TO_STORE', 'CANCELLED'],
  REASSIGNMENT_PENDING: ['ASSIGNED_TO_STORE', 'CANCELLED'],
  REJECTED: ['ASSIGNED_TO_STORE', 'REASSIGNMENT_PENDING', 'CANCELLED'],
  ACCEPTED_BY_STORE: ['PREPARING', 'CANCELLED', 'ASSIGNED_TO_STORE'],
  PREPARING: ['PACKED', 'CANCELLED'],
  PACKED: ['READY_FOR_DISPATCH', 'CANCELLED'],
  READY_FOR_DISPATCH: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

/** Shop status -> stored statuses. */
const SHOP_STATUSES = {
  PENDING: ['PENDING_STORE_ASSIGNMENT', 'REASSIGNMENT_PENDING', 'REJECTED'],
  CONFIRMED: ['ASSIGNED_TO_STORE', 'ACCEPTED_BY_STORE'],
  PROCESSING: ['PREPARING'],
  PACKED: ['PACKED', 'READY_FOR_DISPATCH'],
  SHIPPED: ['DISPATCHED'],
  DELIVERED: ['DELIVERED', 'COMPLETED'],
  CANCELLED: ['CANCELLED'],
};

const SHOP_STATUS_OF = Object.fromEntries(Object.entries(SHOP_STATUSES).flatMap(([shop, stored]) => stored.map((s) => [s, shop])));

const shopStatus = (order) => {
  if (order.delivery_status === 'RETURNED') return order.payment_status === 'REFUNDED' ? 'REFUNDED' : 'RETURNED';
  if (order.order_status === 'DISPATCHED' && order.delivery_status === 'OUT_FOR_DELIVERY') return 'OUT_FOR_DELIVERY';
  return SHOP_STATUS_OF[order.order_status] || 'PENDING';
};

const notReturned = { OR: [{ delivery_status: null }, { delivery_status: { not: 'RETURNED' } }] };

/** Prisma filter for a shop status. */
const shopStatusWhere = (status) => {
  switch (status) {
    case 'RETURNED':
      return { delivery_status: 'RETURNED', payment_status: { not: 'REFUNDED' } };
    case 'REFUNDED':
      return { delivery_status: 'RETURNED', payment_status: 'REFUNDED' };
    case 'OUT_FOR_DELIVERY':
      return { order_status: 'DISPATCHED', delivery_status: 'OUT_FOR_DELIVERY' };
    case 'SHIPPED':
      return { order_status: 'DISPATCHED', OR: [{ delivery_status: null }, { delivery_status: { not: 'OUT_FOR_DELIVERY' } }] };
    default:
      return { order_status: { in: SHOP_STATUSES[status] || [] }, ...notReturned };
  }
};

const SHOP_TRANSITIONS = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['PACKED', 'CANCELLED'],
  PACKED: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['OUT_FOR_DELIVERY', 'DELIVERED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  RETURNED: [],
  REFUNDED: [],
};

/** Stored steps to walk through to reach a shop status. ASSIGNED_TO_STORE picks a branch. */
const STEPS = ['ASSIGNED_TO_STORE', 'ACCEPTED_BY_STORE', 'PREPARING', 'PACKED', 'READY_FOR_DISPATCH', 'DISPATCHED', 'DELIVERED'];
const STEP_TARGET = { CONFIRMED: 'ACCEPTED_BY_STORE', PROCESSING: 'PREPARING', PACKED: 'PACKED', SHIPPED: 'DISPATCHED', OUT_FOR_DELIVERY: 'DISPATCHED', DELIVERED: 'DELIVERED' };

const stepsTo = (storedStatus, shopTarget) => {
  const from = STEPS.indexOf(storedStatus); // -1 while no store has the order
  return STEPS.slice(from + 1, STEPS.indexOf(STEP_TARGET[shopTarget]) + 1);
};

const PAYMENT_STATUS_OF = { COD_PENDING: 'PENDING', PENDING: 'PENDING', DUE: 'PENDING', PARTIAL: 'PARTIAL', PAID: 'PAID', FAILED: 'FAILED', REFUNDED: 'REFUNDED', PARTIALLY_REFUNDED: 'PAID' };
const shopPaymentStatus = (order) => PAYMENT_STATUS_OF[String(order.payment_status).toUpperCase()] || 'PENDING';
const paymentStatusWhere = (status) => ({
  payment_status: { in: Object.keys(PAYMENT_STATUS_OF).filter((k) => PAYMENT_STATUS_OF[k] === status) },
});

module.exports = {
  ORDER_STATUSES, ALLOWED_TRANSITIONS, SHOP_STATUSES, SHOP_TRANSITIONS,
  shopStatus, shopStatusWhere, stepsTo, shopPaymentStatus, paymentStatusWhere,
};
