/** Complete Purchase Return service: debit notes, eligibility check, GST, stock reversal & supplier ledger. */
const { crm, crmTransaction } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, money } = require('../../../common/utils/documentNumber');
const stock = require('../../inventory/stock.service');
const { flatten } = require('../shared/records');

const RETURNS = 'purchase-returns';

const dataOf = (row) => (row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

const formatReturn = (row) => {
  const d = dataOf(row);
  const items = Array.isArray(d.items) ? d.items : [];
  const totalQty = items.reduce((sum, i) => sum + Number(i.qty || 0), 0);
  return {
    id: row.id,
    code: row.code,
    debit_note_no: d.debit_note_no || d.return_no || row.code,
    return_no: d.return_no || d.debit_note_no || row.code,
    return_date: d.return_date || todayIso(),
    supplier_id: d.supplier_id || null,
    supplier_name: d.supplier_name || '—',
    supplier_bill_no: d.supplier_bill_no || '',
    branch_id: d.branch_id || null,
    branch_name: d.branch_name || '',
    pay_term: d.pay_term || '',
    due_date: d.due_date || '',
    reverse_charge: Boolean(d.reverse_charge),
    account_ledger: d.account_ledger || '',
    reason: d.reason || '',
    note: d.note || '',
    flat_discount_percent: Number(d.flat_discount_percent || 0),
    shipping_details: d.shipping_details || {},
    additional_expenses: Array.isArray(d.additional_expenses) ? d.additional_expenses : [],
    lr_documents: Array.isArray(d.lr_documents) ? d.lr_documents : [],
    cn_documents: Array.isArray(d.cn_documents) ? d.cn_documents : [],
    total_qty: Number(d.total_qty ?? totalQty),
    gross_amount: Number(d.gross_amount || 0),
    discount_amount: Number(d.discount_amount || 0),
    taxable_amount: Number(d.taxable_amount || 0),
    tax_amount: Number(d.tax_amount || 0),
    expense_total: Number(d.expense_total || 0),
    round_off: Number(d.round_off || 0),
    total_amount: Number(d.total_amount || 0),
    status: d.status || 'CONFIRMED',
    active: row.active === 1,
    created_by: d.created_by || 'Admin',
    updated_by: d.updated_by || d.created_by || 'Admin',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    items,
  };
};

async function listReturns(query = {}) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: RETURNS },
    orderBy: { id: 'desc' },
  });
  let items = rows.map(formatReturn);
  const search = String(query.search || '').trim().toLowerCase();
  const supplierId = Number(query.supplierId) > 0 ? Number(query.supplierId) : null;
  const branchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const startDate = query.startDate || query.fromDate || '';
  const endDate = query.endDate || query.toDate || '';

  if (search) {
    items = items.filter((r) =>
      `${r.debit_note_no} ${r.supplier_name} ${r.supplier_bill_no} ${r.reason}`.toLowerCase().includes(search)
    );
  }
  if (supplierId) items = items.filter((r) => Number(r.supplier_id) === supplierId);
  if (branchId) items = items.filter((r) => !r.branch_id || Number(r.branch_id) === branchId);
  if (startDate) items = items.filter((r) => String(r.return_date) >= startDate);
  if (endDate) items = items.filter((r) => String(r.return_date) <= endDate);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 25));
  const skip = (page - 1) * limit;
  return {
    items: items.slice(skip, skip + limit),
    total: items.length,
    page,
    limit,
    pageSize: limit,
    totalPages: Math.max(1, Math.ceil(items.length / limit)),
  };
}

async function getReturn(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id, collection: RETURNS } });
  if (!row) throw notFound('Purchase Return not found.');
  return { item: formatReturn(row) };
}

