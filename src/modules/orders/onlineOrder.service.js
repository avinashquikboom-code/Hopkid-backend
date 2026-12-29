/**
 * Online orders: placing them, sending them to a store, and moving them through their steps.
 * The storefront, the ecommerce admin, the CRM, the POS and the delivery app all use this file,
 * so stock, coupons, payments and history are handled the same way everywhere.
 */
const { crm, crmPool, crmTransaction } = require('../../database');
const { badRequest, conflict, forbidden, notFound, ApiError } = require('../../common/http/errors');
const { money } = require('../../common/utils/documentNumber');
const stock = require('../inventory/stock.service');
const coupons = require('../coupons/coupon.service');
const { redeemVoucher, refundVoucher } = require('../coupons/voucher.service');
const loyalty = require('../loyalty/loyalty.service');
const { ORDER_STATUSES, ALLOWED_TRANSITIONS, SHOP_TRANSITIONS, shopStatus, stepsTo } = require('./orderStatus');
const { AUTO_ASSIGN_ACTOR, tryAutoAssignStore } = require('./autoAssign.service');

const PREPAID_MODES = ['PREPAID', 'RAZORPAY', 'UPI', 'CARD', 'ONLINE', 'NETBANKING', 'WALLET'];
const REASON_REQUIRED = ['REJECTED', 'CANCELLED'];
const CLOSED = ['COMPLETED', 'CANCELLED', 'DELIVERED'];

const isUnrestrictedAdmin = (user) => {
  const role = String(user?.roleName || user?.role || '').toLowerCase();
  return role.includes('super admin') || role === 'admin' || role === 'owner';
};

const itemsOf = (order) => (Array.isArray(order.items) ? order.items : []);
const stockLines = (order) =>
  itemsOf(order)
    .filter((it) => it.variant_id)
    .map((it) => ({ variantId: Number(it.variant_id), qty: Math.max(1, Math.trunc(Number(it.qty)) || 1) }));

const actorName = (actor) => actor?.name || actor?.fullName || actor?.username || 'System';
const stockInfo = (order, actor) => ({ reference: order.order_no, referenceType: 'ONLINE_ORDER', actor: actorName(actor) });

const recordHistory = (tx, order, { action, newStatus, reason, branch, actor, requestId }) =>
  tx.onlineOrderAssignmentHistory.create({
    data: {
      order_id: order.id,
      from_branch_id: order.assigned_branch_id,
      from_branch_name: order.assigned_branch_name,
      to_branch_id: branch?.id ?? order.assigned_branch_id,
      to_branch_name: branch?.name ?? order.assigned_branch_name,
      action,
      previous_status: order.order_status ?? null,
      new_status: newStatus,
      reason: reason || null,
      // Ecommerce admins live in another table, so their id would point at the wrong CRM user.
      actor_id: actor?.domain === 'ECOM_ADMIN' ? null : actor?.id ?? null,
      actor_name: actorName(actor),
      request_id: requestId || null,
    },
  });

const notifyStaff = (tx, title, message) =>
  tx.crmNotification.create({ data: { title, message, type: 'ONLINE_ORDER' } });

/** Reads the order with its row locked until the transaction ends. */
async function lockOrder(tx, id) {
  const orderId = Number(id);
  if (!Number.isInteger(orderId)) throw badRequest('Invalid order ID.');
  await tx.$queryRaw`SELECT id FROM "OnlineOrder" WHERE id = ${orderId} FOR UPDATE`;
  const order = await tx.onlineOrder.findUnique({ where: { id: orderId } });
  if (!order) throw notFound('Online order not found');
  return order;
}

// Placing an order ----------------------------------------------------------------------------

const variantLabel = (v) => [v.size_name, v.color_name].filter(Boolean).join(' / ') || null;

/** A line priced from the catalogue. Prices sent by the client are never used for known variants. */
function catalogueLine(variant, qty, discount = 0) {
  const lineTotal = money(Math.max(0, variant.selling_price * qty - discount));
  return {
    variant_id: variant.id,
    product_id: variant.product_id,
    sku: variant.item_code,
    product_name: variant.product_name,
    variant_label: variantLabel(variant),
    size: variant.size_name,
    color: variant.color_name,
    image_url: variant.product.images[0]?.url || null,
    qty,
    unit_price: money(variant.selling_price),
    mrp: money(variant.mrp),
    discount: money(discount),
    tax_rate: variant.tax_rate,
    total: lineTotal,
  };
}

/** Staff may add an item that is not in the catalogue. */
const customLine = (raw, qty) => {
  const unitPrice = money(Math.max(0, Number(raw.unit_price ?? raw.price ?? raw.selling_price) || 0));
  const discount = money(Math.max(0, Number(raw.discount) || 0));
  return {
    variant_id: null,
    sku: raw.sku || raw.item_code || null,
    product_name: raw.product_name || raw.name || 'Item',
    variant_label: raw.variant_label || raw.variant || null,
    image_url: raw.image_url || raw.image || null,
    qty,
    unit_price: unitPrice,
    discount,
    tax_rate: Number(raw.tax_rate) || 0,
    total: money(Math.max(0, unitPrice * qty - discount)),
  };
};

