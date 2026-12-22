/** Customers and suppliers. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { mobileOf } = require('../../auth/customerAuth.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findOr404 } = require('../shared/records');

const router = express.Router();
const can = (action) => requireCrmPermission('contacts', action);
const text = (max) => f.string({ max, nullable: true });

/** Online customers have login data that staff must never receive. */
const toCustomer = ({ password_hash, is_active, last_login_at, ...customer }) => ({ ...customer, mobile: mobileOf(customer) || '' });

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

  router.get(`/${path}`, authenticateCrm, can('canView'), handle(async (req, res) =>
    res.json(await listItems(type.model, req.query, { where: searchIn(req.query.search, ...type.search), map: type.present }))));

  router.post(`/${path}`, authenticateCrm, can('canCreate'), handle(async (req, res) => {
    const data = parseFields({ ...req.body, mobile: req.body?.mobile ?? req.body?.phone }, type.fields);
    await assertFree(data[type.unique]);
    // The opening balance is what is owed to a new supplier.
    if (data.opening_balance && !data.payable_balance) data.payable_balance = data.opening_balance;
    const row = await type.model.create({ data });
    await audit(req, 'CREATE', row, `Created ${type.name.toLowerCase()} ${row.name}`);
    return res.status(201).json({ item: type.present(row) });
  }));

  router.put(`/${path}/:id`, authenticateCrm, can('canEdit'), handle(async (req, res) => {
    const current = await find(req);
    const data = parseFields(req.body, type.fields, { partial: true });
    await assertFree(data[type.unique], current.id);
    const row = await type.model.update({ where: { id: current.id }, data });
    await audit(req, 'UPDATE', row, `Updated ${type.name.toLowerCase()} ${row.name}`);
    return res.json({ item: type.present(row) });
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
  return res.json({ item: toCustomer(await findOr404(crm.crmCustomer, { mobile: { endsWith: digits } }, 'Customer')) });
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
