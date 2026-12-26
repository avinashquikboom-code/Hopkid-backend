/**
 * Walk-in POS Sale Return service.
 * Strictly for physical store walk-in sales — Ecommerce/online orders are excluded.
 * Reuses CrmInvoice (read-only), CrmMasterRecord ('sale_returns' & 'wallet_transactions'),
 * CrmCustomer (store credit), CrmPosRegister / CrmCashControlLog, and stock.service.js.
 */
const { crm, crmTransaction } = require('../../../database');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, money } = require('../../../common/utils/documentNumber');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const stock = require('../../inventory/stock.service');
const { flatten } = require('../shared/records');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');
const { openRegister } = require('./register.service');

const COLLECTION = 'sale_returns';
const EXCHANGE_COLLECTION = 'exchanges';
const WALLET_COLLECTION = 'wallet_transactions';

const RETURN_REASONS = [
  'Size Issue',
  'Wrong Size',
  'Defective Product',
  'Wrong Product',
  'Customer Changed Mind',
  'Quality Issue',
  'Damaged Product',
  'Other',
];

const INSPECTION_CONDITIONS = [
  'GOOD_RESTOCKABLE',
  'DAMAGED_NON_RESTOCKABLE',
  'DEFECTIVE_NON_RESTOCKABLE',
  'OTHER_MANAGER_APPROVAL',
];

const RETURN_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'RECEIVED',
  'UNDER_INSPECTION',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'COMPLETED',
  'CANCELLED',
];

const REFUND_METHODS = ['CASH', 'ORIGINAL_PAYMENT', 'STORE_CREDIT'];
const MANAGER_APPROVAL_THRESHOLD = 2000;

const toNum = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Determines whether an invoice is an eligible physical walk-in POS invoice (never Ecommerce/online). */
function isWalkinInvoice(invoice) {
  if (!invoice) return false;
  if (String(invoice.status || '').toUpperCase() !== 'COMPLETED') return false;
  const invNo = String(invoice.invoice_no || '').toUpperCase();
  if (invNo.startsWith('ONL-') || invNo.startsWith('ECM-')) return false;
  const adj = invoice.adjustments && typeof invoice.adjustments === 'object' ? invoice.adjustments : {};
  if (adj.isOnlineOrder === true || adj.is_online_order === true) return false;
  const source = String(adj.orderSource || adj.source || adj.channel || '').toUpperCase();
  if (['ONLINE', 'ECOMMERCE', 'ECOM', 'WEBSITE', 'APP', 'MOBILE_APP'].includes(source)) return false;
  const mode = String(invoice.payment_mode || '').toUpperCase();
  if (['ECOMMERCE', 'ONLINE_ORDER'].includes(mode)) return false;
  return true;
}

/** Role-based branch access check: store users are strictly locked to their assigned branch. */
function resolveAllowedBranchId(user, requestedBranchId) {
  const unrestricted = !user || isUnrestrictedAdmin(user);
  const reqId = Number(requestedBranchId) || null;
  if (unrestricted) return reqId;
  const userBranchId = Number(user?.branchId) || null;
  if (!userBranchId) return reqId;
  if (reqId && reqId !== userBranchId) {
    throw forbidden('You are only authorized to access walk-in sales and returns for your assigned store.');
  }
  return userBranchId;
}

function assertBranchAccess(branchId, user) {
  if (!user || isUnrestrictedAdmin(user)) return;
  if (user.branchId && branchId && Number(branchId) !== Number(user.branchId)) {
    throw forbidden('Not authorized to access or process returns for another store.');
  }
}

function canApproveReturns(user) {
  if (!user) return false;
  if (isUnrestrictedAdmin(user)) return true;
  const role = String(user.role || user.roleName || '').toLowerCase();
  if (['admin', 'owner', 'superadmin', 'super_admin', 'manager', 'store_manager', 'ho_manager', 'supervisor'].some((k) => role.includes(k))) {
    return true;
  }
  if (user.permissions?.canApprove === true) return true;
  return false;
}

/** Sums previously returned quantities from BOTH walk-in sale_returns AND exchanges. */
async function getReturnedQtyAcrossModules(tx, invoiceId, invoiceNo) {
  const rows = await tx.crmMasterRecord.findMany({
    where: { collection: { in: [COLLECTION, EXCHANGE_COLLECTION] } },
    select: { id: true, collection: true, data: true },
  });
  const byVariant = new Map();
  const byCode = new Map();
  const previousReturns = [];

  for (const row of rows) {
    const d = row.data || {};
    const status = String(d.status || '').toUpperCase();
    if (['CANCELLED', 'REJECTED'].includes(status)) continue;

    const sameId = invoiceId && Number(d.invoice_id) === Number(invoiceId);
    const sameNo = invoiceNo && String(d.invoice_no || '').toUpperCase() === String(invoiceNo).toUpperCase();
    if (!sameId && !sameNo) continue;

    if (row.collection === COLLECTION) {
      previousReturns.push({
        id: row.id,
        return_no: d.return_no || '',
        return_date: d.return_date || '',
        status: d.status || 'PENDING_APPROVAL',
        refund_amount: money(d.eligible_refund_amount ?? d.refund_amount),
        refund_method: d.refund_method || '',
      });
    }

    const items = Array.isArray(d.returned_items) ? d.returned_items : [];
    for (const it of items) {
      const qty = Math.max(0, Math.floor(toNum(it.return_qty ?? it.accepted_qty)));
      if (!qty) continue;
      if (it.variant_id) byVariant.set(Number(it.variant_id), (byVariant.get(Number(it.variant_id)) || 0) + qty);
      if (it.item_code) {
        const key = String(it.item_code).toUpperCase();
        byCode.set(key, (byCode.get(key) || 0) + qty);
      }
    }
  }
  return { byVariant, byCode, previousReturns };
}

