/** Buying from suppliers: purchase bills add stock (Tax Inclusive/Exclusive, GST & landing cost), purchase returns take it out again. */
const { crm, crmTransaction } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, financialYearOf, money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const stock = require('../../inventory/stock.service');
const { listItems, searchIn, flatten } = require('../shared/records');

const RETURNS = 'purchase-returns';
const LINE_FIELDS = {
  variant_id: f.int({ required: true, min: 1 }),
  qty: f.int({ required: true, min: 1 }),
  print_qty: f.int({ min: 0 }),
  unit_cost: f.number({ min: 0, default: 0 }),
  mrp: f.number({ min: 0 }),
  selling_price: f.number({ min: 0 }),
  discount_percent: f.number({ min: 0, max: 100, default: 0 }),
  tax_percent: f.number({ min: 0, max: 100, default: 0 }),
  company_barcode: f.string({ max: 80 }),
  note: f.string({ max: 300 }),
};
const lines = f.list({ required: true, max: 500, of: { convert: (line) => parseFields(line, LINE_FIELDS) } });
const FIELDS = {
  supplier_id: f.int({ required: true, min: 1, message: 'Choose a supplier.' }),
  branch_id: f.int({ min: 1 }),
  bill_no: f.string({ max: 60 }),
  supplier_bill_no: f.string({ max: 60 }),
  purchase_date: f.string({ pattern: /^\d{4}-\d{2}-\d{2}$/, message: 'The purchase date is not valid.' }),
  financial_year: f.string({ max: 9 }),
  tax_type: f.string({ max: 20 }),
  other_charges: f.number({ min: 0, default: 0 }),
  season_code: f.string({ max: 40 }),
  document_url: f.string({ max: 500 }),
  paid_amount: f.number({ min: 0, default: 0 }),
  reason: f.string({ max: 1000 }),
  items: lines,
};

function calcLine(line, taxType) {
  const qty = Number(line.qty || 0);
  const unitCost = Number(line.unit_cost || 0);
  const discPct = Number(line.discount_percent || 0);
  const taxPct = Number(line.tax_percent || 0);
  const gross = qty * unitCost;
  const discountAmount = money(gross * (discPct / 100));
  const afterDiscount = Math.max(0, gross - discountAmount);
  const inclusive = String(taxType || 'EXCLUSIVE').toUpperCase().includes('INCL');
  const taxable = inclusive && taxPct > 0 ? money(afterDiscount / (1 + taxPct / 100)) : money(afterDiscount);
  const taxAmount = inclusive && taxPct > 0 ? money(afterDiscount - taxable) : money(taxable * (taxPct / 100));
  const total = inclusive ? money(afterDiscount) : money(taxable + taxAmount);
  const landingCost = qty > 0 ? money(total / qty) : 0;
  const sellingPrice = Number(line.selling_price ?? 0);
  const marginPct = landingCost > 0 && sellingPrice > 0 ? money(((sellingPrice - landingCost) / landingCost) * 100) : 0;
  return {
    discount_amount: discountAmount,
    taxable_amount: taxable,
    tax_amount: taxAmount,
    cgst: money(taxAmount / 2),
    sgst: money(taxAmount / 2),
    igst: 0,
    landing_cost: landingCost,
    margin_percent: marginPct,
    net_amount: total,
  };
}

/** What both documents need: the locked supplier, the branch, the items and their total. */
async function open(tx, body, user) {
  const input = parseFields(body, FIELDS);
  if (!input.items.length) throw badRequest('Add at least one item.');
  await tx.$queryRaw`SELECT id FROM "CrmSupplier" WHERE id = ${input.supplier_id} FOR UPDATE`;
  const supplier = await tx.crmSupplier.findUnique({ where: { id: input.supplier_id } });
  if (!supplier) throw badRequest('Supplier not found.');
  const branch = await stock.resolveBranch(tx, input.branch_id || user.branchId);
  const variants = await stock.lockVariants(tx, input.items.map((i) => i.variant_id));
  const taxType = String(input.tax_type || 'EXCLUSIVE').toUpperCase();
  const items = input.items.map((line) => {
    const v = variants.get(line.variant_id);
    const calc = calcLine(
      { ...line, selling_price: line.selling_price ?? v.selling_price },
      taxType
    );
    return {
      ...line,
      print_qty: line.print_qty ?? line.qty,
      mrp: line.mrp ?? v.mrp,
      selling_price: line.selling_price ?? v.selling_price,
      product_name: v.product_name,
      item_code: v.item_code,
      company_barcode: line.company_barcode || v.barcode || v.item_code,
      ...calc,
    };
  });
  const subtotal = money(items.reduce((sum, i) => sum + i.net_amount, 0));
  const total = money(subtotal + Number(input.other_charges || 0));
  return {
    input,
    supplier,
    branch,
    items,
    total,
    stockLines: items.map((i) => ({ variantId: i.variant_id, qty: i.qty })),
  };
}

