/**
 * Unified POS Order List service.
 * Returns BOTH:
 *   1. Existing POS-generated invoices (`CrmInvoice`)
 *   2. Assigned E-commerce / Customer App online orders (`OnlineOrder`)
 * strictly scoped to the authenticated user's branch for branch-isolated accounts.
 */
const { crm } = require('../../../database');
const { isUnrestrictedAdmin, DATE_RE, dayStart, nextDay } = require('../../orders/onlineOrder.service');
const { money } = require('../../../common/utils/documentNumber');

const upper = (value) => {
  const text = String(value ?? '').trim().toUpperCase();
  return text && text !== 'ALL' ? text : null;
};

const APP_CHANNELS = ['APP', 'MOBILE', 'MOBILE_APP', 'FLUTTER', 'FLUTTER_APP', 'CUSTOMER_APP'];
const PAY_LATER_MODES = ['CREDIT', 'PAY_LATER', 'PAY LATER'];
const CLOSED_UNPAID_STATUSES = ['CANCELLED', 'REJECTED', 'REFUNDED'];

function normalizeOnlinePaymentStatus(ord) {
  const raw = String(ord.payment_status || 'PENDING').toUpperCase();
  const total = money(ord.grand_total);
  const paid = money(ord.paid_amount);

  if (raw === 'REFUNDED') return 'REFUNDED';
  if (raw === 'FAILED') return 'FAILED';
  if (raw === 'PAID' || (total > 0 && paid >= total)) return 'PAID';
  if (paid > 0 && paid < total) return 'PARTIAL';
  if (raw === 'COD_PENDING') return 'COD_PENDING';
  return 'PENDING';
}

function normalizeOnlineChannel(channel) {
  const raw = String(channel || 'WEBSITE').toUpperCase();
  if (APP_CHANNELS.includes(raw)) return 'CUSTOMER_APP';
  return raw;
}

/** The rows are filtered and counted without their goods, which only the page that is shown needs. */
const NO_ITEMS = { item_count: 0, items: [] };
async function withItems(rows) {
  const idsOf = (type) => rows.filter((r) => r.record_type === type).map((r) => r.id);
  const read = (model, ids) => (ids.length ? model.findMany({ where: { id: { in: ids } }, select: { id: true, items: true } }) : []);
  const [invoices, orders] = await Promise.all([read(crm.crmInvoice, idsOf('POS_INVOICE')), read(crm.onlineOrder, idsOf('ONLINE_ORDER'))]);
  const itemsOf = { POS_INVOICE: new Map(invoices.map((i) => [i.id, i.items])), ONLINE_ORDER: new Map(orders.map((o) => [o.id, o.items])) };
  return rows.map((row) => {
    const stored = itemsOf[row.record_type].get(row.id);
    const items = Array.isArray(stored) ? stored : [];
    return { ...row, item_count: items.reduce((sum, it) => sum + (Number(it.qty) || 1), 0), items };
  });
}

function mapInvoiceRow(inv, branchById, customerById) {
  const total = money(inv.total_amount);
  const paid = money(inv.paid_amount);
  const isCancelled = String(inv.status || '').toUpperCase() === 'CANCELLED';
  const rawDue = inv.due_amount != null ? money(inv.due_amount) : money(Math.max(0, total - paid));
  const due = isCancelled ? 0 : Math.max(0, rawDue);
  const paymentStatus = String(inv.payment_status || (due <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'DUE')).toUpperCase();
  const branch = inv.branch_id ? branchById.get(inv.branch_id) : null;
  const customer = inv.customer_id ? customerById.get(inv.customer_id) : null;

  return {
    row_id: `POS:${inv.id}`,
    record_type: 'POS_INVOICE',
    id: inv.id,
    order_no: inv.invoice_no,
    order_date: inv.invoice_date || inv.createdAt.toISOString().slice(0, 10),
    created_at: inv.createdAt.toISOString(),
    customer_name: inv.customer_name || 'Walk-in Customer',
    customer_mobile: inv.customer_mobile || customer?.mobile || null,
    customer_email: customer?.email || null,
    salesman_name: inv.salesman_name || null,
    channel: 'POS',
    branch_id: inv.branch_id || null,
    branch_name: inv.branch_name || branch?.name || null,
    branch_code: branch?.code || null,
    payment_mode: String(inv.payment_mode || 'CASH').toUpperCase(),
    payment_status: paymentStatus,
    order_status: String(inv.status || 'COMPLETED').toUpperCase(),
    total_amount: total,
    paid_amount: paid,
    due_amount: due,
    ...NO_ITEMS,
    delivery_address: null,
    delivery_agent_name: null,
    delivery_status: null,
    payment_txn_id: inv.ref_no || null,
    rejection_reason: null,
    cancel_reason: inv.cancel_reason || null,
    special_instructions: inv.notes || null,
    invoice_no: inv.invoice_no,
  };
}