/** Calculates eligible returnable items from real CrmPurchase records minus previous active returns. */
async function getEligibleItems({ supplierId, branchId, search, barcode }) {
  const supId = Number(supplierId) > 0 ? Number(supplierId) : null;
  const bId = Number(branchId) > 0 ? Number(branchId) : null;
  const where = {
    ...(supId ? { supplier_id: supId } : {}),
    ...(bId ? { OR: [{ branch_id: bId }, { branch_id: null }] } : {}),
  };
  const [purchases, returns] = await Promise.all([
    crm.crmPurchase.findMany({ where, orderBy: { id: 'desc' }, take: 200 }),
    crm.crmMasterRecord.findMany({ where: { collection: RETURNS } }),
  ]);

  // Tally previously returned qty per (bill_no, variant_id)
  const returnedMap = new Map();
  for (const rRow of returns) {
    const d = dataOf(rRow);
    if (d.status === 'CANCELLED') continue;
    for (const it of Array.isArray(d.items) ? d.items : []) {
      const key = `${it.reference_bill_no || ''}::${it.variant_id}`;
      returnedMap.set(key, (returnedMap.get(key) || 0) + Number(it.qty || 0));
    }
  }

  const eligible = [];
  const q = String(search || barcode || '').trim().toLowerCase();
  for (const p of purchases) {
    const pItems = Array.isArray(p.items) ? p.items : [];
    for (const it of pItems) {
      const vId = Number(it.variant_id);
      if (!vId) continue;
      const key = `${p.bill_no}::${vId}`;
      const origQty = Number(it.qty || 0);
      const alreadyReturned = returnedMap.get(key) || 0;
      const remainingQty = Math.max(0, origQty - alreadyReturned);
      if (remainingQty <= 0) continue;
      const itemCode = String(it.item_code || '');
      const prodName = String(it.product_name || '');
      const bar = String(it.company_barcode || itemCode);
      if (q && !`${prodName} ${itemCode} ${bar} ${p.bill_no}`.toLowerCase().includes(q)) continue;
      eligible.push({
        variant_id: vId,
        barcode: bar,
        item_code: itemCode,
        product_name: prodName,
        supplier_bill_no: p.bill_no,
        reference_bill_no: p.bill_no,
        purchase_date: p.purchase_date,
        original_qty: origQty,
        returned_qty: alreadyReturned,
        remaining_qty: remainingQty,
        unit_cost: Number(it.unit_cost || 0),
        mrp: Number(it.mrp || 0),
        discount_percent: Number(it.discount_percent || 0),
        tax_percent: Number(it.tax_percent || 0),
      });
    }
  }
  return eligible;
}