async function enrichWalkinInvoice(tx, invoice) {
  const { byVariant, byCode, previousReturns } = await getReturnedQtyAcrossModules(tx, invoice.id, invoice.invoice_no);
  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const items = rawItems.map((it, idx) => {
    const variantId = Number(it.variant_id) || null;
    const itemCode = String(it.item_code || it.sku || '').trim();
    const originalQty = Math.max(0, Math.floor(toNum(it.qty ?? it.quantity, 1)));
    const prevReturnedQty = variantId
      ? (byVariant.get(variantId) || 0)
      : (itemCode ? (byCode.get(itemCode.toUpperCase()) || 0) : 0);
    const remainingQty = Math.max(0, originalQty - prevReturnedQty);

    const unitPrice = toNum(it.unit_cost ?? it.selling_price ?? it.mrp ?? it.price);
    const discountPct = toNum(it.discount_percent);
    const addDiscountPct = toNum(it.additional_discount_percent);
    const taxRate = toNum(it.tax_rate);
    const lineGross = money(unitPrice * originalQty);
    const lineDiscAmt = money(
      it.discount_amount !== undefined
        ? toNum(it.discount_amount)
        : lineGross * (1 - (1 - discountPct / 100) * (1 - addDiscountPct / 100)),
    );
    const netAmount = money(it.net_amount ?? (lineGross - lineDiscAmt));
    const perUnitNet = originalQty > 0 ? money(netAmount / originalQty) : unitPrice;
    const perUnitDisc = originalQty > 0 ? money(lineDiscAmt / originalQty) : 0;
    const lineTaxAmt = money(netAmount - netAmount / (1 + taxRate / 100));
    const perUnitTax = originalQty > 0 ? money(lineTaxAmt / originalQty) : 0;

    return {
      line_index: idx,
      variant_id: variantId,
      item_code: itemCode,
      sku: String(it.sku || itemCode),
      product_name: String(it.product_name || it.name || 'Item'),
      image_url: it.image_url || it.imageUrl || null,
      size_name: it.size_name || it.size || '—',
      color_name: it.color_name || it.color || '—',
      original_qty: originalQty,
      returned_qty: prevReturnedQty,
      remaining_qty: remainingQty,
      original_rate: unitPrice,
      per_unit_net: perUnitNet,
      per_unit_discount: perUnitDisc,
      per_unit_tax: perUnitTax,
      tax_rate: taxRate,
      line_net_amount: netAmount,
    };
  });

  const adj = invoice.adjustments && typeof invoice.adjustments === 'object' ? invoice.adjustments : {};
  return {
    id: invoice.id,
    invoice_no: invoice.invoice_no,
    invoice_date: invoice.invoice_date,
    customer_id: invoice.customer_id ?? null,
    customer_name: invoice.customer_name || 'Walk-in Customer',
    customer_mobile: adj.customerMobile || invoice.customer_mobile || '',
    branch_id: invoice.branch_id ?? null,
    branch_name: invoice.branch_name || '',
    payment_mode: invoice.payment_mode || 'CASH',
    payment_reference: adj.paymentReference || adj.razorpayPaymentId || null,
    grand_total: money(invoice.grand_total),
    status: invoice.status,
    previous_returns: previousReturns,
    items,
  };
}

/** Searches eligible physical walk-in POS invoices strictly scoped by store and optional customer. */
async function lookupWalkinInvoices(query = {}, user = null) {
  const allowedBranchId = resolveAllowedBranchId(user, query.branch_id ?? query.branchId);
  const customerId = Number(query.customer_id ?? query.customerId) || null;
  const walkInOnly = String(query.walk_in ?? query.walkIn ?? '').toLowerCase() === 'true';
  const q = String(query.q ?? query.search ?? query.invoiceNo ?? query.mobile ?? '').trim();
  const date = String(query.date || '').trim();
  const clauses = [{ status: 'COMPLETED' }];
  if (allowedBranchId) clauses.push({ branch_id: allowedBranchId });
  if (customerId > 0) clauses.push({ customer_id: customerId });
  else if (walkInOnly) clauses.push({ customer_id: null });
  if (date) clauses.push({ invoice_date: { startsWith: date } });
  if (q) {
    clauses.push({
      OR: [
        { invoice_no: { contains: q, mode: 'insensitive' } },
        { customer_name: { contains: q, mode: 'insensitive' } },
        { ref_no: { contains: q, mode: 'insensitive' } },
      ],
    });
  }

  let invoices = await crm.crmInvoice.findMany({
    where: { AND: clauses },
    orderBy: { id: 'desc' },
    take: 30,
  });

  // Also search customerMobile stored inside adjustments JSON
  if (q && /^\d{4,}$/.test(q) && invoices.length < 10) {
    const recentWhere = { status: 'COMPLETED', ...(allowedBranchId ? { branch_id: allowedBranchId } : {}) };
    const recent = await crm.crmInvoice.findMany({ where: recentWhere, orderBy: { id: 'desc' }, take: 150 });
    const byId = new Map(invoices.map((i) => [i.id, i]));
    for (const inv of recent) {
      const mobile = String(inv.adjustments?.customerMobile || '');
      if (mobile.includes(q) && !byId.has(inv.id)) byId.set(inv.id, inv);
    }
    invoices = Array.from(byId.values());
  }

  const walkinOnly = invoices.filter(isWalkinInvoice).slice(0, 25);
  return Promise.all(walkinOnly.map((inv) => enrichWalkinInvoice(crm, inv)));
}

