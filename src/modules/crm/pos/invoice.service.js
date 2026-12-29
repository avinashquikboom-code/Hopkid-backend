/** Finding, showing and correcting till bills. */
const { crm, crmPool } = require('../../../database');
const { badRequest, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields } = require('../../../common/validators/fields');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');
const { validateEligibleSalesman } = require('../employees/employees.service');
const { searchIn } = require('../shared/records');

const same = (value) => ({ equals: String(value).trim(), mode: 'insensitive' });
const wanted = (value) => {
  const text = String(value ?? '').trim();
  return text && text.toUpperCase() !== 'ALL' ? text : null;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAY_LATER = ['CREDIT', 'PAY_LATER', 'PAY LATER'];

/** Older bills have no branch id or no mobile number, so both are looked up by name and customer. */
async function attach(invoices) {
  const customerIds = [...new Set(invoices.map((i) => i.customer_id).filter(Boolean))];
  const [branches, customers, gstinMap] = await Promise.all([
    crm.crmBranch.findMany(),
    crm.crmCustomer.findMany({ where: { id: { in: customerIds } }, select: { id: true, mobile: true, email: true, city: true } }),
    customerIds.length
      ? crmPool
          .query(`SELECT id, gstin FROM "CrmCustomer" WHERE id = ANY($1::int[])`, [customerIds])
          .then((r) => new Map(r.rows.map((row) => [row.id, row.gstin || null])))
          .catch(() => new Map())
      : Promise.resolve(new Map()),
  ]);
  const customerOf = new Map(customers.map((c) => [c.id, c]));
  return invoices.map((invoice) => {
    const branch = branches.find((b) => (invoice.branch_id ? b.id === invoice.branch_id : b.name.toLowerCase() === (invoice.branch_name || '').toLowerCase()));
    const customer = customerOf.get(invoice.customer_id);
    const adjGstin = invoice.adjustments && typeof invoice.adjustments === 'object' ? invoice.adjustments.customerGstin : null;
    const customerGstin = adjGstin || gstinMap.get(invoice.customer_id) || null;
    return {
      ...invoice,
      customer_mobile: invoice.customer_mobile || customer?.mobile || null,
      customer_email: customer?.email ?? null,
      customer_city: customer?.city ?? null,
      customer_gstin: customerGstin || null,
      branch_address: branch?.address ?? null,
      branch_city: branch?.city ?? null,
      branch_state: branch?.state ?? null,
      branch_phone: branch?.phone ?? null,
      branch_email: branch?.email ?? null,
      branch_gstin: branch?.gstin ?? null,
    };
  });
}

async function buildWhere(query, user) {
  const and = [];
  const status = wanted(query.status);
  if (status) and.push({ status: same(status) });
  else if (String(query.includeHolds).toLowerCase() !== 'true') and.push({ status: { not: 'HOLD' } });

  // Staff of one branch only see the bills of that branch.
  const branchId = Number(query.branchId);
  if (!isUnrestrictedAdmin(user) && user.branchId) and.push({ OR: [{ branch_id: user.branchId }, { branch_id: null }] });
  else if (branchId > 0) {
    const branch = await crm.crmBranch.findUnique({ where: { id: branchId } });
    and.push({ OR: [{ branch_id: branchId }, ...(branch ? [{ branch_id: null, branch_name: same(branch.name) }] : [])] });
  }
  if (wanted(query.branchName)) and.push({ branch_name: same(query.branchName) });
  if (DAY.test(query.startDate)) and.push({ invoice_date: { gte: query.startDate } });
  if (DAY.test(query.endDate)) and.push({ invoice_date: { lte: query.endDate } });
  const mode = wanted(query.paymentMode)?.toUpperCase();
  if (mode) and.push(PAY_LATER.includes(mode) ? { OR: PAY_LATER.map((m) => ({ payment_mode: same(m) })) } : { payment_mode: same(mode) });
  if (Number(query.salesmanId) > 0) and.push({ salesman_id: Number(query.salesmanId) });
  if (wanted(query.createdBy)) and.push({ created_by_name: same(query.createdBy) });

  const search = String(query.search || '').trim();
  if (search) {
    const matching = await crm.crmCustomer.findMany({ where: { mobile: { contains: search } }, select: { id: true }, take: 500 });
    and.push({ OR: [...searchIn(search, 'invoice_no', 'customer_name', 'customer_mobile', 'salesman_name', 'created_by_name').OR, { customer_id: { in: matching.map((c) => c.id) } }] });
  }
  return { AND: and };
}

/** Everybody who ever made a bill. It walks along the index from name to name, because reading every bill for a dozen names is slow. */
const CREATORS = `
  WITH RECURSIVE names AS (
    (SELECT created_by_name AS name FROM "CrmInvoice" WHERE created_by_name IS NOT NULL ORDER BY created_by_name LIMIT 1)
    UNION ALL
    SELECT (SELECT i.created_by_name FROM "CrmInvoice" i WHERE i.created_by_name > names.name ORDER BY i.created_by_name LIMIT 1) FROM names WHERE names.name IS NOT NULL
  ) SELECT name FROM names WHERE name <> '' ORDER BY name`;

async function list(query, user) {
  const [{ rows, meta }, creators] = await Promise.all([
    buildWhere(query, user).then((where) => findPage(crm.crmInvoice, query, { where, orderBy: { id: 'desc' } })),
    crmPool.query(CREATORS),
  ]);
  return { items: await attach(rows), ...meta, filters: { createdByOptions: creators.rows.map((c) => c.name) } };
}

/** By id or bill number. */
async function get(idOrNo, user) {
  const key = String(idOrNo);
  const row = await crm.crmInvoice.findFirst({ where: /^\d{1,9}$/.test(key) ? { id: Number(key) } : { invoice_no: same(key) } });
  if (!row) throw notFound('Invoice not found');
  if (!isUnrestrictedAdmin(user) && user.branchId && row.branch_id && row.branch_id !== user.branchId) throw forbidden('Not authorized to access invoices from this branch');
  const [invoice] = await attach([row]);
  const branch = {
    id: invoice.branch_id, name: invoice.branch_name, address: invoice.branch_address, city: invoice.branch_city, state: invoice.branch_state, phone: invoice.branch_phone, email: invoice.branch_email, gstin: invoice.branch_gstin,
  };
  return { invoice, items: Array.isArray(invoice.items) ? invoice.items : [], branch };
}

const text = (max) => f.string({ max, nullable: true });

/** Only the details of a bill can be corrected. Amounts and items are changed by cancelling it. */
async function update(idOrNo, body, user) {
  const { invoice } = await get(idOrNo, user);
  if (invoice.status === 'CANCELLED') throw badRequest('Cancelled invoices cannot be edited');
  const { salesman_id: salesmanId, ...data } = parseFields(body, {
    customer_name: text(150), customer_mobile: text(20), payment_mode: f.string({ max: 30 }), ref_no: text(100), notes: text(2000), salesman_name: text(150), salesman_id: f.int({ min: 1, nullable: true }),
  });
  if (data.customer_name === null) data.customer_name = 'Walk-in Customer';
  if (data.payment_mode) data.payment_mode = data.payment_mode.toUpperCase();
  if (salesmanId) {
    const { valid, error, salesman } = await validateEligibleSalesman(salesmanId, invoice.branch_id);
    if (!valid) throw badRequest(error);
    Object.assign(data, { salesman_id: salesman.id, salesman_code: salesman.employeeCode, salesman_name: salesman.name });
  }
  const updated = await crm.crmInvoice.update({ where: { id: invoice.id }, data });
  const changed = (row) => Object.fromEntries(Object.keys(data).map((key) => [key, row[key]]));
  return { updated, oldValues: changed(invoice), newValues: changed(updated) };
}

module.exports = { list, get, update };