async function buildLines(tx, rawItems, { storefront }) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw badRequest('Order must contain at least one item');
  if (rawItems.length > 100) throw badRequest('An order can have at most 100 different items.');

  const ids = rawItems.map((it) => Number(it.variant_id ?? it.variantId) || 0);
  // Locked in id order, so that two customers can't both get the last piece.
  await tx.$queryRaw`SELECT id FROM "CrmVariant" WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`;
  const variants = await tx.crmVariant.findMany({
    where: { id: { in: ids.filter(Boolean) } },
    include: { product: { include: { images: { orderBy: { position: 'asc' }, take: 1 } } } },
  });
  const byId = new Map(variants.map((v) => [v.id, v]));

  const lines = [];
  const facts = [];
  for (const [i, raw] of rawItems.entries()) {
    const qty = Number(raw.qty ?? raw.quantity ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw badRequest('Item quantity must be between 1 and 999.');
    const variant = byId.get(ids[i]);
    if (!variant && (storefront || ids[i])) throw badRequest('One of the items is no longer available. Please remove it from your cart.');
    if (!variant) {
      const line = customLine(raw, qty);
      lines.push(line);
      facts.push({ quantity: qty, unitPrice: line.unit_price, lineTotal: line.total });
      continue;
    }
    if (storefront) assertBuyable(variant, qty);
    const line = catalogueLine(variant, qty, storefront ? 0 : Math.max(0, Number(raw.discount) || 0));
    lines.push(line);
    facts.push({
      categoryId: variant.product.category_id, brandId: variant.product.brand_id, quantity: qty, unitPrice: line.unit_price, lineTotal: line.total,
    });
  }
  return { lines, facts };
}

function assertBuyable(variant, qty) {
  const { product } = variant;
  if (!variant.active || !product.active || product.status !== 'ACTIVE') {
    throw badRequest(`${product.name} is no longer available. Please remove it from your cart.`);
  }
  if (product.track_inventory && !product.allow_backorders && variant.stock_qty < qty) {
    const left = Math.max(0, variant.stock_qty);
    throw conflict(left ? `Only ${left} left of ${product.name}.` : `${product.name} is out of stock.`, { code: 'INSUFFICIENT_STOCK' });
  }
}

/** Prices include GST. A discount on the whole order lowers the tax of every line equally. */
const includedTax = (lines, orderDiscount) => {
  const total = lines.reduce((sum, l) => sum + l.total, 0);
  const share = total > 0 ? Math.max(0, total - orderDiscount) / total : 0;
  return money(lines.reduce((sum, l) => sum + (l.total * share * l.tax_rate) / (100 + l.tax_rate), 0));
};

async function findDuplicate(tx, key, customerId) {
  if (!key) return null;
  const existing = await tx.onlineOrder.findUnique({ where: { idempotency_key: key } });
  if (existing && customerId && existing.customer_id !== customerId) throw conflict('This order was already submitted.');
  return existing;
}

/**
 * input: { items, customer: { id, name, mobile, email }, address, channel, paymentMode, deliveryMethod,
 *          couponCode, voucherCode, idempotencyKey, instructions }
 * shipping: (cartValue) => charge. storefront: true applies the rules for customers.
 * checkTotal: (grandTotal) => void may refuse the order.
 */
