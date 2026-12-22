/** Buying from suppliers: purchase bills add stock, purchase returns take it out again. */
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
  unit_cost: f.number({ min: 0, default: 0 }),
  tax_percent: f.number({ min: 0, max: 100, default: 0 }),
};
const lines = f.list({ required: true, max: 500, of: { convert: (line) => parseFields(line, LINE_FIELDS) } });
const FIELDS = {
  supplier_id: f.int({ required: true, min: 1, message: 'Choose a supplier.' }),
  branch_id: f.int({ min: 1 }),
  bill_no: f.string({ max: 60 }),
  purchase_date: f.string({ pattern: /^\d{4}-\d{2}-\d{2}$/, message: 'The purchase date is not valid.' }),
  financial_year: f.string({ max: 9 }),
  paid_amount: f.number({ min: 0, default: 0 }),
  reason: f.string({ max: 1000 }),
  items: lines,
};

/** What both documents need: the locked supplier, the branch, the items and their total. */
async function open(tx, body, user) {
  const input = parseFields(body, FIELDS);
  if (!input.items.length) throw badRequest('Add at least one item.');
  await tx.$queryRaw`SELECT id FROM "CrmSupplier" WHERE id = ${input.supplier_id} FOR UPDATE`;
  const supplier = await tx.crmSupplier.findUnique({ where: { id: input.supplier_id } });
  if (!supplier) throw badRequest('Supplier not found.');
  const branch = await stock.resolveBranch(tx, input.branch_id || user.branchId);
  const variants = await stock.lockVariants(tx, input.items.map((i) => i.variant_id));
  const items = input.items.map((line) => {
    const { product_name, item_code } = variants.get(line.variant_id);
    return { ...line, product_name, item_code, net_amount: money(line.qty * line.unit_cost * (1 + line.tax_percent / 100)) };
  });
  return {
    input, supplier, branch, items, total: money(items.reduce((sum, i) => sum + i.net_amount, 0)), stockLines: items.map((i) => ({ variantId: i.variant_id, qty: i.qty })),
  };
}

const createPurchase = (body, user) =>
  crmTransaction(async (tx) => {
    const { input, supplier, branch, items, total, stockLines } = await open(tx, body, user);
    if (input.paid_amount > total) throw badRequest(`The paid amount is more than the bill of ₹${total}.`);
    const due = money(total - input.paid_amount);
    const purchase = await tx.crmPurchase.create({
      data: {
        bill_no: input.bill_no || documentNumber('PUR'),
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
      lines: stockLines, branch, info: { type: stock.MOVEMENT.STOCK_IN, reference: purchase.bill_no, referenceType: 'PURCHASE', actor: user.name },
    });
    await tx.crmSupplier.update({ where: { id: supplier.id }, data: { total_purchased: { increment: total }, payable_balance: { increment: due } } });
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
          return_no: code, return_date: todayIso(), supplier_id: supplier.id, supplier_name: supplier.name, branch_id: branch.id, branch_name: branch.name, reason: input.reason || '', total_amount: total, items,
        },
      },
    });
    await stock.removeStock(tx, {
      lines: stockLines, branch, info: { type: stock.MOVEMENT.STOCK_OUT, reference: code, referenceType: 'PURCHASE_RETURN', reason: input.reason, actor: user.name },
    });
    await tx.crmSupplier.update({ where: { id: supplier.id }, data: { payable_balance: { decrement: total } } });
    return flatten(row);
  });

/** Purchases from before branches were recorded are shown for every branch. */
const listPurchases = (query) => {
  const branchId = Number(query.branchId);
  const inBranch = branchId > 0 ? { OR: [{ branch_id: branchId }, { branch_id: null }] } : {};
  return listItems(crm.crmPurchase, query, { where: { AND: [searchIn(query.search, 'bill_no', 'supplier_name'), inBranch] } });
};

async function getPurchase(id) {
  const purchase = await crm.crmPurchase.findUnique({ where: { id } });
  if (!purchase) throw notFound('Purchase not found');
  return { item: purchase, items: Array.isArray(purchase.items) ? purchase.items : [] };
}

const listReturns = (query) => listItems(crm.crmMasterRecord, query, { where: { collection: RETURNS }, map: flatten });

module.exports = { createPurchase, createReturn, listPurchases, getPurchase, listReturns };