const createReturn = (body, user) =>
  crmTransaction(async (tx) => {
    const supId = Number(body.supplier_id);
    if (!Number.isInteger(supId) || supId <= 0) throw badRequest('Choose a supplier.');
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) throw badRequest('Add at least one product to return.');

    await tx.$queryRaw`SELECT id FROM "CrmSupplier" WHERE id = ${supId} FOR UPDATE`;
    const supplier = await tx.crmSupplier.findUnique({ where: { id: supId } });
    if (!supplier) throw badRequest('Supplier not found.');

    const branch = await stock.resolveBranch(tx, Number(body.branch_id) || user.branchId);
    const variantIds = rawItems.map((i) => Number(i.variant_id)).filter((n) => n > 0);
    const variants = await stock.lockVariants(tx, variantIds);

    const flatDiscPct = Math.min(100, Math.max(0, Number(body.flat_discount_percent || 0)));
    let grossTotal = 0;
    let discountTotal = 0;
    let taxableTotal = 0;
    let taxTotal = 0;
    let totalQty = 0;

    const items = rawItems.map((line) => {
      const vId = Number(line.variant_id);
      const v = variants.get(vId);
      const qty = Math.floor(Number(line.qty || 0));
      if (qty <= 0) throw badRequest('Return quantity must be greater than 0.');
      const unitCost = Math.max(0, Number(line.unit_cost ?? v.purchase_price ?? 0));
      const discPct = Math.min(100, Math.max(0, Number(line.discount_percent || 0)));
      const taxPct = Math.min(100, Math.max(0, Number(line.tax_percent ?? v.tax_rate ?? 0)));
      const lineGross = qty * unitCost;
      const lineDisc = money(lineGross * (discPct / 100));
      const taxable = money(Math.max(0, lineGross - lineDisc));
      const taxAmt = money(taxable * (taxPct / 100));
      const total = money(taxable + taxAmt);
      const landingCost = qty > 0 ? money(total / qty) : 0;

      grossTotal += lineGross;
      discountTotal += lineDisc;
      taxableTotal += taxable;
      taxTotal += taxAmt;
      totalQty += qty;

      return {
        variant_id: vId,
        barcode: line.barcode || v.barcode || v.item_code,
        item_code: v.item_code,
        product_name: v.product_name,
        supplier_bill_no: line.supplier_bill_no || body.supplier_bill_no || '',
        reference_bill_no: line.reference_bill_no || line.supplier_bill_no || '',
        qty,
        unit_cost: unitCost,
        mrp: Number(line.mrp ?? v.mrp ?? 0),
        discount_percent: discPct,
        tax_percent: taxPct,
        taxable_amount: taxable,
        tax_amount: taxAmt,
        landing_cost: landingCost,
        net_amount: total,
      };
    });

    const expenses = Array.isArray(body.additional_expenses)
      ? body.additional_expenses.map((e) => {
          const cost = Math.max(0, Number(e.amount ?? e.cost ?? 0));
          const taxPct = Math.min(100, Math.max(0, Number(e.tax_percent ?? e.tax ?? 0)));
          const taxAmt = money(cost * (taxPct / 100));
          const totalInc = money(cost + taxAmt);
          return {
            type: String(e.type || '').trim(),
            description: String(e.description || '').trim(),
            cost,
            tax_percent: taxPct,
            tax_amount: taxAmt,
            total_inclusive_tax: totalInc,
            amount: totalInc,
          };
        })
      : [];
    const expenseTotal = money(expenses.reduce((s, e) => s + e.total_inclusive_tax, 0));
    const flatDiscAmt = money((taxableTotal + taxTotal) * (flatDiscPct / 100));
    const exactNet = Math.max(0, taxableTotal + taxTotal - flatDiscAmt + expenseTotal);
    const roundedNet = Math.round(exactNet);
    const roundOff = money(roundedNet - exactNet);

    const code = body.debit_note_no || documentNumber('DN');
    const row = await tx.crmMasterRecord.create({
      data: {
        collection: RETURNS,
        code,
        name: code,
        active: body.active === false ? 0 : 1,
        data: {
          debit_note_no: code,
          return_no: code,
          return_date: body.return_date || todayIso(),
          supplier_id: supplier.id,
          supplier_name: supplier.name,
          supplier_bill_no: String(body.supplier_bill_no || '').trim(),
          branch_id: branch.id,
          branch_name: branch.name,
          pay_term: String(body.pay_term || '').trim(),
          due_date: String(body.due_date || '').trim(),
          reverse_charge: Boolean(body.reverse_charge),
          account_ledger: String(body.account_ledger || '').trim(),
          reason: String(body.reason || '').trim(),
          note: String(body.note || '').slice(0, 200),
          flat_discount_percent: flatDiscPct,
          shipping_details: body.shipping_details || {},
          additional_expenses: expenses,
          lr_documents: Array.isArray(body.lr_documents) ? body.lr_documents : [],
          cn_documents: Array.isArray(body.cn_documents) ? body.cn_documents : [],
          total_qty: totalQty,
          gross_amount: money(grossTotal),
          discount_amount: money(discountTotal + flatDiscAmt),
          taxable_amount: money(taxableTotal),
          tax_amount: money(taxTotal),
          expense_total: expenseTotal,
          round_off: roundOff,
          total_amount: money(exactNet),
          status: 'CONFIRMED',
          created_by: user.name,
          updated_by: user.name,
          items,
        },
      },
    });

    await stock.removeStock(tx, {
      lines: items.map((i) => ({ variantId: i.variant_id, qty: i.qty })),
      branch,
      info: {
        type: stock.MOVEMENT.STOCK_OUT,
        reference: code,
        referenceType: 'PURCHASE_RETURN',
        reason: String(body.reason || 'Purchase return'),
        actor: user.name,
      },
    });
    await tx.crmSupplier.update({
      where: { id: supplier.id },
      data: { payable_balance: { decrement: money(exactNet) } },
    });

    return formatReturn(row);
  });