async function placeOrder(input, { storefront = false, shipping = async () => 0, checkTotal = () => {}, actor = null, requestId = null } = {}) {
  const key = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 200) : null;
  const customerId = input.customer?.id ? Number(input.customer.id) : null;

  try {
    return await crmTransaction(async (tx) => {
      const duplicate = await findDuplicate(tx, key, storefront ? customerId : null);
      if (duplicate) return { order: duplicate, duplicate: true };

      const { lines, facts } = await buildLines(tx, input.items, { storefront });
      const gross = money(lines.reduce((sum, l) => sum + l.unit_price * l.qty, 0));
      const lineDiscounts = money(lines.reduce((sum, l) => sum + l.discount, 0));
      const itemsTotal = money(gross - lineDiscounts);

      let coupon = null;
      if (input.couponCode) {
        coupon = await coupons.lockAndEvaluate(tx, { code: input.couponCode, lines: facts, customerId, channel: input.channel });
      }
      const couponDiscount = coupon?.discountTotal || 0;
      const shippingCharges = coupon?.freeShipping ? 0 : money(await shipping(itemsTotal));
      const beforeVoucher = money(itemsTotal - couponDiscount + shippingCharges);
      const voucher = input.voucherCode ? await redeemVoucher(tx, input.voucherCode, beforeVoucher) : null;
      const grandTotal = money(beforeVoucher - (voucher?.amount || 0));
      checkTotal(grandTotal);

      const paymentMode = String(input.paymentMode || 'COD').toUpperCase();
      const nothingToPay = grandTotal === 0;
      let paymentStatus = PREPAID_MODES.includes(paymentMode) ? 'PENDING' : 'COD_PENDING';
      if (nothingToPay) paymentStatus = 'PAID';
      else if (!storefront && input.paymentStatus) paymentStatus = String(input.paymentStatus).toUpperCase();
      else if (!storefront && paymentStatus === 'PENDING' && input.paymentTxnId) paymentStatus = 'PAID';

      const [{ id }] = await tx.$queryRaw`SELECT nextval(pg_get_serial_sequence('"OnlineOrder"', 'id'))::int AS id`;
      const orderNo = `ONL-${new Date().getFullYear()}-${String(id).padStart(4, '0')}`;

      // Strict conditional auto-assignment: assign ONLY when exactly ONE active store can fulfil all lines.
      const autoAssign = await tryAutoAssignStore(tx, {
        orderNo,
        lines,
        actor: actor || { name: input.customer?.name || 'Online Customer' },
        requestId,
      });
      const held = autoAssign.assigned
        ? autoAssign.orderFields
        : autoAssign.outcome === 'MANUAL_NO_ELIGIBLE_STORE'
          ? { stock_reserved: false }
          : await holdStock(tx, { order_no: orderNo, items: lines }, actor || { name: input.customer?.name || 'Online Customer' });
      const order = await tx.onlineOrder.create({
        data: {
          ...held,
          id,
          order_no: orderNo,
          idempotency_key: key,
          source_channel: String(input.channel || 'WEBSITE').toUpperCase(),
          customer_id: customerId,
          customer_name: String(input.customer?.name || 'Online Customer').trim(),
          customer_mobile: input.customer?.mobile || null,
          customer_email: input.customer?.email || null,
          delivery_address: input.address || {},
          items: lines,
          subtotal: gross,
          discount_amount: money(lineDiscounts + couponDiscount),
          coupon_code: coupon?.coupon.code || null,
          coupon_discount: couponDiscount,
          voucher_code: voucher?.code || null,
          voucher_amount: voucher?.amount || 0,
          shipping_charges: shippingCharges,
          delivery_method: input.deliveryMethod || null,
          tax_amount: includedTax(lines, couponDiscount),
          grand_total: grandTotal,
          payment_mode: paymentMode,
          payment_status: paymentStatus,
          payment_txn_id: storefront ? null : input.paymentTxnId || null,
          paid_amount: paymentStatus === 'PAID' ? grandTotal : 0,
          special_instructions: input.instructions || null,
        },
      });
      if (coupon) {
        await coupons.recordRedemption(tx, {
          coupon: coupon.coupon, customerId, orderId: order.id, channel: input.channel, discountAmount: couponDiscount,
        });
      }
      await recordHistory(tx, { ...order, order_status: null }, {
        action: autoAssign.assigned ? 'AUTO_ASSIGNED' : 'CREATED',
        newStatus: order.order_status,
        reason: autoAssign.assigned
          ? `Automatically assigned to sole eligible store: ${autoAssign.branch.name}`
          : autoAssign.outcome === 'MANUAL_MULTIPLE_ELIGIBLE'
            ? `Manual assignment required (${autoAssign.eligibleCount} eligible stores)`
            : autoAssign.outcome === 'MANUAL_NO_ELIGIBLE_STORE'
              ? 'Manual assignment required (no single store has complete stock)'
              : null,
        branch: autoAssign.branch || null,
        actor: autoAssign.assigned ? { name: AUTO_ASSIGN_ACTOR } : (actor || { name: order.customer_name }),
        requestId,
      });
      await notifyStaff(
        tx,
        autoAssign.assigned ? `Order Auto-Assigned: ${order.order_no}` : 'New Online Order',
        autoAssign.assigned
          ? `${order.order_no} (${order.customer_name}) was automatically assigned to ${autoAssign.branch.name}. [Order #${order.id} · ${autoAssign.branch.name}]`
          : `${order.order_no} (${order.customer_name}) awaits manual store assignment. [Order #${order.id}]`
      );
      return { order, duplicate: false };
    });
  } catch (err) {
    // Two identical submits at the same moment: the second one gets the order the first one made.
    if (err.code === 'P2002' && key) {
      const existing = await findDuplicate(crm, key, storefront ? customerId : null);
      if (existing) return { order: existing, duplicate: true };
    }
    throw err;
  }
}

/** Order entered by staff, with the snake_case or camelCase payload the CRM API always took. */
function createOnlineOrder(payload, context = {}) {
  const pick = (snake, camel) => payload[snake] ?? payload[camel];
  const shippingCharges = Math.max(0, Number(pick('shipping_charges', 'shippingCharges')) || 0);
  return placeOrder(
    {
      items: payload.items,
      customer: {
        id: pick('customer_id', 'customerId'),
        name: pick('customer_name', 'customerName'),
        mobile: pick('customer_mobile', 'customerMobile'),
        email: pick('customer_email', 'customerEmail'),
      },
      address: pick('delivery_address', 'deliveryAddress'),
      channel: pick('source_channel', 'sourceChannel'),
      paymentMode: pick('payment_mode', 'paymentMode'),
      paymentStatus: pick('payment_status', 'paymentStatus'),
      paymentTxnId: pick('payment_txn_id', 'paymentTxnId'),
      idempotencyKey: pick('idempotency_key', 'idempotencyKey'),
      instructions: pick('special_instructions', 'specialInstructions'),
    },
    { ...context, shipping: async () => shippingCharges }
  );
}

// Moving an order through its steps -----------------------------------------------------------

/** Free stock for the order. Stock of other branches counts, because assigning moves it over. */
async function checkOrderStockForBranch(tx, order, branchId) {
  const availability = [];
  const items = itemsOf(order);
  const ids = [...new Set(items.filter((it) => it.variant_id).map((it) => Number(it.variant_id)))];
  const found = ids.length
    ? await tx.crmVariant.findMany({ where: { id: { in: ids } }, include: { inventory: true, product: { select: { allow_backorders: true, track_inventory: true } } } })
    : [];
  const variants = new Map(found.map((v) => [v.id, v]));
  for (const it of items) {
    const required = Number(it.qty) || 1;
    const variant = it.variant_id ? variants.get(Number(it.variant_id)) : null;
    if (!variant) {
      availability.push({ variant_id: it.variant_id ?? null, sku: it.sku ?? null, product_name: it.product_name, required, available: null, ok: true });
      continue;
    }
    const level = variant.inventory.find((l) => l.branch_id === Number(branchId));
    // What this order already holds is available to it.
    const held = order.stock_reserved && !order.stock_deducted ? required : 0;
    const available = variant.stock_qty + held;
    availability.push({
      variant_id: variant.id,
      sku: variant.item_code,
      product_name: variant.product_name,
      branch_id: branchId ?? null,
      required,
      available,
      branch_available: level ? level.on_hand - level.reserved : 0,
      // Backorders may be assigned without stock. They are then sent without a reservation.
      ok: available >= required || variant.product.allow_backorders || !variant.product.track_inventory,
    });
  }
  const unavailable = availability.filter((a) => !a.ok);
  const canReserve = availability.every((a) => a.available === null || a.available >= a.required);
  return { ok: unavailable.length === 0, canReserve, availability, unavailable };
}