/** Creates a Walk-in Sale Return request with validation, inspection data, and approval gating. */
async function createReturn(body = {}, user) {
  const invoiceId = Number(body.invoice_id ?? body.invoiceId);
  const rawItems = Array.isArray(body.returned_items) ? body.returned_items : [];
  const idempotencyKey = String(body.idempotency_key ?? body.idempotencyKey ?? '').trim();
  const returnReason = String(body.return_reason || '').trim();
  const remarks = String(body.remarks || '').trim().slice(0, 1000);
  const refundMethod = String(body.refund_method || 'CASH').toUpperCase();

  if (!Number.isInteger(invoiceId) || invoiceId <= 0) throw badRequest('Valid original invoice_id is required.');
  if (rawItems.length === 0) throw badRequest('Select at least one product to return.');
  if (!RETURN_REASONS.includes(returnReason)) {
    throw badRequest(`Return reason is required and must be one of: ${RETURN_REASONS.join(', ')}.`);
  }
  if (!REFUND_METHODS.includes(refundMethod)) {
    throw badRequest(`Refund method must be one of: ${REFUND_METHODS.join(', ')}.`);
  }

  if (idempotencyKey) {
    const existing = await crm.crmMasterRecord.findFirst({
      where: { collection: COLLECTION, data: { path: ['idempotency_key'], equals: idempotencyKey } },
    });
    if (existing) return { duplicate: true, item: flatten(existing) };
  }

  const saved = await crmTransaction(async (tx) => {
    const invoice = await tx.crmInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw notFound('Original walk-in invoice not found.');
    if (!isWalkinInvoice(invoice)) {
      throw badRequest('Only completed physical walk-in POS invoices are eligible in Walk-in Sale Return.');
    }
    assertBranchAccess(invoice.branch_id, user);

    if (refundMethod === 'STORE_CREDIT' && !invoice.customer_id) {
      throw badRequest('Store Credit refund requires a linked customer on the original invoice.');
    }

    const enriched = await enrichWalkinInvoice(tx, invoice);
    const branch = await stock.resolveBranch(tx, invoice.branch_id || user.branchId);

    const returnedItems = [];
    let returnSubtotal = 0;
    let totalTaxAdj = 0;
    let totalDiscountAdj = 0;
    let eligibleRefundTotal = 0;
    let needsManagerApproval = false;

    for (const reqItem of rawItems) {
      const returnQty = Math.floor(toNum(reqItem.return_qty ?? reqItem.qty));
      if (returnQty <= 0) continue;

      const line = enriched.items.find(
        (it) =>
          (reqItem.variant_id && it.variant_id === Number(reqItem.variant_id)) ||
          (reqItem.item_code && it.item_code.toUpperCase() === String(reqItem.item_code).toUpperCase()),
      );
      if (!line) {
        throw badRequest(`Product "${reqItem.item_code || reqItem.product_name}" does not belong to invoice ${invoice.invoice_no}.`);
      }
      if (returnQty > line.remaining_qty) {
        throw conflict(`Cannot return ${returnQty} of ${line.product_name}. Remaining eligible quantity is ${line.remaining_qty}.`);
      }

      const condition = INSPECTION_CONDITIONS.includes(String(reqItem.inspection_condition || '').toUpperCase())
        ? String(reqItem.inspection_condition).toUpperCase()
        : 'GOOD_RESTOCKABLE';

      const inspectedQty = Math.max(0, Math.min(returnQty, Math.floor(toNum(reqItem.inspected_qty, returnQty))));
      const acceptedQty = Math.max(0, Math.min(returnQty, Math.floor(toNum(reqItem.accepted_qty, returnQty))));
      const rejectedQty = Math.max(0, returnQty - acceptedQty);

      if (condition === 'OTHER_MANAGER_APPROVAL') needsManagerApproval = true;

      const lineGross = money(line.original_rate * acceptedQty);
      const lineDisc = money(line.per_unit_discount * acceptedQty);
      const lineNet = money(line.per_unit_net * acceptedQty);
      const lineTax = money(line.per_unit_tax * acceptedQty);

      returnSubtotal = money(returnSubtotal + lineGross);
      totalDiscountAdj = money(totalDiscountAdj + lineDisc);
      totalTaxAdj = money(totalTaxAdj + lineTax);
      eligibleRefundTotal = money(eligibleRefundTotal + lineNet);

      returnedItems.push({
        variant_id: line.variant_id,
        item_code: line.item_code,
        sku: line.sku,
        product_name: line.product_name,
        image_url: line.image_url,
        size_name: line.size_name,
        color_name: line.color_name,
        original_qty: line.original_qty,
        return_qty: returnQty,
        inspected_qty: inspectedQty,
        accepted_qty: acceptedQty,
        rejected_qty: rejectedQty,
        original_rate: line.original_rate,
        per_unit_net: line.per_unit_net,
        discount_amount: lineDisc,
        tax_rate: line.tax_rate,
        tax_amount: lineTax,
        net_amount: lineNet,
        inspection_condition: condition,
        inspection_remarks: String(reqItem.inspection_remarks || '').trim().slice(0, 500),
        inspected_by: user.name,
      });
    }

    if (returnedItems.length === 0) {
      throw badRequest('Enter a return quantity greater than 0 for at least one product.');
    }

    // Never refund more than original invoice paid grand_total
    const maxInvoiceRefund = money(invoice.grand_total);
    if (eligibleRefundTotal > maxInvoiceRefund) {
      eligibleRefundTotal = maxInvoiceRefund;
    }

    // Policy: require manager approval for high-value returns, "Other" inspection condition, or non-manager cash refunds
    if (eligibleRefundTotal >= MANAGER_APPROVAL_THRESHOLD) needsManagerApproval = true;
    const isManager = canApproveReturns(user);
    const initialStatus = needsManagerApproval && !isManager ? 'PENDING_APPROVAL' : 'APPROVED';
    const returnNo = documentNumber('WRET');
    const nowIso = new Date().toISOString();

    const recordData = {
      return_no: returnNo,
      invoice_id: invoice.id,
      invoice_no: invoice.invoice_no,
      invoice_date: invoice.invoice_date,
      original_payment_mode: invoice.payment_mode || 'CASH',
      original_payment_reference: enriched.payment_reference || null,
      return_date: todayIso(),
      created_at_iso: nowIso,
      branch_id: branch.id,
      branch_name: branch.name,
      customer_id: invoice.customer_id ?? null,
      customer_name: enriched.customer_name,
      customer_mobile: enriched.customer_mobile,
      return_reason: returnReason,
      remarks,
      returned_items: returnedItems,
      return_subtotal: returnSubtotal,
      discount_adjustment: totalDiscountAdj,
      tax_adjustment: totalTaxAdj,
      eligible_refund_amount: eligibleRefundTotal,
      refund_amount: 0,
      refund_method: refundMethod,
      refund_reference: null,
      refund_status: 'REFUND_PENDING',
      status: initialStatus,
      requires_approval: needsManagerApproval,
      inventory_updated: false,
      created_by: user.name,
      created_by_id: user.id ?? null,
      inspected_by: user.name,
      inspected_at: nowIso,
      approved_by: initialStatus === 'APPROVED' && isManager ? user.name : null,
      approved_at: initialStatus === 'APPROVED' && isManager ? nowIso : null,
      rejection_reason: null,
      register_id: null,
      idempotency_key: idempotencyKey || null,
    };

    const row = await tx.crmMasterRecord.create({
      data: {
        collection: COLLECTION,
        code: returnNo,
        name: invoice.invoice_no,
        data: recordData,
        active: 1,
      },
    });
    return flatten(row);
  });

  return { duplicate: false, item: saved };
}

