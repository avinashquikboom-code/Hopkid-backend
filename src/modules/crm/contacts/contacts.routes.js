/** Customers and suppliers. */
const express = require('express');
const { crm, crmPool } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { mobileOf } = require('../../auth/customerAuth.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findOr404 } = require('../shared/records');

const router = express.Router();
const can = (action) => requireCrmPermission('contacts', action);
const text = (max) => f.string({ max, nullable: true });

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
let extraColsReady = false;
async function ensureCustomerExtraColumns() {
  if (extraColsReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmCustomer"
      ADD COLUMN IF NOT EXISTS gstin text,
      ADD COLUMN IF NOT EXISTS dob text;
  `);
  extraColsReady = true;
}

function normalizeOptionalGstin(raw) {
  if (raw === undefined) return undefined;
  const cleaned = String(raw ?? '').trim().toUpperCase();
  if (!cleaned) return null;
  if (!GSTIN_RE.test(cleaned)) {
    throw badRequest('Invalid GSTIN format. Expected 15-character GSTIN (e.g. 27ABCDE1234F1Z5).');
  }
  return cleaned;
}

function normalizeOptionalDob(raw) {
  if (raw === undefined) return undefined;
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 20);
}

async function fetchExtrasMap(ids) {
  if (!ids.length) return new Map();
  await ensureCustomerExtraColumns();
  const r = await crmPool.query(`SELECT id, gstin, dob FROM "CrmCustomer" WHERE id = ANY($1::int[])`, [ids]);
  return new Map(r.rows.map((row) => [row.id, { gstin: row.gstin || null, dob: row.dob || null }]));
}

async function saveCustomerExtras(id, { gstin, dob }) {
  if (gstin === undefined && dob === undefined) return;
  await ensureCustomerExtraColumns();
  const sets = [];
  const params = [];
  if (gstin !== undefined) {
    params.push(gstin);
    sets.push(`gstin = $${params.length}`);
  }
  if (dob !== undefined) {
    params.push(dob);
    sets.push(`dob = $${params.length}`);
  }
  params.push(id);
  await crmPool.query(`UPDATE "CrmCustomer" SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

/** Online customers have login data that staff must never receive. */
const toCustomer = ({ password_hash, is_active, last_login_at, ...customer }, extras = null) => ({
  ...customer,
  mobile: mobileOf(customer) || '',
  gstin: extras?.gstin ?? customer.gstin ?? null,
  dob: extras?.dob ?? customer.dob ?? null,
});

/** What differs between the two lists. `linked` counts the records that forbid deleting a contact. */
const CONTACTS = {
  customers: {
    name: 'Customer',
    model: crm.crmCustomer,
    search: ['name', 'mobile', 'email'],
    unique: 'mobile',
    present: toCustomer,
    fields: {
      name: f.string({ required: true, max: 150 }),
      mobile: f.string({ required: true, max: 20, pattern: /(\d\D*){10}/, message: 'Enter a 10-digit mobile number.' }),
      email: f.email({ nullable: true }),
      city: text(100),
      membership_tier: f.string({ max: 60 }),
      loyalty_points: f.int({ min: 0 }),
      credit_balance: f.number({ min: 0 }),
      address: text(1000),
      notes: text(2000),
    },
    linked: async (id) =>
      (await crm.crmInvoice.count({ where: { customer_id: id } })) + (await crm.onlineOrder.count({ where: { customer_id: id } })),
    toggle: (active) => ({ active, is_active: active === 1 }),
  },
  suppliers: {
    name: 'Supplier',
    model: crm.crmSupplier,
    search: ['name', 'phone', 'company_name'],
    unique: 'phone',
    present: (supplier) => supplier,
    fields: {
      name: f.string({ required: true, max: 150 }),
      company_name: text(150),
      phone: f.string({ required: true, max: 20, pattern: /^[0-9+\-\s()]{7,20}$/, message: 'Enter a valid phone number.' }),
      email: f.email({ nullable: true }),
      gstin: text(20),
      city: text(100),
      opening_balance: f.number(),
      payable_balance: f.number(),
      address: text(1000),
    },
    linked: (id) => crm.crmPurchase.count({ where: { supplier_id: id } }),
    toggle: (active) => ({ active }),
  },
};

const id = (req) => idOf(req.params.id);

for (const [path, type] of Object.entries(CONTACTS)) {
  const audit = (req, action, row, description) =>
    recordCrmAudit({ req, action, module: `${type.name}s`, entityType: `Crm${type.name}`, entityId: row.id, description });
  const find = (req) => findOr404(type.model, { id: id(req) }, type.name);
  const assertFree = async (value, exceptId = 0) => {
    if (value && (await type.model.findFirst({ where: { [type.unique]: value, id: { not: exceptId } } }))) {
      throw conflict(`Another ${type.name.toLowerCase()} already has this ${type.unique} number.`, { code: 'DUPLICATE' });
    }
  };

  router.get(`/${path}`, authenticateCrm, can('canView'), handle(async (req, res) => {
    const data = await listItems(type.model, req.query, { where: searchIn(req.query.search, ...type.search), map: type.present });
    if (path === 'customers' && data.items.length) {
      const extras = await fetchExtrasMap(data.items.map((c) => c.id));
      data.items = data.items.map((c) => ({ ...c, ...(extras.get(c.id) || { gstin: null, dob: null }) }));
    }
    return res.json(data);
  }));

  router.post(`/${path}`, authenticateCrm, can('canCreate'), handle(async (req, res) => {
    const data = parseFields({ ...req.body, mobile: req.body?.mobile ?? req.body?.phone }, type.fields);
    const gstin = path === 'customers' ? normalizeOptionalGstin(req.body?.gstin ?? req.body?.gst_number) : undefined;
    const dob = path === 'customers' ? normalizeOptionalDob(req.body?.dob ?? req.body?.date_of_birth) : undefined;
    await assertFree(data[type.unique]);
    // The opening balance is what is owed to a new supplier.
    if (data.opening_balance && !data.payable_balance) data.payable_balance = data.opening_balance;
    const row = await type.model.create({ data });
    if (path === 'customers') await saveCustomerExtras(row.id, { gstin, dob });
    await audit(req, 'CREATE', row, `Created ${type.name.toLowerCase()} ${row.name}`);
    return res.status(201).json({ item: path === 'customers' ? toCustomer(row, { gstin: gstin ?? null, dob: dob ?? null }) : type.present(row) });
  }));

  router.put(`/${path}/:id`, authenticateCrm, can('canEdit'), handle(async (req, res) => {
    const current = await find(req);
    const data = parseFields(req.body, type.fields, { partial: true });
    const gstin = path === 'customers' ? normalizeOptionalGstin(req.body?.gstin ?? req.body?.gst_number) : undefined;
    const dob = path === 'customers' ? normalizeOptionalDob(req.body?.dob ?? req.body?.date_of_birth) : undefined;
    await assertFree(data[type.unique], current.id);
    const row = await type.model.update({ where: { id: current.id }, data });
    if (path === 'customers') await saveCustomerExtras(row.id, { gstin, dob });
    const extras = path === 'customers' ? (await fetchExtrasMap([row.id])).get(row.id) : null;
    await audit(req, 'UPDATE', row, `Updated ${type.name.toLowerCase()} ${row.name}`);
    return res.json({ item: path === 'customers' ? toCustomer(row, extras) : type.present(row) });
  }));

  router.patch(`/${path}/:id/status`, authenticateCrm, can('canEdit'), handle(async (req, res) => {
    const current = await find(req);
    const active = req.body?.active === undefined ? 1 - current.active : Number(f.bool().convert(req.body.active));
    const row = await type.model.update({ where: { id: current.id }, data: type.toggle(active) });
    await audit(req, 'UPDATE', row, `${active ? 'Activated' : 'Deactivated'} ${type.name.toLowerCase()} ${row.name}`);
    return res.json({ item: type.present(row) });
  }));

  router.delete(`/${path}/:id`, authenticateCrm, can('canDelete'), handle(async (req, res) => {
    const row = await find(req);
    if (await type.linked(row.id)) throw conflict(`${row.name} has bills or orders and cannot be deleted. Deactivate the ${type.name.toLowerCase()} instead.`);
    await type.model.delete({ where: { id: row.id } });
    await audit(req, 'DELETE', row, `Deleted ${type.name.toLowerCase()} ${row.name}`);
    return res.json({ ok: true });
  }));
}

router.get('/customers/by-mobile/:mobile', authenticateCrm, can('canView'), handle(async (req, res) => {
  const digits = req.params.mobile.replace(/\D/g, '').slice(-10);
  if (digits.length < 10) throw badRequest('Enter a 10-digit mobile number.');
  const row = await findOr404(crm.crmCustomer, { mobile: { endsWith: digits } }, 'Customer');
  const extras = (await fetchExtrasMap([row.id])).get(row.id);
  return res.json({ item: toCustomer(row, extras) });
}));

router.get('/customers/:id/history', authenticateCrm, can('canView'), handle(async (req, res) => {
  const customer = await findOr404(crm.crmCustomer, { id: id(req) }, 'Customer');
  const invoices = await crm.crmInvoice.findMany({ where: { customer_id: customer.id, status: { not: 'HOLD' } }, orderBy: { id: 'desc' }, take: 200 });
  return res.json({ item: toCustomer(customer), invoices });
}));

router.get('/suppliers/:id/ledger', authenticateCrm, can('canView'), handle(async (req, res) => {
  const supplier = await findOr404(crm.crmSupplier, { id: id(req) }, 'Supplier');
  const purchases = await crm.crmPurchase.findMany({ where: { supplier_id: supplier.id }, orderBy: { id: 'desc' }, take: 200 });
  return res.json({ item: supplier, purchases });
}));

module.exports = router;