/** Holds the goods of a new order, so that nobody else can buy them while it waits for a store. */
async function holdStock(tx, order, actor) {
  if (!stockLines(order).length || !(await checkOrderStockForBranch(tx, order, null)).canReserve) return { stock_reserved: false };
  const branch = await branchWithMostStock(tx, order);
  await stock.reserveStock(tx, { lines: stockLines(order), branch, info: stockInfo(order, actor) });
  return { stock_reserved: true, stock_branch_id: branch.id };
}

/** Orders from before stock_branch_id existed hold their stock in the store they are assigned to. */
const holdingBranchId = (order) => order.stock_branch_id ?? order.assigned_branch_id;

/** Remaining uncancelled stock lines for an order (respects prior partial cancellations). */
const remainingStockLines = (order) =>
  itemsOf(order)
    .filter((it) => it.variant_id)
    .map((it) => {
      const ordered = Math.max(1, Math.trunc(Number(it.qty)) || 1);
      const cancelled = Math.max(0, Math.trunc(Number(it.cancelled_qty) || 0));
      return { variantId: Number(it.variant_id), qty: Math.max(0, ordered - cancelled) };
    })
    .filter((l) => l.qty > 0);

/**
 * Restores deducted stock or releases reserved stock back to the order's EXACT original branch.
 * Never falls back to a default warehouse or the logged-in user's branch.
 * Idempotent via `cancelRef` checked in CrmStockMovement inside the caller's transaction.
 */
async function restoreOrderStockOnCancel(tx, order, { lines, actor, cancelRef, reason }) {
  const mode = order.stock_deducted ? 'DEDUCTED' : order.stock_reserved ? 'RESERVED' : null;
  if (!mode) return { restored: [], skipped: [], mode: null, branchId: null };

  const branchId = holdingBranchId(order);
  if (!branchId) {
    throw badRequest(`Cannot restore stock for order ${order.order_no}: original assigned branch is missing.`);
  }
  const targetLines = (lines || remainingStockLines(order)).filter((l) => l.variantId && Number(l.qty) > 0);
  if (!targetLines.length) return { restored: [], skipped: [], mode, branchId };

  const branch = await tx.crmBranch.findUnique({ where: { id: Number(branchId) } });
  if (!branch) {
    throw badRequest(`Original branch (#${branchId}) for order ${order.order_no} no longer exists.`);
  }

  const result = await stock.restoreCancelledStock(tx, {
    lines: targetLines,
    branch,
    mode,
    info: {
      reference: cancelRef || `CANCEL:${order.order_no}:FULL`,
      referenceType: 'ORDER_CANCELLATION',
      reason: reason || `Stock restored on cancellation of ${order.order_no}`,
      actor: actorName(actor),
    },
  });
  return { ...result, mode, branchId: branch.id, branchName: branch.name };
}

async function releaseReservation(tx, order, actor) {
  if (!order.stock_reserved || order.stock_deducted || !holdingBranchId(order)) return;
  const branch = await tx.crmBranch.findUnique({ where: { id: Number(holdingBranchId(order)) } });
  if (!branch) return;
  await stock.releaseStock(tx, { lines: remainingStockLines(order), branch, info: stockInfo(order, actor) });
}

async function assignStep(tx, order, { branchId, reason, force, actor, requestId }) {
  if (CLOSED.includes(order.order_status)) {
    throw badRequest(`Cannot assign store when order status is ${order.order_status}`);
  }
  const branch = await tx.crmBranch.findUnique({ where: { id: branchId } });
  if (!branch?.active) throw badRequest('Selected branch is inactive or does not exist');

  const stockCheck = await checkOrderStockForBranch(tx, order, branch.id);
  if (!stockCheck.ok && !force) {
    throw new ApiError(409, 'Insufficient stock in the selected branch for one or more items', {
      code: 'INSUFFICIENT_STOCK',
      details: { unavailable: stockCheck.unavailable, availability: stockCheck.availability },
    });
  }

  const isMove = Boolean(order.assigned_branch_id) && order.assigned_branch_id !== branch.id;
  let reserved = order.stock_reserved;
  if (!order.stock_deducted) {
    if (reserved && holdingBranchId(order) !== branch.id) {
      await releaseReservation(tx, order, actor);
      reserved = false;
    }
    if (!reserved && stockCheck.canReserve) {
      await stock.reserveStock(tx, { lines: stockLines(order), branch, info: stockInfo(order, actor) });
      reserved = true;
    }
  }

  const updated = await tx.onlineOrder.update({
    where: { id: order.id },
    data: {
      assigned_branch_id: branch.id,
      assigned_branch_name: branch.name,
      assigned_at: new Date(),
      assigned_by: actorName(actor),
      order_status: 'ASSIGNED_TO_STORE',
      rejection_reason: null,
      stock_reserved: reserved,
      stock_branch_id: reserved ? branch.id : null,
    },
  });
  await recordHistory(tx, order, {
    action: isMove ? 'REASSIGNED' : 'ASSIGNED',
    newStatus: 'ASSIGNED_TO_STORE',
    reason: reason || `${isMove ? 'Reassigned' : 'Assigned'} by ${actorName(actor)}`,
    branch,
    actor,
    requestId,
  });
  await notifyStaff(tx, `Order Assigned: ${order.order_no}`, `${order.customer_name} · ₹${order.grand_total} assigned to ${branch.name}. [Order #${order.id} · ${branch.name}]`);
  return { order: updated, branch, stockCheck };
}