const updateReturn = (id, body, user) =>
  crmTransaction(async (tx) => {
    const existing = await tx.crmMasterRecord.findFirst({ where: { id, collection: RETURNS } });
    if (!existing) throw notFound('Purchase Return not found.');
    const prev = dataOf(existing);
    const updated = await tx.crmMasterRecord.update({
      where: { id },
      data: {
        active: body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
        data: {
          ...prev,
          supplier_bill_no: body.supplier_bill_no !== undefined ? String(body.supplier_bill_no).trim() : prev.supplier_bill_no,
          pay_term: body.pay_term !== undefined ? String(body.pay_term).trim() : prev.pay_term,
          due_date: body.due_date !== undefined ? String(body.due_date).trim() : prev.due_date,
          reverse_charge: body.reverse_charge !== undefined ? Boolean(body.reverse_charge) : prev.reverse_charge,
          account_ledger: body.account_ledger !== undefined ? String(body.account_ledger).trim() : prev.account_ledger,
          reason: body.reason !== undefined ? String(body.reason).trim() : prev.reason,
          note: body.note !== undefined ? String(body.note).slice(0, 200) : prev.note,
          shipping_details: body.shipping_details !== undefined ? body.shipping_details : prev.shipping_details,
          lr_documents: Array.isArray(body.lr_documents) ? body.lr_documents : prev.lr_documents,
          cn_documents: Array.isArray(body.cn_documents) ? body.cn_documents : prev.cn_documents,
          updated_by: user.name,
        },
      },
    });
    return formatReturn(updated);
  });

const cancelReturn = (id, user) =>
  crmTransaction(async (tx) => {
    const existing = await tx.crmMasterRecord.findFirst({ where: { id, collection: RETURNS } });
    if (!existing) throw notFound('Purchase Return not found.');
    const prev = dataOf(existing);
    if (prev.status === 'CANCELLED') throw badRequest('Purchase Return is already cancelled.');

    const branch = await stock.resolveBranch(tx, prev.branch_id || user.branchId);
    const items = Array.isArray(prev.items) ? prev.items : [];
    if (items.length > 0) {
      await stock.addStock(tx, {
        lines: items.map((i) => ({ variantId: Number(i.variant_id), qty: Number(i.qty) })),
        branch,
        info: {
          type: stock.MOVEMENT.STOCK_IN,
          reference: existing.code,
          referenceType: 'PURCHASE_RETURN_CANCEL',
          reason: 'Purchase return cancelled',
          actor: user.name,
        },
      });
    }
    if (prev.supplier_id && Number(prev.total_amount) > 0) {
      await tx.crmSupplier.update({
        where: { id: Number(prev.supplier_id) },
        data: { payable_balance: { increment: Number(prev.total_amount) } },
      }).catch(() => {});
    }
    const updated = await tx.crmMasterRecord.update({
      where: { id },
      data: {
        active: 0,
        data: { ...prev, status: 'CANCELLED', updated_by: user.name },
      },
    });
    return formatReturn(updated);
  });

module.exports = {
  listReturns,
  getReturn,
  getEligibleItems,
  createReturn,
  updateReturn,
  cancelReturn,
  flatten,
};