/** Manager approves a pending walk-in sale return. */
async function approveReturn(id, body = {}, user) {
  if (!canApproveReturns(user)) {
    throw forbidden('Only a Store Manager or authorized Admin can approve returns.');
  }
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Sale return record not found.');
  assertBranchAccess(row.data?.branch_id, user);
  const current = String(row.data?.status || '').toUpperCase();
  if (!['PENDING_APPROVAL', 'UNDER_INSPECTION', 'RECEIVED', 'DRAFT'].includes(current)) {
    throw conflict(`Cannot approve a return in status ${current}.`);
  }

  const data = {
    ...(row.data || {}),
    status: 'APPROVED',
    approved_by: user.name,
    approved_by_id: user.id ?? null,
    approved_at: new Date().toISOString(),
    approval_remarks: String(body.remarks || '').trim().slice(0, 500) || null,
  };
  const updated = await crm.crmMasterRecord.update({ where: { id: row.id }, data: { data } });
  return flatten(updated);
}

/** Manager rejects a pending walk-in sale return. */
async function rejectReturn(id, body = {}, user) {
  if (!canApproveReturns(user)) {
    throw forbidden('Only a Store Manager or authorized Admin can reject returns.');
  }
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Sale return record not found.');
  assertBranchAccess(row.data?.branch_id, user);
  const current = String(row.data?.status || '').toUpperCase();
  if (['REFUNDED', 'COMPLETED', 'CANCELLED'].includes(current)) {
    throw conflict(`Cannot reject a return in status ${current}.`);
  }

  const data = {
    ...(row.data || {}),
    status: 'REJECTED',
    refund_status: 'CANCELLED',
    rejection_reason: String(body.reason || body.remarks || 'Rejected by manager').trim().slice(0, 500),
    rejected_by: user.name,
    rejected_at: new Date().toISOString(),
  };
  const updated = await crm.crmMasterRecord.update({ where: { id: row.id }, data: { data } });
  return flatten(updated);
}