/** Stock leaves the store. An order that was forced through without a reservation takes what there is. */
async function dispatchStock(tx, order, actor) {
  if (order.stock_deducted) return;
  const branch = await stock.resolveBranch(tx, order.assigned_branch_id);
  const work = { lines: stockLines(order), branch, info: stockInfo(order, actor) };
  if (order.stock_reserved) await stock.fulfilStock(tx, work);
  else await stock.sellStock(tx, work);
}

/** Cash is collected on delivery, points are earned, and the customer's totals grow. */
async function completeSale(tx, order) {
  const changes = {};
  if (order.payment_status === 'COD_PENDING') Object.assign(changes, { payment_status: 'PAID', paid_amount: order.grand_total });
  const customer = order.customer_id ? await tx.crmCustomer.findUnique({ where: { id: order.customer_id } }) : null;
  if (customer) {
    changes.loyalty_earned = await loyalty.earn(tx, { customerId: customer.id, amount: order.grand_total, referenceId: order.order_no });
    await tx.crmCustomer.update({ where: { id: customer.id }, data: { total_purchase: { increment: order.grand_total } } });
  }
  return changes;
}

const ACTIONS = { ACCEPTED_BY_STORE: 'ACCEPTED', REJECTED: 'REJECTED', CANCELLED: 'CANCELLED' };

async function statusStep(tx, order, { status, reason, actor, requestId }) {
  if (!(ALLOWED_TRANSITIONS[order.order_status] || []).includes(status)) {
    throw badRequest(`Cannot transition order from ${order.order_status} to ${status}`);
  }
  if (status === 'ASSIGNED_TO_STORE') throw badRequest('Choose a store to assign this order to.');

  const data = { order_status: status };
  if (status === 'REJECTED') {
    data.rejection_reason = reason;
    // Release/restore the rejecting store's stock so it is not locked up; next reassignment will reserve on the new store.
    await restoreOrderStockOnCancel(tx, order, {
      lines: remainingStockLines(order),
      actor,
      cancelRef: `REJECT:${order.order_no}:${order.id}:${Date.now()}`,
      reason: reason || `Order rejected by store (${order.order_no})`,
    });
    Object.assign(data, { stock_reserved: false, stock_deducted: false, stock_branch_id: null });
  }
  if (status === 'CANCELLED') {
    data.cancel_reason = reason;
    const cancelRef = `CANCEL:${order.order_no}:FULL`;
    const restoration = await restoreOrderStockOnCancel(tx, order, {
      lines: remainingStockLines(order),
      actor,
      cancelRef,
      reason: reason || `Order cancelled (${order.order_no})`,
    });
    const restoredMap = new Map(restoration.restored.map((r) => [r.variantId, r.qty]));
    data.items = itemsOf(order).map((it) => {
      const ordered = Math.max(1, Math.trunc(Number(it.qty)) || 1);
      const prevRestored = Math.max(0, Math.trunc(Number(it.stock_restored_qty) || 0));
      const added = it.variant_id ? restoredMap.get(Number(it.variant_id)) || 0 : 0;
      return {
        ...it,
        cancelled_qty: ordered,
        item_status: 'CANCELLED',
        stock_restored_qty: prevRestored + added,
      };
    });
    Object.assign(data, { stock_reserved: false, stock_deducted: false, stock_branch_id: null });
    await coupons.reverseRedemption(tx, { order_id: order.id });
    await refundVoucher(tx, order.voucher_code, order.voucher_amount);
  }
  if (status === 'DISPATCHED') {
    await dispatchStock(tx, order, actor);
    Object.assign(data, { stock_deducted: true, dispatched_at: new Date() });
  }
  if (status === 'DELIVERED') {
    Object.assign(data, { delivered_at: new Date(), delivery_status: 'DELIVERED' }, await completeSale(tx, order));
  }

  const updated = await tx.onlineOrder.update({ where: { id: order.id }, data });
  await recordHistory(tx, order, { action: ACTIONS[status] || 'STATUS_CHANGE', newStatus: status, reason, actor, requestId });
  return updated;
}

/**
 * Cancels an entire order or specific line items inside a single DB transaction.
 * Restores deducted stock or releases reserved stock back to the order's original assigned branch.
 * Idempotent: repeating a full cancellation returns `alreadyCancelled: true` without touching stock.
 * Never modifies payment refund status (cancellation and refund remain separate workflows).
 */