const createPurchase = (body, user) =>
  crmTransaction(async (tx) => {
    const { input, supplier, branch, items, total, stockLines } = await open(tx, body, user);
    if (input.paid_amount > total) throw badRequest(`The paid amount is more than the bill of ₹${total}.`);
    const due = money(total - input.paid_amount);
    const purchase = await tx.crmPurchase.create({
      data: {
        bill_no: input.bill_no || input.supplier_bill_no || documentNumber('PUR'),
        purchase_date: input.purchase_date || todayIso(),
        financial_year: input.financial_year || financialYearOf(),
        supplier_id: supplier.id,
        supplier_name: supplier.name,
        branch_id: branch.id,
        total_amount: total,
        paid_amount: input.paid_amount,
        due_amount: due,
        payment_status: due <= 0 ? 'PAID' : input.paid_amount > 0 ? 'PARTIAL' : 'DUE',
        items,
      },
    });
    await stock.addStock(tx, {
      lines: stockLines,
      branch,
      info: { type: stock.MOVEMENT.STOCK_IN, reference: purchase.bill_no, referenceType: 'PURCHASE', actor: user.name },
    });
    // Update variant purchase cost from latest landing cost
    for (const line of items) {
      if (line.landing_cost > 0) {
        await tx.crmVariant.update({
          where: { id: line.variant_id },
          data: { purchase_price: line.landing_cost },
        });
      }
    }
    await tx.crmSupplier.update({
      where: { id: supplier.id },
      data: { total_purchased: { increment: total }, payable_balance: { increment: due } },
    });
    return purchase;
  });

const deletePurchase = (id, user) =>
  crmTransaction(async (tx) => {
    const purchase = await tx.crmPurchase.findUnique({ where: { id } });
    if (!purchase) throw notFound('Purchase not found.');
    const purchaseItems = Array.isArray(purchase.items) ? purchase.items : [];
    const branch = await stock.resolveBranch(tx, purchase.branch_id || user.branchId);
    const stockLines = purchaseItems
      .filter((i) => Number(i.variant_id) > 0 && Number(i.qty) > 0)
      .map((i) => ({ variantId: Number(i.variant_id), qty: Number(i.qty) }));
    if (stockLines.length > 0) {
      await stock.removeStock(tx, {
        lines: stockLines,
        branch,
        info: {
          type: stock.MOVEMENT.STOCK_OUT,
          reference: purchase.bill_no,
          referenceType: 'PURCHASE_CANCEL',
          reason: 'Purchase cancelled',
          actor: user.name,
        },
      });
    }
    if (purchase.supplier_id) {
      await tx.crmSupplier.update({
        where: { id: purchase.supplier_id },
        data: {
          total_purchased: { decrement: Number(purchase.total_amount || 0) },
          payable_balance: { decrement: Number(purchase.due_amount || 0) },
        },
      }).catch(() => {});
    }
    await tx.crmPurchase.delete({ where: { id } });
    return purchase;
  });

const createReturn = (body, user) =>
  crmTransaction(async (tx) => {
    const { input, supplier, branch, items, total, stockLines } = await open(tx, body, user);
    const code = documentNumber('PR');
    const row = await tx.crmMasterRecord.create({
      data: {
        collection: RETURNS,
        code,
        name: code,
        data: {
          return_no: code,
          return_date: todayIso(),
          supplier_id: supplier.id,
          supplier_name: supplier.name,
          branch_id: branch.id,
          branch_name: branch.name,
          reason: input.reason || '',
          total_amount: total,
          items,
        },
      },
    });
    await stock.removeStock(tx, {
      lines: stockLines,
      branch,
      info: { type: stock.MOVEMENT.STOCK_OUT, reference: code, referenceType: 'PURCHASE_RETURN', reason: input.reason, actor: user.name },
    });
    await tx.crmSupplier.update({ where: { id: supplier.id }, data: { payable_balance: { decrement: total } } });
    return flatten(row);
  });

/** Purchases from before branches were recorded are shown for every branch. */
const listPurchases = async (query = {}) => {
  const branchId = Number(query.branchId);
  const supplierId = Number(query.supplierId);
  const date = String(query.date || '').trim();
  const supplierBillNo = String(query.supplierBillNo || '').trim();
  const purchaseBillNo = String(query.purchaseBillNo || '').trim();
  const inBranch = branchId > 0 ? { OR: [{ branch_id: branchId }, { branch_id: null }] } : {};
  const bySupplier = supplierId > 0 ? { supplier_id: supplierId } : {};
  const byDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? { purchase_date: date } : {};
  const byBill = purchaseBillNo ? { bill_no: { contains: purchaseBillNo, mode: 'insensitive' } } : {};
  const bySupplierBill = supplierBillNo ? { bill_no: { contains: supplierBillNo, mode: 'insensitive' } } : {};

  const result = await listItems(crm.crmPurchase, query, {
    where: { AND: [searchIn(query.search, 'bill_no', 'supplier_name'), inBranch, bySupplier, byDate, byBill, bySupplierBill] },
  });

  const branchIds = [...new Set((result.items || []).map((p) => Number(p.branch_id)).filter((id) => id > 0))];
  const branches = branchIds.length
    ? await crm.crmBranch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } })
    : [];
  const branchMap = new Map(branches.map((b) => [b.id, b.name]));

  const items = (result.items || []).map((p) => {
    const lines = Array.isArray(p.items) ? p.items : [];
    const totalQty = lines.reduce((sum, l) => sum + (Number(l?.qty) || 0), 0);
    const printQty = lines.reduce((sum, l) => sum + (Number(l?.print_qty ?? l?.qty) || 0), 0);
    return {
      ...p,
      total_qty: totalQty,
      print_qty: printQty,
      branch_name: p.branch_id ? branchMap.get(Number(p.branch_id)) || null : null,
    };
  });

  return { ...result, items };
};

async function getPurchase(id) {
  const purchase = await crm.crmPurchase.findUnique({ where: { id } });
  if (!purchase) throw notFound('Purchase not found');
  return { item: purchase, items: Array.isArray(purchase.items) ? purchase.items : [] };
}

const listReturns = (query) => listItems(crm.crmMasterRecord, query, { where: { collection: RETURNS }, map: flatten });

module.exports = { createPurchase, deletePurchase, createReturn, listPurchases, getPurchase, listReturns };