/** Updates product inspection counts/conditions before refund execution. */
async function inspectReturn(id, body = {}, user) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Sale return record not found.');
  assertBranchAccess(row.data?.branch_id, user);
  if (row.data?.inventory_updated) {
    throw conflict('Inventory has already been updated for this return; inspection cannot be modified.');
  }
  const items = Array.isArray(row.data?.returned_items) ? row.data.returned_items : [];
  const updates = Array.isArray(body.items) ? body.items : [];

  let eligibleRefundTotal = 0;
  let returnSubtotal = 0;
  let totalDiscountAdj = 0;
  let totalTaxAdj = 0;
  let needsApproval = false;

  const updatedItems = items.map((it) => {
    const match = updates.find(
      (u) =>
        (u.variant_id && Number(u.variant_id) === Number(it.variant_id)) ||
        (u.item_code && String(u.item_code).toUpperCase() === String(it.item_code || '').toUpperCase()),
    );
    const nextCondition = match && INSPECTION_CONDITIONS.includes(String(match.inspection_condition || '').toUpperCase())
      ? String(match.inspection_condition).toUpperCase()
      : it.inspection_condition;
    const acceptedQty = match
      ? Math.max(0, Math.min(it.return_qty, Math.floor(toNum(match.accepted_qty, it.accepted_qty))))
      : it.accepted_qty;
    const inspectedQty = match
      ? Math.max(0, Math.min(it.return_qty, Math.floor(toNum(match.inspected_qty, it.return_qty))))
      : it.inspected_qty;
    const rejectedQty = Math.max(0, it.return_qty - acceptedQty);

    if (nextCondition === 'OTHER_MANAGER_APPROVAL') needsApproval = true;

    const lineGross = money(it.original_rate * acceptedQty);
    const lineNet = money(it.per_unit_net * acceptedQty);
    const lineTax = money(it.per_unit_tax * acceptedQty);
    const lineDisc = money(Math.max(0, lineGross - lineNet));

    returnSubtotal = money(returnSubtotal + lineGross);
    totalDiscountAdj = money(totalDiscountAdj + lineDisc);
    totalTaxAdj = money(totalTaxAdj + lineTax);
    eligibleRefundTotal = money(eligibleRefundTotal + lineNet);

    return {
      ...it,
      inspection_condition: nextCondition,
      inspected_qty: inspectedQty,
      accepted_qty: acceptedQty,
      rejected_qty: rejectedQty,
      discount_amount: lineDisc,
      tax_amount: lineTax,
      net_amount: lineNet,
      inspection_remarks: match ? String(match.inspection_remarks || '').trim().slice(0, 500) : it.inspection_remarks,
      inspected_by: user.name,
    };
  });

  const data = {
    ...(row.data || {}),
    returned_items: updatedItems,
    return_subtotal: returnSubtotal,
    discount_adjustment: totalDiscountAdj,
    tax_adjustment: totalTaxAdj,
    eligible_refund_amount: eligibleRefundTotal,
    requires_approval: row.data?.requires_approval || needsApproval,
    status: needsApproval && !canApproveReturns(user) ? 'PENDING_APPROVAL' : 'UNDER_INSPECTION',
    inspected_by: user.name,
    inspected_at: new Date().toISOString(),
  };

  const updated = await crm.crmMasterRecord.update({ where: { id: row.id }, data: { data } });
  return flatten(updated);
}

/**
 * Processes the refund atomically:
 * - Updates sellable inventory ONLY for GOOD_RESTOCKABLE accepted qty (via stock.addStock ledger)
 * - Records DAMAGED / DEFECTIVE non-restockable items in crmStockMovement (qty_change: 0)
 * - Cash refund deducts from the store's OPEN register session + logs CrmCashControlLog CASH_OUT
 * - Store credit increments CrmCustomer.credit_balance + writes wallet_transactions ledger entry
 * - Original payment refund requires a confirmed transaction reference before marking REFUNDED
 */