async function cancelOrder(id, { items = null, reason = null } = {}, { actor = null, requestId = null, enforceBranchIsolation = false, isCustomer = false } = {}) {
  const note = String(reason || '').trim() || (isCustomer ? 'Cancelled by customer' : 'Order cancelled');
  const isPartial = Array.isArray(items) && items.length > 0;

  return crmTransaction(async (tx) => {
    const order = await lockOrder(tx, id);
    if (!isCustomer) {
      assertBranchAccess(order, actor, enforceBranchIsolation, 'Not authorized to cancel an order assigned to another branch');
    }

    // Idempotent full cancellation: already cancelled order must never restore stock twice.
    if (order.order_status === 'CANCELLED') {
      return { order, alreadyCancelled: true, partial: false, restored: [], skipped: [] };
    }

    if (['DELIVERED', 'COMPLETED'].includes(order.order_status)) {
      throw badRequest(`Cannot cancel an order that is already ${order.order_status}.`);
    }
    if (isCustomer && order.order_status === 'DISPATCHED') {
      throw badRequest('This order has already been dispatched and cannot be cancelled online.');
    }

    // Full cancellation
    if (!isPartial) {
      const cancelRef = `CANCEL:${order.order_no}:FULL`;
      const restoration = await restoreOrderStockOnCancel(tx, order, {
        lines: remainingStockLines(order),
        actor,
        cancelRef,
        reason: note,
      });
      const restoredMap = new Map(restoration.restored.map((r) => [r.variantId, r.qty]));
      const nextItems = itemsOf(order).map((it) => {
        const ordered = Math.max(1, Math.trunc(Number(it.qty)) || 1);
        const prevRestored = Math.max(0, Math.trunc(Number(it.stock_restored_qty) || 0));
        const added = it.variant_id ? restoredMap.get(Number(it.variant_id)) || 0 : 0;
        return {
          ...it,
          cancelled_qty: ordered,
          item_status: 'CANCELLED',
          stock_restored_qty: prevRestored + added,
        };
      });

      const updated = await tx.onlineOrder.update({
        where: { id: order.id },
        data: {
          order_status: 'CANCELLED',
          cancel_reason: note,
          items: nextItems,
          stock_reserved: false,
          stock_deducted: false,
          stock_branch_id: null,
        },
      });
      await coupons.reverseRedemption(tx, { order_id: order.id });
      await refundVoucher(tx, order.voucher_code, order.voucher_amount);
      await recordHistory(tx, order, { action: 'CANCELLED', newStatus: 'CANCELLED', reason: note, actor, requestId });
      return {
        order: updated,
        alreadyCancelled: false,
        partial: false,
        restored: restoration.restored,
        skipped: restoration.skipped,
        branchId: restoration.branchId,
      };
    }

    // Partial cancellation
    const currentItems = itemsOf(order).map((it) => ({ ...it }));
    const cancelLines = [];
    let anyChange = false;
    const partialSeq = Date.now();

    for (const reqItem of items) {
      const qtyToCancel = Math.trunc(Number(reqItem.qty ?? reqItem.quantity) || 0);
      if (qtyToCancel <= 0) throw badRequest('Cancelled item quantity must be greater than zero.');

      const idx = currentItems.findIndex((it, i) => {
        if (reqItem.index !== undefined && i === Number(reqItem.index)) return true;
        if (reqItem.variantId !== undefined || reqItem.variant_id !== undefined) {
          return Number(it.variant_id) === Number(reqItem.variantId ?? reqItem.variant_id);
        }
        if (reqItem.sku && it.sku) return String(it.sku) === String(reqItem.sku);
        return false;
      });
      if (idx === -1) throw badRequest('One or more requested items were not found in this order.');

      const line = currentItems[idx];
      const ordered = Math.max(1, Math.trunc(Number(line.qty)) || 1);
      const alreadyCancelled = Math.max(0, Math.trunc(Number(line.cancelled_qty) || 0));
      const remaining = ordered - alreadyCancelled;
      if (qtyToCancel > remaining) {
        throw badRequest(
          `Cannot cancel ${qtyToCancel} of ${line.product_name || 'item'}. Only ${remaining} remaining.`
        );
      }

      const newCancelled = alreadyCancelled + qtyToCancel;
      line.cancelled_qty = newCancelled;
      line.item_status = newCancelled >= ordered ? 'CANCELLED' : 'PARTIALLY_CANCELLED';
      if (line.variant_id) {
        cancelLines.push({ variantId: Number(line.variant_id), qty: qtyToCancel });
      }
      anyChange = true;
    }

    if (!anyChange) {
      return { order, alreadyCancelled: false, partial: true, restored: [], skipped: [] };
    }

    const allCancelled = currentItems.every((it) => {
      const ordered = Math.max(1, Math.trunc(Number(it.qty)) || 1);
      return Math.max(0, Math.trunc(Number(it.cancelled_qty) || 0)) >= ordered;
    });

    const cancelRef = allCancelled
      ? `CANCEL:${order.order_no}:FULL`
      : `CANCEL:${order.order_no}:PARTIAL:${partialSeq}`;
    const restoration = await restoreOrderStockOnCancel(tx, order, {
      lines: cancelLines,
      actor,
      cancelRef,
      reason: note,
    });
    const restoredMap = new Map(restoration.restored.map((r) => [r.variantId, r.qty]));
    for (const line of currentItems) {
      if (line.variant_id && restoredMap.has(Number(line.variant_id))) {
        const prevRestored = Math.max(0, Math.trunc(Number(line.stock_restored_qty) || 0));
        line.stock_restored_qty = prevRestored + restoredMap.get(Number(line.variant_id));
      }
    }

    const updateData = { items: currentItems };
    if (allCancelled) {
      Object.assign(updateData, {
        order_status: 'CANCELLED',
        cancel_reason: note,
        stock_reserved: false,
        stock_deducted: false,
        stock_branch_id: null,
      });
      await coupons.reverseRedemption(tx, { order_id: order.id });
      await refundVoucher(tx, order.voucher_code, order.voucher_amount);
    }

    const updated = await tx.onlineOrder.update({ where: { id: order.id }, data: updateData });
    await recordHistory(tx, order, {
      action: allCancelled ? 'CANCELLED' : 'PARTIAL_CANCELLED',
      newStatus: updated.order_status,
      reason: note,
      actor,
      requestId,
    });
    return {
      order: updated,
      alreadyCancelled: false,
      partial: !allCancelled,
      restored: restoration.restored,
      skipped: restoration.skipped,
      branchId: restoration.branchId,
    };
  });
}

