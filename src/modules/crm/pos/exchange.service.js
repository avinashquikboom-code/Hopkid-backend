/**
 * Customer Order Return & Sales Exchange service.
 * Reuses CrmInvoice (read-only), CrmMasterRecord (collection: 'exchanges'),
 * CrmCustomer (store credit), and stock.service.js (branch-safe atomic stock).
 */
const { crm, crmTransaction } = require('../../../database');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, money } = require('../../../common/utils/documentNumber');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const stock = require('../../inventory/stock.service');
const { flatten } = require('../shared/records');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');

const COLLECTION = 'exchanges';
const RETURN_REASONS = [
  'Damaged Product',
  'Wrong Product',
  'Size Issue',
  'Color Issue',
  'Customer Not Satisfied',
  'Other',
];

const toNum = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Sums previously returned quantities per variant_id/item_code across BOTH exchanges and walk-in sale returns. */
async function getReturnedQtyMap(tx, invoiceId, invoiceNo) {
  const rows = await tx.crmMasterRecord.findMany({
    where: { collection: { in: [COLLECTION, 'sale_returns'] } },
    select: { id: true, collection: true, data: true },
  });
  const byVariant = new Map();
  const byCode = new Map();
  const previousExchanges = [];
  for (const row of rows) {
    const d = row.data || {};
    const rowStatus = String(d.status || '').toUpperCase();
    if (rowStatus === 'CANCELLED' || rowStatus === 'REJECTED') continue;
    const sameId = invoiceId && Number(d.invoice_id) === Number(invoiceId);
    const sameNo = invoiceNo && String(d.invoice_no || '').toUpperCase() === String(invoiceNo).toUpperCase();
    if (!sameId && !sameNo) continue;
    if (row.collection === COLLECTION) {
      previousExchanges.push({
        id: row.id,
        return_id: d.return_id || '',
        exchange_no: d.exchange_no || '',
        exchange_date: d.exchange_date || '',
        status: d.status || 'RETURNED',
        return_amount: money(d.return_amount),
        new_amount: money(d.new_amount),
        net_difference: money(d.net_difference ?? (toNum(d.new_amount) - toNum(d.return_amount))),
      });
    }
    const items = Array.isArray(d.returned_items) ? d.returned_items : Array.isArray(d.items) ? d.items : [];
    for (const it of items) {
      const qty = Math.max(0, Math.floor(toNum(it.return_qty ?? it.qty)));
      if (!qty) continue;
      if (it.variant_id) byVariant.set(Number(it.variant_id), (byVariant.get(Number(it.variant_id)) || 0) + qty);
      if (it.item_code) {
        const key = String(it.item_code).toUpperCase();
        byCode.set(key, (byCode.get(key) || 0) + qty);
      }
    }
  }
  return { byVariant, byCode, previousExchanges };
}