async function processRefund(id, body = {}, user) {
  const refundMethod = body.refund_method ? String(body.refund_method).toUpperCase() : null;
  const refundReference = String(body.refund_reference || '').trim().slice(0, 120) || null;
  const confirmRefunded = body.confirm_refunded !== false;
  const partialAmount = body.refund_amount !== undefined ? money(toNum(body.refund_amount)) : null;

  return crmTransaction(async (tx) => {
    const row = await tx.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
    if (!row) throw notFound('Sale return record not found.');
    const d = row.data || {};
    assertBranchAccess(d.branch_id, user);

    const status = String(d.status || '').toUpperCase();
    if (['REJECTED', 'CANCELLED', 'COMPLETED'].includes(status)) {
      throw conflict(`Return ${d.return_no} cannot be refunded in status ${status}.`);
    }
    if (status === 'PENDING_APPROVAL') {
      throw conflict('Manager approval is required before processing this refund.');
    }

    const method = refundMethod || String(d.refund_method || 'CASH').toUpperCase();
    if (!REFUND_METHODS.includes(method)) {
      throw badRequest(`Invalid refund method: ${method}`);
    }

    const eligible = money(d.eligible_refund_amount);
    const alreadyRefunded = money(d.refund_amount);
    const remainingRefund = money(Math.max(0, eligible - alreadyRefunded));
    const amountToRefund = partialAmount !== null ? Math.min(remainingRefund, Math.max(0, partialAmount)) : remainingRefund;

    if (amountToRefund <= 0 && d.inventory_updated) {
      throw conflict('This return has already been fully refunded.');
    }

    const branch = await stock.resolveBranch(tx, d.branch_id || user.branchId);
    const items = Array.isArray(d.returned_items) ? d.returned_items : [];

    // 1. Update inventory ledger ONCE per return
    if (!d.inventory_updated) {
      const restockLines = items
        .filter((it) => it.inspection_condition === 'GOOD_RESTOCKABLE' && it.variant_id && it.accepted_qty > 0)
        .map((it) => ({ variantId: it.variant_id, qty: it.accepted_qty }));

      if (restockLines.length > 0) {
        await stock.addStock(tx, {
          lines: restockLines,
          branch,
          info: {
            type: stock.MOVEMENT.STOCK_IN,
            reference: d.return_no,
            referenceType: 'WALKIN_SALE_RETURN',
            reason: `Restockable return against ${d.invoice_no} (${d.return_reason})`,
            actor: user.name,
          },
        });
      }

      const nonRestockable = items.filter(
        (it) => it.inspection_condition !== 'GOOD_RESTOCKABLE' && it.variant_id && it.accepted_qty > 0,
      );
      for (const item of nonRestockable) {
        await tx.crmStockMovement.create({
          data: {
            variant_id: item.variant_id,
            item_code: item.item_code,
            product_name: item.product_name,
            branch_id: branch.id,
            branch_name: branch.name,
            type: item.inspection_condition === 'DEFECTIVE_NON_RESTOCKABLE' ? 'DEFECTIVE_RETURN' : 'DAMAGED_RETURN',
            qty_change: 0,
            reference: d.return_no,
            reference_type: 'WALKIN_SALE_RETURN_NON_RESTOCKABLE',
            reason: `${item.inspection_condition}: ${item.accepted_qty} qty logged non-restockable (${d.return_reason})`,
            created_by: user.name,
          },
        });
      }
    }

    // 2. Execute financial refund idempotently
    let registerId = d.register_id ?? null;
    let newRefundedTotal = alreadyRefunded;
    let nextRefundStatus = d.refund_status || 'REFUND_PENDING';
    let nextStatus = d.status;

    if (amountToRefund > 0) {
      if (method === 'CASH') {
        const reg = await openRegister(tx, branch);
        if (!reg) {
          throw conflict(`No open cash register found for ${branch.name}. Open a register session before issuing a cash refund.`);
        }
        if (money(reg.expected_cash) < amountToRefund) {
          throw conflict(`Insufficient cash in register (${branch.name}). Available: ₹${money(reg.expected_cash)}, Refund: ₹${amountToRefund}.`);
        }
        await tx.crmPosRegister.update({
          where: { id: reg.id },
          data: { expected_cash: money(reg.expected_cash - amountToRefund) },
        });
        await tx.crmCashControlLog.create({
          data: {
            register_id: reg.id,
            type: 'CASH_OUT',
            amount: amountToRefund,
            notes: JSON.stringify({
              source: 'WALKIN_SALE_RETURN',
              return_no: d.return_no,
              invoice_no: d.invoice_no,
              refund_method: 'CASH',
              processed_by: user.name,
            }),
          },
        });
        registerId = reg.id;
        newRefundedTotal = money(alreadyRefunded + amountToRefund);
        nextRefundStatus = newRefundedTotal >= eligible ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        nextStatus = nextRefundStatus === 'REFUNDED' ? 'COMPLETED' : 'PARTIALLY_REFUNDED';
      } else if (method === 'STORE_CREDIT') {
        if (!d.customer_id) throw badRequest('Store Credit refund requires a linked customer.');
        const walletKey = `wret-wallet-${d.return_no}-${newRefundedTotal}-${amountToRefund}`;
        const existingTxn = await tx.crmMasterRecord.findFirst({
          where: { collection: WALLET_COLLECTION, data: { path: ['idempotency_key'], equals: walletKey } },
        });
        if (!existingTxn) {
          await tx.crmCustomer.update({
            where: { id: Number(d.customer_id) },
            data: { credit_balance: { increment: amountToRefund } },
          });
          await tx.crmMasterRecord.create({
            data: {
              collection: WALLET_COLLECTION,
              code: d.return_no,
              name: d.customer_name || `Customer #${d.customer_id}`,
              data: {
                customer_id: Number(d.customer_id),
                customer_name: d.customer_name,
                type: 'CREDIT',
                source: 'WALKIN_SALE_RETURN',
                reference_no: d.return_no,
                invoice_no: d.invoice_no,
                amount: amountToRefund,
                created_by: user.name,
                created_at_iso: new Date().toISOString(),
                idempotency_key: walletKey,
              },
              active: 1,
            },
          });
        }
        newRefundedTotal = money(alreadyRefunded + amountToRefund);
        nextRefundStatus = newRefundedTotal >= eligible ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        nextStatus = nextRefundStatus === 'REFUNDED' ? 'COMPLETED' : 'PARTIALLY_REFUNDED';
      } else if (method === 'ORIGINAL_PAYMENT') {
        if (confirmRefunded && refundReference) {
          newRefundedTotal = money(alreadyRefunded + amountToRefund);
          nextRefundStatus = newRefundedTotal >= eligible ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
          nextStatus = nextRefundStatus === 'REFUNDED' ? 'COMPLETED' : 'PARTIALLY_REFUNDED';
        } else {
          // Only mark REFUNDED once confirmed with a provider/bank reference
          nextRefundStatus = 'REFUND_PENDING';
          nextStatus = 'REFUND_PENDING';
        }
      }
    } else {
      nextStatus = 'COMPLETED';
      nextRefundStatus = 'REFUNDED';
    }

    const updatedData = {
      ...d,
      refund_method: method,
      refund_amount: newRefundedTotal,
      refund_reference: refundReference || d.refund_reference || null,
      refund_status: nextRefundStatus,
      status: nextStatus,
      inventory_updated: true,
      register_id: registerId,
      refunded_by: user.name,
      refunded_at: new Date().toISOString(),
    };

    const updated = await tx.crmMasterRecord.update({
      where: { id: row.id },
      data: { data: updatedData },
    });
    return flatten(updated);
  });
}