function mapOnlineOrderRow(ord) {
  const total = money(ord.grand_total);
  const paid = money(ord.paid_amount);
  const paymentStatus = normalizeOnlinePaymentStatus(ord);
  const orderStatus = String(ord.order_status || 'PENDING_STORE_ASSIGNMENT').toUpperCase();
  const isClosedUnpaid = CLOSED_UNPAID_STATUSES.includes(orderStatus) || paymentStatus === 'REFUNDED';
  const due = isClosedUnpaid || paymentStatus === 'PAID' ? 0 : Math.max(0, money(total - paid));

  return {
    row_id: `ONLINE:${ord.id}`,
    record_type: 'ONLINE_ORDER',
    id: ord.id,
    order_no: ord.order_no,
    order_date: ord.createdAt.toISOString().slice(0, 10),
    created_at: ord.createdAt.toISOString(),
    customer_name: ord.customer_name || 'Online Customer',
    customer_mobile: ord.customer_mobile || null,
    customer_email: ord.customer_email || null,
    salesman_name: null,
    channel: normalizeOnlineChannel(ord.source_channel),
    branch_id: ord.assigned_branch_id || null,
    branch_name: ord.branch?.name || ord.assigned_branch_name || null,
    branch_code: ord.branch?.code || null,
    payment_mode: String(ord.payment_mode || 'COD').toUpperCase(),
    payment_status: paymentStatus,
    order_status: orderStatus,
    total_amount: total,
    paid_amount: paid,
    due_amount: due,
    ...NO_ITEMS,
    delivery_address: ord.delivery_address || null,
    delivery_agent_name: ord.delivery_agent_name || null,
    delivery_status: ord.delivery_status || null,
    payment_txn_id: ord.payment_txn_id || null,
    rejection_reason: ord.rejection_reason || null,
    cancel_reason: ord.cancel_reason || null,
    special_instructions: ord.special_instructions || null,
    invoice_no: ord.invoice_no || null,
    subtotal: money(ord.subtotal),
    discount_amount: money(ord.discount_amount),
    shipping_charges: money(ord.shipping_charges),
    tax_amount: money(ord.tax_amount),
    coupon_code: ord.coupon_code || null,
    coupon_discount: money(ord.coupon_discount),
  };
}

function emptyResponse(page, limit, authorizedBranchId) {
  return {
    items: [],
    total: 0,
    page,
    limit,
    totalPages: 1,
    authorizedBranchId,
    summary: {
      totalOrders: 0,
      posCount: 0,
      onlineCount: 0,
      totalAmount: 0,
      paidAmount: 0,
      dueAmount: 0,
      pendingOnlineCount: 0,
      inProgressOnlineCount: 0,
      readyOnlineCount: 0,
    },
  };
}

function matchesChannel(row, channelFilter) {
  if (!channelFilter) return true;
  if (channelFilter === 'POS') return row.record_type === 'POS_INVOICE';
  if (channelFilter === 'ONLINE') return row.record_type === 'ONLINE_ORDER';
  if (APP_CHANNELS.includes(channelFilter)) return row.channel === 'CUSTOMER_APP';
  return row.channel === channelFilter;
}

function matchesPaymentStatus(row, filter) {
  if (!filter) return true;
  if (filter === 'PENDING') return row.payment_status === 'PENDING' || row.payment_status === 'COD_PENDING' || row.payment_status === 'DUE';
  if (filter === 'DUE') return row.due_amount > 0;
  return row.payment_status === filter;
}

function matchesOrderStatus(row, filter) {
  if (!filter) return true;
  if (filter === 'NEW') return row.order_status === 'ASSIGNED_TO_STORE';
  return row.order_status === filter;
}