/** Formats an invoice with line-level returnable quantities and original pricing/tax. */
async function enrichInvoiceForReturn(tx, invoice) {
  const { byVariant, byCode, previousExchanges } = await getReturnedQtyMap(tx, invoice.id, invoice.invoice_no);
  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const items = rawItems.map((it, idx) => {
    const variantId = Number(it.variant_id) || null;
    const itemCode = String(it.item_code || it.sku || '').trim();
    const purchasedQty = Math.max(0, Math.floor(toNum(it.qty ?? it.quantity, 1)));
    const returnedQty = variantId
      ? (byVariant.get(variantId) || 0)
      : (itemCode ? (byCode.get(itemCode.toUpperCase()) || 0) : 0);
    const returnableQty = Math.max(0, purchasedQty - returnedQty);
    const unitPrice = toNum(it.unit_cost ?? it.selling_price ?? it.mrp ?? it.price);
    const discountPct = toNum(it.discount_percent);
    const addDiscountPct = toNum(it.additional_discount_percent);
    const taxRate = toNum(it.tax_rate);
    const lineGross = money(unitPrice * purchasedQty);
    const lineDiscAmt = money(
      it.discount_amount !== undefined
        ? toNum(it.discount_amount)
        : lineGross * (1 - (1 - discountPct / 100) * (1 - addDiscountPct / 100))
    );
    const netAmount = money(it.net_amount ?? (lineGross - lineDiscAmt));
    const perUnitNet = purchasedQty > 0 ? money(netAmount / purchasedQty) : unitPrice;
    const perUnitDisc = purchasedQty > 0 ? money(lineDiscAmt / purchasedQty) : 0;
    const lineTaxAmt = money(netAmount - netAmount / (1 + taxRate / 100));
    const perUnitTax = purchasedQty > 0 ? money(lineTaxAmt / purchasedQty) : 0;

    return {
      line_index: idx,
      variant_id: variantId,
      item_code: itemCode,
      product_name: String(it.product_name || it.name || 'Item'),
      image_url: it.image_url || it.imageUrl || null,
      size_name: it.size_name || it.size || '—',
      color_name: it.color_name || it.color || '—',
      purchased_qty: purchasedQty,
      returned_qty: returnedQty,
      returnable_qty: returnableQty,
      unit_price: unitPrice,
      discount_percent: discountPct,
      discount_amount: lineDiscAmt,
      per_unit_discount: perUnitDisc,
      tax_rate: taxRate,
      tax_amount: lineTaxAmt,
      per_unit_tax: perUnitTax,
      net_amount: netAmount,
      per_unit_net: perUnitNet,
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
    grand_total: money(invoice.total_amount),
    status: invoice.status,
    ref_no: invoice.ref_no || '',
    eligible: String(invoice.status).toUpperCase() === 'COMPLETED',
    previous_exchanges: previousExchanges,
    items,
  };
}

/** Searches and paginates eligible COMPLETED invoices for Sales Return / Exchange lookup. */
async function lookupInvoices(query = {}, user = null) {
  const unrestricted = !user || isUnrestrictedAdmin(user);
  const requestedBranchId = Number(query.branch_id ?? query.branchId) || null;
  const branchId = !unrestricted && user?.branchId ? Number(user.branchId) : requestedBranchId;
  const customerId = Number(query.customer_id ?? query.customerId) || null;
  const customerMobile = String(query.customer_mobile ?? query.customerMobile ?? '').trim();
  const walkInOnly = String(query.walk_in ?? query.walkIn ?? '').toLowerCase() === 'true';
  const q = String(query.q ?? query.search ?? query.invoiceNo ?? query.mobile ?? '').trim();
  const date = String(query.date || '').trim();
  const fromDate = String(query.fromDate || '').trim();
  const toDate = String(query.toDate || '').trim();
  const eligibility = String(query.eligibility || 'ELIGIBLE').trim().toUpperCase();
  const paging = parsePage({ page: query.page || 1, limit: query.limit || 10 });

  const clauses = [{ status: 'COMPLETED' }];
  if (branchId > 0) {
    // Store users only see their own branch; include legacy NULL branch_id invoices for admins.
    clauses.push(unrestricted ? { OR: [{ branch_id: branchId }, { branch_id: null }] } : { branch_id: branchId });
  }

  let matchedCustomer = null;
  if (customerId > 0) {
    matchedCustomer = await crm.crmCustomer.findUnique({ where: { id: customerId }, select: { id: true, name: true, mobile: true } });
    const legacyMatch = [{ customer_id: customerId }];
    if (matchedCustomer?.name) {
      legacyMatch.push({ AND: [{ customer_id: null }, { customer_name: { equals: matchedCustomer.name, mode: 'insensitive' } }] });
    }
    clauses.push({ OR: legacyMatch });
  } else if (walkInOnly) {
    clauses.push({ customer_id: null });
  }

  if (date) clauses.push({ invoice_date: { startsWith: date } });
  if (fromDate) clauses.push({ invoice_date: { gte: fromDate } });
  if (toDate) clauses.push({ invoice_date: { lte: `${toDate}T23:59:59.999Z` } });

  const baseInvoices = await crm.crmInvoice.findMany({
    where: { AND: clauses },
    orderBy: { id: 'desc' },
    take: 250,
  });

  const ql = q.toLowerCase();
  const mobileDigits = customerMobile.replace(/\D/g, '');
  const custDigits = String(matchedCustomer?.mobile || '').replace(/\D/g, '');
  const searched = baseInvoices.filter((inv) => {
    const invMobile = String(inv.adjustments?.customerMobile || inv.customer_mobile || '');
    const invMobileDigits = invMobile.replace(/\D/g, '');
    if (mobileDigits && !invMobileDigits.includes(mobileDigits)) return false;
    // Extra safety: if matched by legacy customer_name without customer_id, reject when a different mobile is on the invoice.
    if (matchedCustomer && inv.customer_id === null && invMobileDigits && custDigits && !invMobileDigits.endsWith(custDigits.slice(-10))) {
      return false;
    }
    if (ql) {
      const hay = `${inv.invoice_no || ''} ${inv.ref_no || ''} ${inv.customer_name || ''} ${invMobile}`.toLowerCase();
      if (!hay.includes(ql)) return false;
    }
    return true;
  });

  const enrichedAll = await Promise.all(searched.map((inv) => enrichInvoiceForReturn(crm, inv)));
  const withMeta = enrichedAll.map((inv) => {
    const totalPurchased = inv.items.reduce((s, it) => s + Number(it.purchased_qty || 0), 0);
    const totalReturned = inv.items.reduce((s, it) => s + Number(it.returned_qty || 0), 0);
    const totalRemaining = inv.items.reduce((s, it) => s + Number(it.returnable_qty || 0), 0);
    let eligibility_status = 'ELIGIBLE';
    if (totalRemaining <= 0) eligibility_status = 'FULLY_RETURNED';
    else if (totalReturned > 0) eligibility_status = 'PARTIALLY_RETURNED';
    return {
      ...inv,
      total_purchased_qty: totalPurchased,
      total_returned_qty: totalReturned,
      total_remaining_qty: totalRemaining,
      eligibility_status,
    };
  });

  const filtered = withMeta.filter((inv) => {
    if (eligibility === 'ALL') return true;
    if (eligibility === 'ELIGIBLE') return inv.total_remaining_qty > 0;
    if (eligibility === 'PARTIALLY_RETURNED') return inv.eligibility_status === 'PARTIALLY_RETURNED';
    if (eligibility === 'FULLY_RETURNED') return inv.eligibility_status === 'FULLY_RETURNED';
    return true;
  });

  const items = filtered.slice(paging.skip, paging.skip + paging.take);
  return { items, pagination: pageMeta(paging, filtered.length), total: filtered.length };
}

/** Fetches a single original invoice with canonical enriched line items and returnable quantities. */
async function getInvoiceForExchange(invoiceId, user = null) {
  const id = Number(invoiceId);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('Valid invoice ID is required.');
  const invoice = await crm.crmInvoice.findUnique({ where: { id } });
  if (!invoice) throw notFound('Original invoice not found.');
  if (user && !isUnrestrictedAdmin(user) && user.branchId && invoice.branch_id && Number(invoice.branch_id) !== Number(user.branchId)) {
    throw conflict('Not authorized to access an invoice from another branch.');
  }
  return enrichInvoiceForReturn(crm, invoice);
}

/** Backwards-compatible array helper for existing callers. */
async function lookupInvoicesList(query = {}, user = null) {
  const res = await lookupInvoices({ ...query, page: 1, limit: 25 }, user);
  return res.items;
}

/** Executes a transactional Return & Sales Exchange without altering the original invoice. */
async function createExchange(body = {}, user) {
  const invoiceId = Number(body.invoice_id ?? body.invoiceId);
  const rawReturns = Array.isArray(body.returned_items) ? body.returned_items : [];
  const rawNew = Array.isArray(body.exchange_items) ? body.exchange_items : [];
  const idempotencyKey = String(body.idempotency_key ?? body.idempotencyKey ?? '').trim();

  if (!Number.isInteger(invoiceId) || invoiceId <= 0) throw badRequest('Valid original invoice_id is required.');
  if (rawReturns.length === 0) throw badRequest('Select at least one product to return.');

  if (idempotencyKey) {
    const existing = await crm.crmMasterRecord.findFirst({
      where: { collection: COLLECTION, data: { path: ['idempotency_key'], equals: idempotencyKey } },
    });
    if (existing) return { duplicate: true, item: flatten(existing) };
  }

  const saved = await crmTransaction(async (tx) => {
    const invoice = await tx.crmInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw notFound('Original invoice not found.');
    if (String(invoice.status).toUpperCase() !== 'COMPLETED') {
      throw conflict(`Only COMPLETED invoices can be returned or exchanged. Current status: ${invoice.status}.`);
    }

    const enriched = await enrichInvoiceForReturn(tx, invoice);
    const branch = await stock.resolveBranch(tx, body.branch_id || invoice.branch_id || user.branchId);

    // 1. Validate returned items strictly against original invoice lines & prior returns
    const returnedItems = [];
    let returnGross = 0;
    let returnDiscount = 0;
    let returnTax = 0;
    let returnCredit = 0;

    for (const reqItem of rawReturns) {
      const qty = Math.floor(toNum(reqItem.return_qty ?? reqItem.qty));
      if (qty <= 0) continue;

      const line = enriched.items.find((it) =>
        (reqItem.variant_id && it.variant_id === Number(reqItem.variant_id)) ||
        (reqItem.item_code && it.item_code.toUpperCase() === String(reqItem.item_code).toUpperCase())
      );
      if (!line) throw badRequest(`Product "${reqItem.item_code || reqItem.product_name}" was not found on invoice ${invoice.invoice_no}.`);
      if (qty > line.returnable_qty) {
        throw conflict(`Cannot return ${qty} of ${line.product_name}. Maximum returnable quantity is ${line.returnable_qty}.`);
      }

      const condition = String(reqItem.condition || 'SELLABLE').toUpperCase() === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
      const reason = RETURN_REASONS.includes(reqItem.reason) ? reqItem.reason : (reqItem.reason ? String(reqItem.reason) : 'Other');
      const lineGross = money(line.unit_price * qty);
      const lineDisc = money(line.per_unit_discount * qty);
      const lineNet = money(line.per_unit_net * qty);
      const lineTax = money(line.per_unit_tax * qty);

      returnGross = money(returnGross + lineGross);
      returnDiscount = money(returnDiscount + lineDisc);
      returnTax = money(returnTax + lineTax);
      returnCredit = money(returnCredit + lineNet);

      returnedItems.push({
        variant_id: line.variant_id,
        item_code: line.item_code,
        product_name: line.product_name,
        size_name: line.size_name,
        color_name: line.color_name,
        return_qty: qty,
        unit_price: line.unit_price,
        discount_amount: lineDisc,
        tax_rate: line.tax_rate,
        tax_amount: lineTax,
        net_amount: lineNet,
        reason,
        condition,
      });
    }

    if (returnedItems.length === 0) throw badRequest('Enter a return quantity greater than 0 for at least one product.');

    // 2. Validate & lock new exchange variants (if any)
    const exchangeItems = [];
    let newGross = 0;
    let newDiscount = 0;
    let newTax = 0;
    let newTotal = 0;

    const newVariantIds = rawNew.map((n) => Number(n.variant_id)).filter((n) => Number.isInteger(n) && n > 0);
    const variantMap = newVariantIds.length > 0 ? await stock.lockVariants(tx, newVariantIds) : new Map();

    for (const reqNew of rawNew) {
      const qty = Math.floor(toNum(reqNew.qty ?? reqNew.quantity));
      const vid = Number(reqNew.variant_id);
      if (qty <= 0 || !vid) continue;
      const v = variantMap.get(vid);
      if (!v) throw notFound(`Replacement variant #${vid} not found.`);

      // Validate branch-specific available stock (never silently pull from another branch).
      const level = await stock.levelOf(tx, v.id, branch.id);
      const branchAvailable = Math.max(0, level.on_hand - level.reserved);
      if (branchAvailable < qty) {
        throw conflict(
          `Insufficient stock at ${branch.name} for ${v.product_name} (${v.item_code}). Available: ${branchAvailable}, requested: ${qty}.`
        );
      }

      // Server is the single source of truth for replacement prices & tax rates.
      const unitPrice = toNum(v.selling_price ?? v.mrp);
      const discPct = Math.max(0, Math.min(100, toNum(reqNew.discount_percent)));
      const taxRate = toNum(v.tax_rate);
      const gross = money(unitPrice * qty);
      const disc = money(gross * (discPct / 100));
      const net = money(gross - disc);
      const tax = money(net - net / (1 + taxRate / 100));

      newGross = money(newGross + gross);
      newDiscount = money(newDiscount + disc);
      newTax = money(newTax + tax);
      newTotal = money(newTotal + net);

      exchangeItems.push({
        variant_id: v.id,
        item_code: v.item_code,
        product_name: v.product_name,
        size_name: v.size_name || '—',
        color_name: v.color_name || '—',
        qty,
        unit_price: unitPrice,
        discount_percent: discPct,
        discount_amount: disc,
        tax_rate: taxRate,
        tax_amount: tax,
        net_amount: net,
      });
    }

    const difference = money(newTotal - returnCredit); // >0 pay extra, <0 refund owed, 0 even
    const additionalPayment = difference > 0 ? difference : 0;
    const refundAmount = difference < 0 ? Math.abs(difference) : 0;

    const paymentMode = String(body.payment_mode || 'CASH').toUpperCase();
    const refundMethod = String(body.refund_method || (refundAmount > 0 ? 'CASH' : '')).toUpperCase();
    const requestedRefundStatus = refundAmount > 0
      ? (refundMethod === 'STORE_CREDIT' ? 'REFUNDED' : (String(body.refund_status || 'REFUND_PENDING').toUpperCase()))
      : 'NOT_APPLICABLE';

    const returnId = documentNumber('RET');
    const exchangeNo = documentNumber('EX');

    // 3. Concurrency-safe inventory updates
    const sellableReturnLines = returnedItems
      .filter((it) => it.condition === 'SELLABLE' && it.variant_id)
      .map((it) => ({ variantId: it.variant_id, qty: it.return_qty }));

    if (sellableReturnLines.length > 0) {
      await stock.addStock(tx, {
        lines: sellableReturnLines,
        branch,
        info: {
          type: stock.MOVEMENT.STOCK_IN,
          reference: returnId,
          referenceType: 'SALES_RETURN',
          reason: `Return against ${invoice.invoice_no}`,
          actor: user.name,
        },
      });
    }

    // Damaged items are logged without increasing sellable inventory
    const damagedItems = returnedItems.filter((it) => it.condition === 'DAMAGED' && it.variant_id);
    if (damagedItems.length > 0) {
      for (const dmg of damagedItems) {
        await tx.crmStockMovement.create({
          data: {
            variant_id: dmg.variant_id,
            item_code: dmg.item_code,
            product_name: dmg.product_name,
            branch_id: branch.id,
            branch_name: branch.name,
            type: 'DAMAGED_RETURN',
            qty_change: 0,
            reference: returnId,
            reference_type: 'DAMAGED_RETURN',
            reason: `${dmg.reason} (${dmg.return_qty} damaged qty not added to sellable stock)`,
            created_by: user.name,
          },
        });
      }
    }

    if (exchangeItems.length > 0) {
      // Strict branch-only deduction: prevents negative stock and never pulls from another branch.
      await stock.removeStock(tx, {
        lines: exchangeItems.map((it) => ({ variantId: it.variant_id, qty: it.qty })),
        branch,
        info: {
          type: stock.MOVEMENT.STOCK_OUT,
          reference: exchangeNo,
          referenceType: 'SALES_EXCHANGE',
          reason: `Exchange against ${invoice.invoice_no}`,
          actor: user.name,
        },
      });
    }

    // 4. Apply store credit atomically when selected
    if (refundAmount > 0 && refundMethod === 'STORE_CREDIT' && invoice.customer_id) {
      await tx.crmCustomer.update({
        where: { id: invoice.customer_id },
        data: { credit_balance: { increment: refundAmount } },
      });
    }

    const activeReg = await tx.crmPosRegister.findFirst({
      where: { branch_id: branch.id, status: 'OPEN' },
      orderBy: { id: 'desc' },
      select: { id: true },
    });

    const recordData = {
      return_id: returnId,
      exchange_no: exchangeNo,
      register_id: activeReg?.id ?? null,
      invoice_id: invoice.id,
      invoice_no: invoice.invoice_no,
      exchange_date: todayIso(),
      created_at_iso: new Date().toISOString(),
      branch_id: branch.id,
      branch_name: branch.name,
      customer_id: invoice.customer_id ?? null,
      customer_name: enriched.customer_name,
      customer_mobile: enriched.customer_mobile,
      returned_items: returnedItems,
      exchange_items: exchangeItems,
      return_gross_amount: returnGross,
      return_discount_amount: returnDiscount,
      return_tax_amount: returnTax,
      return_amount: returnCredit,
      new_gross_amount: newGross,
      new_discount_amount: newDiscount,
      new_tax_amount: newTax,
      new_amount: newTotal,
      net_difference: difference,
      additional_payment: additionalPayment,
      refund_amount: refundAmount,
      payment_mode: additionalPayment > 0 ? paymentMode : null,
      refund_method: refundAmount > 0 ? refundMethod : null,
      payment_status: additionalPayment > 0 ? 'PAID' : (refundAmount > 0 ? requestedRefundStatus : 'PAID'),
      refund_status: requestedRefundStatus,
      status: exchangeItems.length > 0 ? 'EXCHANGED' : 'RETURNED',
      notes: String(body.notes || '').trim(),
      processed_by: user.name,
      idempotency_key: idempotencyKey || null,
    };

    const row = await tx.crmMasterRecord.create({
      data: {
        collection: COLLECTION,
        code: exchangeNo,
        name: returnId,
        data: recordData,
        active: 1,
      },
    });
    return flatten(row);
  });

  return { duplicate: false, item: saved };
}

async function listExchanges(query = {}) {
  const paging = parsePage(query);
  const all = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTION },
    orderBy: { id: 'desc' },
  });
  const search = String(query.search || '').trim().toLowerCase();
  const branchId = Number(query.branch_id ?? query.branchId);
  const status = String(query.status || '').trim().toUpperCase();
  const fromDate = String(query.fromDate || '').trim();
  const toDate = String(query.toDate || '').trim();

  const filtered = all.map(flatten).filter((ex) => {
    if (status && status !== 'ALL' && String(ex.status || '').toUpperCase() !== status && String(ex.refund_status || '').toUpperCase() !== status) return false;
    if (branchId > 0 && Number(ex.branch_id) !== branchId) return false;
    if (fromDate && String(ex.exchange_date || '') < fromDate) return false;
    if (toDate && String(ex.exchange_date || '') > toDate) return false;
    if (search) {
      const hay = `${ex.return_id || ''} ${ex.exchange_no || ''} ${ex.invoice_no || ''} ${ex.customer_name || ''} ${ex.customer_mobile || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const slice = filtered.slice(paging.skip, paging.skip + paging.take);
  return { items: slice, pagination: pageMeta(paging, filtered.length), total: filtered.length };
}

async function getExchange(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Return/Exchange record not found.');
  return flatten(row);
}

async function updateRefundStatus(id, body = {}, user) {
  const allowed = ['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'];
  const nextStatus = String(body.refund_status ?? body.status ?? '').toUpperCase();
  if (!allowed.includes(nextStatus)) throw badRequest(`refund_status must be one of: ${allowed.join(', ')}`);

  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Return/Exchange record not found.');

  const data = {
    ...(row.data || {}),
    refund_status: nextStatus,
    payment_status: nextStatus,
    refund_reference: body.refund_reference || row.data?.refund_reference || null,
    refund_updated_by: user.name,
    refund_updated_at: new Date().toISOString(),
  };

  const updated = await crm.crmMasterRecord.update({ where: { id: row.id }, data: { data } });
  return flatten(updated);
}

module.exports = {
  RETURN_REASONS,
  lookupInvoices,
  lookupInvoicesList,
  getInvoiceForExchange,
  createExchange,
  listExchanges,
  getExchange,
  updateRefundStatus,
};