function assignOrderToStore(id, { branchId, reason = null, force = false } = {}, { actor = null, requestId = null } = {}) {
  const target = Number(branchId);
  if (!Number.isInteger(target) || target <= 0) throw badRequest('Valid branchId is required');
  return crmTransaction(async (tx) => assignStep(tx, await lockOrder(tx, id), { branchId: target, reason, force, actor, requestId }));
}

function assertBranchAccess(order, user, enforce, message) {
  const mustIsolate = enforce || !isUnrestrictedAdmin(user);
  if (mustIsolate && user?.branchId && Number(order.assigned_branch_id) !== Number(user.branchId)) throw forbidden(message);
}

async function updateOrderStatus(id, { status, reason = null } = {}, { actor = null, requestId = null, enforceBranchIsolation = false } = {}) {
  const next = String(status || '').trim().toUpperCase();
  const note = String(reason || '').trim();
  if (!ORDER_STATUSES.includes(next)) throw badRequest(`Invalid order status: ${next}`);
  if (REASON_REQUIRED.includes(next) && !note) throw badRequest(`A reason is required when marking an order as ${next}`);
  return crmTransaction(async (tx) => {
    const order = await lockOrder(tx, id);
    assertBranchAccess(order, actor, enforceBranchIsolation, 'Not authorized to update an order assigned to another branch');
    return { order: await statusStep(tx, order, { status: next, reason: note || null, actor, requestId }) };
  });
}

/** The ecommerce admin's shorter statuses: walks every step in between, in one transaction. */
async function moveToShopStatus(id, { status, reason, note, internalNotes }, { actor, requestId }) {
  return crmTransaction(async (tx) => {
    let order = await lockOrder(tx, id);
    if (internalNotes !== undefined) {
      order = await tx.onlineOrder.update({ where: { id: order.id }, data: { internal_notes: String(internalNotes || '').trim() || null } });
    }
    if (!status || status === shopStatus(order)) return order;
    if (!(SHOP_TRANSITIONS[shopStatus(order)] || []).includes(status)) {
      throw badRequest(`An order that is ${shopStatus(order)} cannot be changed to ${status}.`);
    }

    const context = { actor, requestId, reason: note || reason || null };
    if (status === 'CANCELLED') {
      const why = String(reason || note || '').trim();
      if (!why) throw badRequest('Please give a reason for cancelling this order.');
      return statusStep(tx, order, { ...context, status, reason: why });
    }
    for (const step of stepsTo(order.order_status, status)) {
      if (step === 'ASSIGNED_TO_STORE') {
        const branchId = order.assigned_branch_id || (await branchWithMostStock(tx, order)).id;
        ({ order } = await assignStep(tx, order, { ...context, branchId, force: false }));
      } else {
        order = await statusStep(tx, order, { ...context, status: step });
      }
    }
    if (status === 'OUT_FOR_DELIVERY') {
      const updated = await tx.onlineOrder.update({ where: { id: order.id }, data: { delivery_status: 'OUT_FOR_DELIVERY' } });
      await recordHistory(tx, order, { action: 'STATUS_CHANGE', newStatus: 'OUT_FOR_DELIVERY', reason: context.reason, actor, requestId });
      order = updated;
    }
    return order;
  });
}

/** Active branch that can send the most of the order from its own shelves. The default branch wins ties. */
async function branchWithMostStock(tx, order) {
  const lines = stockLines(order);
  const [branches, levels] = [
    await tx.crmBranch.findMany({ where: { active: 1 }, orderBy: [{ is_default: 'desc' }, { id: 'asc' }] }),
    await tx.crmInventoryLevel.findMany({ where: { variant_id: { in: lines.map((l) => l.variantId) } } }),
  ];
  if (!branches.length) throw conflict('Add an active branch before confirming orders.');
  const coverage = (branch) =>
    lines.reduce((sum, line) => {
      const level = levels.find((l) => l.branch_id === branch.id && l.variant_id === line.variantId);
      return sum + Math.max(0, Math.min(line.qty, level ? level.on_hand - level.reserved : 0));
    }, 0);
  return branches.reduce((best, branch) => (coverage(branch) > coverage(best) ? branch : best));
}