async function listCombinedPosOrders({ query = {}, user = null, requestId = null } = {}) {
  const startedAt = Date.now();
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit || query.pageSize, 10) || 25));

  // Branch isolation: NEVER trust branchId from frontend for branch-scoped accounts (e.g. Store POS login).
  const unrestricted = isUnrestrictedAdmin(user);
  const sessionBranchId = Number(user?.branchId) > 0 ? Number(user.branchId) : null;
  const requestedBranchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const authorizedBranchId = unrestricted ? requestedBranchId : sessionBranchId;

  if (!unrestricted && !authorizedBranchId) {
    console.info(JSON.stringify({
      level: 'info',
      domain: 'POS_ORDER_LIST',
      requestId,
      userId: user?.id ?? null,
      roleName: user?.roleName ?? null,
      authorizedBranchId: null,
      reason: 'branch_scoped_user_missing_branch_id',
      posCount: 0,
      onlineCount: 0,
      durationMs: Date.now() - startedAt,
    }));
    return emptyResponse(page, limit, null);
  }

  const channelFilter = upper(query.channel);
  const paymentStatusFilter = upper(query.paymentStatus);
  const orderStatusFilter = upper(query.orderStatus || query.status);
  const paymentModeFilter = upper(query.paymentMode);
  const search = String(query.search || '').trim();
  const startDate = DATE_RE.test(query.startDate || '') ? query.startDate : null;
  const endDate = DATE_RE.test(query.endDate || '') ? query.endDate : null;
  const includeHolds = String(query.includeHolds).toLowerCase() === 'true';

  const wantPos = !channelFilter || channelFilter === 'POS';
  const wantOnline = !channelFilter || channelFilter !== 'POS';

  // --- POS Invoices query ---
  const invoiceAnd = [];
  if (!includeHolds) invoiceAnd.push({ status: { not: 'HOLD' } });
  if (authorizedBranchId) {
    invoiceAnd.push({ branch_id: authorizedBranchId });
  }
  if (startDate) invoiceAnd.push({ invoice_date: { gte: startDate } });
  if (endDate) invoiceAnd.push({ invoice_date: { lte: endDate } });
  if (paymentModeFilter) {
    invoiceAnd.push(
      PAY_LATER_MODES.includes(paymentModeFilter)
        ? { OR: PAY_LATER_MODES.map((m) => ({ payment_mode: { equals: m, mode: 'insensitive' } })) }
        : { payment_mode: { equals: paymentModeFilter, mode: 'insensitive' } }
    );
  }
  if (search) {
    const contains = { contains: search, mode: 'insensitive' };
    invoiceAnd.push({
      OR: [
        { invoice_no: contains },
        { customer_name: contains },
        { customer_mobile: contains },
        { salesman_name: contains },
      ],
    });
  }

  // --- Online Orders query (STRICTLY assigned to authorizedBranchId when scoped or filtered) ---
  const onlineAnd = [];
  if (authorizedBranchId) {
    onlineAnd.push({ assigned_branch_id: authorizedBranchId });
  } else {
    // Even for unrestricted admins viewing POS Order List, only show online orders that have been assigned to a branch
    // unless explicitly requested otherwise.
    onlineAnd.push({ assigned_branch_id: { not: null } });
  }
  if (startDate) onlineAnd.push({ createdAt: { gte: dayStart(startDate) } });
  if (endDate) onlineAnd.push({ createdAt: { lt: nextDay(endDate) } });
  if (paymentModeFilter) {
    onlineAnd.push({ payment_mode: { equals: paymentModeFilter, mode: 'insensitive' } });
  }
  if (search) {
    const contains = { contains: search, mode: 'insensitive' };
    onlineAnd.push({
      OR: [
        { order_no: contains },
        { customer_name: contains },
        { customer_mobile: contains },
        { customer_email: contains },
      ],
    });
  }

  const [invoices, onlineOrders, branches] = await Promise.all([
    wantPos
      ? crm.crmInvoice.findMany({
          where: { AND: invoiceAnd },
          orderBy: { id: 'desc' },
          take: 500,
          // Explicit select omits register_id for compatibility before migration 0003.
          select: {
            id: true,
            invoice_no: true,
            invoice_date: true,
            customer_id: true,
            customer_name: true,
            customer_mobile: true,
            salesman_name: true,
            branch_id: true,
            branch_name: true,
            payment_mode: true,
            total_amount: true,
            paid_amount: true,
            due_amount: true,
            payment_status: true,
            status: true,
            ref_no: true,
            notes: true,
            cancel_reason: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
    wantOnline
      ? crm.onlineOrder.findMany({
          where: { AND: onlineAnd },
          orderBy: { id: 'desc' },
          take: 500,
          // Explicit select omits stock_branch_id for compatibility before migration 0003.
          select: {
            id: true,
            order_no: true,
            source_channel: true,
            customer_id: true,
            customer_name: true,
            customer_mobile: true,
            customer_email: true,
            delivery_address: true,
            subtotal: true,
            discount_amount: true,
            shipping_charges: true,
            tax_amount: true,
            grand_total: true,
            payment_mode: true,
            payment_status: true,
            payment_txn_id: true,
            paid_amount: true,
            assigned_branch_id: true,
            assigned_branch_name: true,
            delivery_agent_name: true,
            delivery_status: true,
            order_status: true,
            rejection_reason: true,
            cancel_reason: true,
            special_instructions: true,
            createdAt: true,
            branch: { select: { id: true, code: true, name: true } },
          },
        })
      : Promise.resolve([]),
    crm.crmBranch.findMany({ select: { id: true, code: true, name: true } }),
  ]);

  const customerIds = [...new Set(invoices.map((i) => i.customer_id).filter(Boolean))];
  const customers = customerIds.length
    ? await crm.crmCustomer.findMany({ where: { id: { in: customerIds } }, select: { id: true, mobile: true, email: true } })
    : [];
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const branchById = new Map(branches.map((b) => [b.id, b]));

  const normalizedPos = invoices.map((inv) => mapInvoiceRow(inv, branchById, customerById));
  const normalizedOnline = onlineOrders.map(mapOnlineOrderRow);

  // Merge, apply post-normalization filters uniformly across both sources, and sort newest first.
  const merged = [...normalizedPos, ...normalizedOnline]
    .filter((row) => matchesChannel(row, channelFilter))
    .filter((row) => matchesPaymentStatus(row, paymentStatusFilter))
    .filter((row) => matchesOrderStatus(row, orderStatusFilter))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  // Compute summary without double-counting.
  let posCount = 0;
  let onlineCount = 0;
  let totalAmount = 0;
  let paidAmount = 0;
  let dueAmount = 0;
  let pendingOnlineCount = 0;
  let inProgressOnlineCount = 0;
  let readyOnlineCount = 0;

  for (const row of merged) {
    if (row.record_type === 'POS_INVOICE') posCount += 1;
    else {
      onlineCount += 1;
      if (row.order_status === 'ASSIGNED_TO_STORE') pendingOnlineCount += 1;
      else if (['ACCEPTED_BY_STORE', 'PREPARING', 'PACKED'].includes(row.order_status)) inProgressOnlineCount += 1;
      else if (row.order_status === 'READY_FOR_DISPATCH') readyOnlineCount += 1;
    }
    if (!CLOSED_UNPAID_STATUSES.includes(row.order_status)) {
      totalAmount += row.total_amount;
      paidAmount += row.paid_amount;
      dueAmount += row.due_amount;
    }
  }

  const total = merged.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;
  const items = await withItems(merged.slice(start, start + limit));

  console.info(JSON.stringify({
    level: 'info',
    domain: 'POS_ORDER_LIST',
    requestId,
    userId: user?.id ?? null,
    roleName: user?.roleName ?? null,
    authorizedBranchId,
    posCount,
    onlineCount,
    totalReturned: items.length,
    totalMatched: total,
    filters: {
      channel: channelFilter,
      paymentStatus: paymentStatusFilter,
      orderStatus: orderStatusFilter,
      paymentMode: paymentModeFilter,
      search: search || null,
      startDate,
      endDate,
    },
    durationMs: Date.now() - startedAt,
  }));

  return {
    items,
    total,
    page: safePage,
    limit,
    totalPages,
    authorizedBranchId,
    summary: {
      totalOrders: total,
      posCount,
      onlineCount,
      totalAmount: money(totalAmount),
      paidAmount: money(paidAmount),
      dueAmount: money(dueAmount),
      pendingOnlineCount,
      inProgressOnlineCount,
      readyOnlineCount,
    },
  };
}

module.exports = { listCombinedPosOrders };