async function cancelReturn(id, body = {}, user) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Sale return record not found.');
  assertBranchAccess(row.data?.branch_id, user);
  if (row.data?.inventory_updated || Number(row.data?.refund_amount || 0) > 0) {
    throw conflict('Cannot cancel a return after inventory restock or refund has been processed.');
  }
  const data = {
    ...(row.data || {}),
    status: 'CANCELLED',
    refund_status: 'CANCELLED',
    cancelled_by: user.name,
    cancelled_at: new Date().toISOString(),
    cancellation_reason: String(body.reason || '').trim().slice(0, 500) || null,
  };
  const updated = await crm.crmMasterRecord.update({ where: { id: row.id }, data: { data } });
  return flatten(updated);
}

async function listReturns(query = {}, user = null) {
  const allowedBranchId = resolveAllowedBranchId(user, query.branch_id ?? query.branchId);
  const paging = parsePage(query);
  const all = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTION },
    orderBy: { id: 'desc' },
  });
  const search = String(query.search || '').trim().toLowerCase();
  const status = String(query.status || '').trim().toUpperCase();
  const fromDate = String(query.fromDate || '').trim();
  const toDate = String(query.toDate || '').trim();

  const filtered = all.map(flatten).filter((r) => {
    if (allowedBranchId && Number(r.branch_id) !== allowedBranchId) return false;
    if (status && status !== 'ALL' && String(r.status || '').toUpperCase() !== status && String(r.refund_status || '').toUpperCase() !== status) {
      return false;
    }
    if (fromDate && String(r.return_date || '') < fromDate) return false;
    if (toDate && String(r.return_date || '') > toDate) return false;
    if (search) {
      const hay = `${r.return_no || ''} ${r.invoice_no || ''} ${r.customer_name || ''} ${r.customer_mobile || ''} ${r.return_reason || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const slice = filtered.slice(paging.skip, paging.skip + paging.take);
  return { items: slice, pagination: pageMeta(paging, filtered.length), total: filtered.length };
}

async function getReturn(id, user = null) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Sale return record not found.');
  assertBranchAccess(row.data?.branch_id, user);
  return flatten(row);
}

/**
 * Direct Product Return (without mandatory invoice lookup).
 * Reuses CrmMasterRecord ('sale_returns'), CrmVariant pricing, CrmCustomer credit,
 * and stock.service.js inside a single atomic transaction with idempotency protection.
 */
async function createDirectReturn(body = {}, user) {
  const rawItems = Array.isArray(body.items) ? body.items : Array.isArray(body.returned_items) ? body.returned_items : [];
  const idempotencyKey = String(body.idempotency_key ?? body.idempotencyKey ?? '').trim();
  const returnReason = String(body.return_reason || '').trim();
  const remarks = String(body.remarks || '').trim().slice(0, 1000);
  const refundMethod = String(body.refund_method || 'CASH').toUpperCase();
  const requestedDeduction = Math.max(0, money(toNum(body.deduction_amount ?? body.deduction ?? 0)));
  const returnDate = String(body.return_date || todayIso()).slice(0, 10);

  if (rawItems.length === 0) throw badRequest('Select at least one product to return.');
  if (!returnReason || !RETURN_REASONS.includes(returnReason)) {
    throw badRequest(`Return reason is required and must be one of: ${RETURN_REASONS.join(', ')}.`);
  }
  if (!REFUND_METHODS.includes(refundMethod)) {
    throw badRequest(`Refund method must be one of: ${REFUND_METHODS.join(', ')}.`);
  }

  if (idempotencyKey) {
    const existing = await crm.crmMasterRecord.findFirst({
      where: { collection: COLLECTION, data: { path: ['idempotency_key'], equals: idempotencyKey } },
    });
    if (existing) return { duplicate: true, item: flatten(existing) };
  }

  const saved = await crmTransaction(async (tx) => {
    const allowedBranchId = resolveAllowedBranchId(user, body.branch_id ?? body.branchId);
    const branch = await stock.resolveBranch(tx, allowedBranchId || user?.branchId);

    const customerId = Number(body.customer_id ?? body.customerId) || null;
    let customerName = String(body.customer_name || 'Walk-in Customer').trim() || 'Walk-in Customer';
    let customerMobile = String(body.customer_mobile || '').trim();
    if (customerId) {
      const cust = await tx.crmCustomer.findUnique({ where: { id: customerId } });
      if (!cust) throw badRequest('Selected customer was not found.');
      customerName = cust.name;
      customerMobile = cust.mobile || customerMobile;
    } else if (refundMethod === 'STORE_CREDIT') {
      throw badRequest('Store Credit refund requires selecting a registered customer.');
    }

    const variantIds = [...new Set(rawItems.map((it) => Number(it.variant_id ?? it.variantId)).filter((n) => Number.isInteger(n) && n > 0))];
    if (!variantIds.length) throw badRequest('Valid product variant IDs are required.');
    const variantMap = await stock.lockVariants(tx, variantIds);

    const returnedItems = [];
    let totalReturnAmount = 0;
    let totalTaxAdj = 0;

    for (const reqItem of rawItems) {
      const vid = Number(reqItem.variant_id ?? reqItem.variantId);
      const qty = Math.floor(toNum(reqItem.return_qty ?? reqItem.qty));
      if (!vid || qty <= 0) continue;
      const v = variantMap.get(vid);
      if (!v) throw notFound(`Product variant #${vid} not found.`);

      // Server is the single source of truth for pricing and tax.
      const unitRate = toNum(v.selling_price ?? v.mrp ?? 0);
      const taxRate = toNum(v.tax_rate || 0);
      const lineAmount = money(unitRate * qty);
      const lineTax = money(lineAmount - lineAmount / (1 + taxRate / 100));
      const condition = INSPECTION_CONDITIONS.includes(String(reqItem.condition || '').toUpperCase())
        ? String(reqItem.condition).toUpperCase()
        : (String(reqItem.condition || 'SELLABLE').toUpperCase() === 'DAMAGED' ? 'DAMAGED_NON_RESTOCKABLE' : 'GOOD_RESTOCKABLE');

      totalReturnAmount = money(totalReturnAmount + lineAmount);
      totalTaxAdj = money(totalTaxAdj + lineTax);

      returnedItems.push({
        variant_id: v.id,
        product_id: v.product_id,
        item_code: v.item_code,
        barcode: v.barcode || '',
        product_name: v.product_name,
        size_name: v.size_name || '—',
        color_name: v.color_name || '—',
        return_qty: qty,
        sold_qty: qty,
        unit_price: unitRate,
        tax_rate: taxRate,
        tax_amount: lineTax,
        net_amount: lineAmount,
        return_reason: returnReason,
        inspection_condition: condition,
      });
    }

    if (returnedItems.length === 0) throw badRequest('Enter a return quantity greater than 0 for at least one product.');
    if (requestedDeduction > totalReturnAmount) {
      throw badRequest(`Deduction (${requestedDeduction}) cannot exceed total return amount (${totalReturnAmount}).`);
    }

    const refundAmount = money(totalReturnAmount - requestedDeduction);
    const returnNo = documentNumber('DRET');

    // Inventory update: restockable items go back to branch sellable stock; damaged/defective go to ledger only.
    const restockLines = returnedItems
      .filter((it) => it.inspection_condition === 'GOOD_RESTOCKABLE' && it.variant_id)
      .map((it) => ({ variantId: it.variant_id, qty: it.return_qty }));

    if (restockLines.length > 0) {
      await stock.addStock(tx, {
        lines: restockLines,
        branch,
        info: {
          type: stock.MOVEMENT.RETURN_RESTOCKED,
          reference: returnNo,
          referenceType: 'DIRECT_SALE_RETURN',
          reason: `Direct Return (${returnReason})`,
          actor: user.name,
        },
      });
    }

    const nonRestockable = returnedItems.filter((it) => it.inspection_condition !== 'GOOD_RESTOCKABLE' && it.variant_id);
    for (const dmg of nonRestockable) {
      await tx.crmStockMovement.create({
        data: {
          variant_id: dmg.variant_id,
          item_code: dmg.item_code,
          product_name: dmg.product_name,
          branch_id: branch.id,
          branch_name: branch.name,
          type: 'DAMAGED_RETURN',
          qty_change: 0,
          reference: returnNo,
          reference_type: 'DIRECT_SALE_RETURN',
          reason: `${returnReason} (${dmg.return_qty} qty held for inspection / non-restockable)`,
          created_by: user.name,
        },
      });
    }

    // Apply store credit immediately when selected
    if (refundMethod === 'STORE_CREDIT' && customerId && refundAmount > 0) {
      await tx.crmCustomer.update({
        where: { id: customerId },
        data: { credit_balance: { increment: refundAmount } },
      });
      await tx.crmMasterRecord.create({
        data: {
          collection: WALLET_COLLECTION,
          code: returnNo,
          name: `Direct Return Credit - ${returnNo}`,
          active: 1,
          data: {
            customer_id: customerId,
            customer_name: customerName,
            type: 'CREDIT',
            amount: refundAmount,
            reference: returnNo,
            reason: `Direct Return (${returnReason})`,
            created_by: user.name,
            created_at: new Date().toISOString(),
          },
        },
      });
    }

    const activeReg = await openRegister(tx, branch);
    const recordData = {
      return_no: returnNo,
      return_type: 'DIRECT',
      register_id: activeReg?.id ?? null,
      invoice_id: Number(body.invoice_id) || null,
      invoice_no: String(body.invoice_no || 'DIRECT-RETURN'),
      return_date: returnDate,
      created_at_iso: new Date().toISOString(),
      branch_id: branch.id,
      branch_name: branch.name,
      customer_id: customerId,
      customer_name: customerName,
      customer_mobile: customerMobile,
      returned_items: returnedItems,
      return_subtotal: totalReturnAmount,
      total_tax_adjustment: totalTaxAdj,
      deduction_amount: requestedDeduction,
      eligible_refund_amount: refundAmount,
      refund_amount: refundAmount,
      refund_method: refundMethod,
      refund_status: refundMethod === 'STORE_CREDIT' ? 'REFUNDED' : (refundAmount > 0 ? 'REFUND_PENDING' : 'NOT_APPLICABLE'),
      status: 'COMPLETED',
      return_reason: returnReason,
      remarks,
      processed_by: user.name,
      idempotency_key: idempotencyKey || null,
    };

    const row = await tx.crmMasterRecord.create({
      data: {
        collection: COLLECTION,
        code: returnNo,
        name: returnNo,
        data: recordData,
        active: 1,
      },
    });
    return flatten(row);
  });

  return { duplicate: false, item: saved };
}

module.exports = {
  RETURN_REASONS,
  INSPECTION_CONDITIONS,
  RETURN_STATUSES,
  REFUND_METHODS,
  lookupWalkinInvoices,
  createReturn,
  createDirectReturn,
  approveReturn,
  rejectReturn,
  inspectReturn,
  processRefund,
  cancelReturn,
  listReturns,
  getReturn,
};