async function assignDeliveryAgent(id, { agentId, agentName } = {}, { actor = null, requestId = null } = {}) {
  return crmTransaction(async (tx) => {
    let order = await lockOrder(tx, id);
    if (!['READY_FOR_DISPATCH', 'DISPATCHED'].includes(order.order_status)) {
      throw badRequest(`Order must be READY_FOR_DISPATCH before assigning a delivery agent (current: ${order.order_status})`);
    }
    if (!order.stock_deducted) await dispatchStock(tx, order, actor);
    const before = order;
    order = await tx.onlineOrder.update({
      where: { id: order.id },
      data: {
        delivery_agent_id: Number(agentId) || null,
        delivery_agent_name: agentName || 'Delivery Agent',
        delivery_status: 'ASSIGNED',
        order_status: 'DISPATCHED',
        dispatched_at: order.dispatched_at || new Date(),
        stock_deducted: true,
      },
    });
    await recordHistory(tx, before, {
      action: 'DELIVERY_ASSIGNED', newStatus: 'DISPATCHED', reason: `Assigned to delivery agent: ${agentName || agentId || 'Delivery Agent'}`, actor, requestId,
    });
    return { order };
  });
}

// Reading orders ------------------------------------------------------------------------------

const withBranch = ({ branch, ...order }) => ({
  ...order,
  assigned_branch_code: branch?.code ?? null,
  assigned_branch_address: branch?.address ?? null,
  assigned_branch_city: branch?.city ?? null,
  assigned_branch_phone: branch?.phone ?? null,
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayStart = (day) => new Date(`${day}T00:00:00.000Z`);
const nextDay = (day) => new Date(dayStart(day).getTime() + 24 * 60 * 60 * 1000);

async function listOnlineOrders({ query = {}, user = null, enforceBranchIsolation = false } = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit || query.pageSize, 10) || 20));
  const and = [];

  // Staff of one store only see the orders of that store.
  const mustIsolate = enforceBranchIsolation || !isUnrestrictedAdmin(user);
  const requestedBranch = Number(query.branchId) || null;
  if (mustIsolate) {
    const branchId = Number(user?.branchId) || requestedBranch;
    if (!branchId) return { items: [], total: 0, page, limit, totalPages: 1, summary: {} };
    and.push({ assigned_branch_id: branchId });
  } else if (requestedBranch) {
    and.push({ assigned_branch_id: requestedBranch });
  }

  const filter = (value) => (value && String(value).toUpperCase() !== 'ALL' ? String(value).toUpperCase() : null);
  if (String(query.unassignedOnly).toLowerCase() === 'true') and.push({ assigned_branch_id: null });
  const status = filter(query.status);
  if (status) and.push({ order_status: status === 'NEW' ? 'ASSIGNED_TO_STORE' : status });
  if (filter(query.paymentMode)) and.push({ payment_mode: filter(query.paymentMode) });
  if (filter(query.paymentStatus)) and.push({ payment_status: filter(query.paymentStatus) });
  if (filter(query.channel)) and.push({ source_channel: filter(query.channel) });
  if (query.search) {
    const contains = { contains: String(query.search).trim(), mode: 'insensitive' };
    and.push({ OR: [{ order_no: contains }, { customer_name: contains }, { customer_mobile: contains }, { customer_email: contains }] });
  }
  if (DATE_RE.test(query.startDate || '')) and.push({ createdAt: { gte: dayStart(query.startDate) } });
  if (DATE_RE.test(query.endDate || '')) and.push({ createdAt: { lt: nextDay(query.endDate) } });

  const where = { AND: and };
  const summaryBranch = mustIsolate ? Number(user?.branchId) || requestedBranch : null;
  const [rows, total, summary] = await Promise.all([
    crm.onlineOrder.findMany({ where, include: { branch: true }, orderBy: { id: 'desc' }, skip: (page - 1) * limit, take: limit }),
    crm.onlineOrder.count({ where }),
    crmPool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE order_status = 'PENDING_STORE_ASSIGNMENT')::int AS pending_assignment,
              COUNT(*) FILTER (WHERE order_status = 'ASSIGNED_TO_STORE')::int AS assigned,
              COUNT(*) FILTER (WHERE order_status IN ('ACCEPTED_BY_STORE', 'PREPARING', 'PACKED'))::int AS in_progress,
              COUNT(*) FILTER (WHERE order_status = 'READY_FOR_DISPATCH')::int AS ready_for_dispatch,
              COUNT(*) FILTER (WHERE order_status IN ('DELIVERED', 'COMPLETED'))::int AS completed,
              COUNT(*) FILTER (WHERE order_status IN ('CANCELLED', 'REJECTED'))::int AS cancelled
       FROM "OnlineOrder" WHERE $1::int IS NULL OR assigned_branch_id = $1`,
      [summaryBranch]
    ),
  ]);
  return {
    items: rows.map(withBranch),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    summary: summary.rows[0],
  };
}

async function getOnlineOrderById(id, { user = null, enforceBranchIsolation = false } = {}) {
  const where = /^\d{1,9}$/.test(String(id)) ? { id: Number(id) } : { order_no: { equals: String(id), mode: 'insensitive' } };
  const row = await crm.onlineOrder.findFirst({ where, include: { branch: true, history: { orderBy: { id: 'desc' } } } });
  if (!row) throw notFound('Online order not found');
  assertBranchAccess(row, user, enforceBranchIsolation, 'Not authorized to access orders assigned to another branch');
  const { history, ...order } = row;
  return { order: withBranch(order), history };
}

module.exports = {
  PREPAID_MODES, isUnrestrictedAdmin, itemsOf, stockLines, remainingStockLines, lockOrder, recordHistory,
  withBranch, placeOrder, createOnlineOrder, checkOrderStockForBranch, assignOrderToStore, updateOrderStatus, cancelOrder, restoreOrderStockOnCancel, moveToShopStatus, assignDeliveryAgent,
  listOnlineOrders, getOnlineOrderById, dayStart, nextDay, DATE_RE,
};
