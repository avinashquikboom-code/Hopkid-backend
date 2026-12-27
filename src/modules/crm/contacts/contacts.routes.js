/** Customers and suppliers. */
const express = require('express');
const { crm, crmPool } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { mobileOf } = require('../../auth/customerAuth.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findOr404 } = require('../shared/records');
const { lookupGstin } = require('./gstin.service');

const router = express.Router();
const can = (action) => requireCrmPermission('contacts', action);
const text = (max) => f.string({ max, nullable: true });

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const CUSTOMER_EXTRA_KEYS = [
  'gstin',
  'dob',
  'company_name',
  'branch_id',
  'branch_name',
  'country',
  'state',
  'pincode',
  'branch_access',
  'created_by_id',
  'created_by_name',
];

let extraColsReady = false;
async function ensureCustomerExtraColumns() {
  if (extraColsReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmCustomer"
      ADD COLUMN IF NOT EXISTS gstin text,
      ADD COLUMN IF NOT EXISTS dob text,
      ADD COLUMN IF NOT EXISTS company_name text,
      ADD COLUMN IF NOT EXISTS branch_id integer,
      ADD COLUMN IF NOT EXISTS branch_name text,
      ADD COLUMN IF NOT EXISTS country text,
      ADD COLUMN IF NOT EXISTS state text,
      ADD COLUMN IF NOT EXISTS pincode text,
      ADD COLUMN IF NOT EXISTS branch_access text,
      ADD COLUMN IF NOT EXISTS created_by_id integer,
      ADD COLUMN IF NOT EXISTS created_by_name text;
  `);
  extraColsReady = true;
}

let supplierColsReady = false;
async function ensureSupplierExtraColumns() {
  if (supplierColsReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmSupplier"
      ADD COLUMN IF NOT EXISTS company_group text,
      ADD COLUMN IF NOT EXISTS company_email text,
      ADD COLUMN IF NOT EXISTS contact_person_name text,
      ADD COLUMN IF NOT EXISTS contact_person_mobile text,
      ADD COLUMN IF NOT EXISTS contact_person_email text,
      ADD COLUMN IF NOT EXISTS country text,
      ADD COLUMN IF NOT EXISTS state text,
      ADD COLUMN IF NOT EXISTS state_code text,
      ADD COLUMN IF NOT EXISTS district text,
      ADD COLUMN IF NOT EXISTS pincode text,
      ADD COLUMN IF NOT EXISTS trade_name text,
      ADD COLUMN IF NOT EXISTS gst_business_type text,
      ADD COLUMN IF NOT EXISTS gst_registration_status text,
      ADD COLUMN IF NOT EXISTS gst_registration_date text;
  `);
  supplierColsReady = true;
}

const SUPPLIER_EXTRA_KEYS = [
  'company_group',
  'company_email',
  'contact_person_name',
  'contact_person_mobile',
  'contact_person_email',
  'country',
  'state',
  'state_code',
  'district',
  'pincode',
  'trade_name',
  'gst_business_type',
  'gst_registration_status',
  'gst_registration_date',
];

async function fetchSupplierExtrasMap(ids) {
  if (!ids.length) return new Map();
  await ensureSupplierExtraColumns();
  const r = await crmPool.query(
    `SELECT id, ${SUPPLIER_EXTRA_KEYS.join(', ')} FROM "CrmSupplier" WHERE id = ANY($1::int[])`,
    [ids]
  );
  return new Map(r.rows.map((row) => [row.id, row]));
}

async function saveSupplierExtras(id, body = {}) {
  await ensureSupplierExtraColumns();
  const sets = [];
  const params = [];
  for (const key of SUPPLIER_EXTRA_KEYS) {
    if (body[key] !== undefined) {
      params.push(body[key] === '' ? null : String(body[key]).trim());
      sets.push(`${key} = $${params.length}`);
    }
  }
  if (!sets.length) return;
  params.push(id);
  await crmPool.query(`UPDATE "CrmSupplier" SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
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
  const r = await crmPool.query(
    `SELECT id, ${CUSTOMER_EXTRA_KEYS.join(', ')} FROM "CrmCustomer" WHERE id = ANY($1::int[])`,
    [ids]
  );

  // Batch-resolve historical creator & branch from CrmAuditLog CREATE event for rows missing them.
  const idsNeedingAudit = r.rows
    .filter((row) => !row.created_by_name || !row.branch_id)
    .map((row) => String(row.id));
  const auditMetaMap = new Map();
  if (idsNeedingAudit.length) {
    try {
      const ar = await crmPool.query(
        `SELECT DISTINCT ON ("entityId") "entityId", "actorId", "actorName", "branchId"
         FROM "CrmAuditLog"
         WHERE "entityType" = 'CrmCustomer' AND action = 'CREATE' AND "entityId" = ANY($1::text[])
         ORDER BY "entityId", "createdAt" ASC`,
        [idsNeedingAudit]
      );
      for (const a of ar.rows) {
        auditMetaMap.set(String(a.entityId), {
          created_by_id: a.actorId ? Number(a.actorId) || null : null,
          created_by_name: a.actorName || null,
          branch_id: a.branchId ? Number(a.branchId) || null : null,
        });
      }
    } catch {
      // Ignore audit log fallback errors safely
    }
  }

  // Batch-resolve branch names from CrmBranch for every effective branch_id (no N+1).
  const branchIdsToResolve = [...new Set(
    r.rows
      .map((row) => {
        const effectiveId = Number(row.branch_id) > 0 ? Number(row.branch_id) : auditMetaMap.get(String(row.id))?.branch_id || 0;
        return effectiveId;
      })
      .filter((bid) => bid > 0)
  )];
  const branchNameMap = new Map();
  if (branchIdsToResolve.length) {
    const br = await crmPool.query(
      `SELECT id, name FROM "CrmBranch" WHERE id = ANY($1::int[])`,
      [branchIdsToResolve]
    );
    for (const b of br.rows) branchNameMap.set(Number(b.id), b.name);
  }

  return new Map(
    r.rows.map((row) => {
      const auditMeta = auditMetaMap.get(String(row.id));
      const effectiveBranchId =
        Number(row.branch_id) > 0 ? Number(row.branch_id) : auditMeta?.branch_id ?? null;
      const resolvedBranchName =
        row.branch_name || (effectiveBranchId ? branchNameMap.get(effectiveBranchId) || null : null);
      return [
        row.id,
        {
          gstin: row.gstin || null,
          dob: row.dob || null,
          company_name: row.company_name || null,
          branch_id: effectiveBranchId,
          branch_name: resolvedBranchName,
          branch: effectiveBranchId && resolvedBranchName ? { id: effectiveBranchId, name: resolvedBranchName } : null,
          country: row.country || null,
          state: row.state || null,
          pincode: row.pincode || null,
          branch_access: row.branch_access || null,
          created_by_id: row.created_by_id ?? auditMeta?.created_by_id ?? null,
          created_by_name: row.created_by_name || auditMeta?.created_by_name || null,
        },
      ];
    })
  );
}

async function saveCustomerExtras(id, extras = {}) {
  await ensureCustomerExtraColumns();
  const sets = [];
  const params = [];
  for (const key of CUSTOMER_EXTRA_KEYS) {
    if (extras[key] !== undefined) {
      if (key === 'branch_id' || key === 'created_by_id') {
        const n = Number(extras[key]);
        params.push(Number.isInteger(n) && n > 0 ? n : null);
      } else {
        params.push(extras[key] === '' || extras[key] === null ? null : String(extras[key]).trim());
      }
      sets.push(`${key} = $${params.length}`);
    }
  }
  if (!sets.length) return;
  params.push(id);
  await crmPool.query(`UPDATE "CrmCustomer" SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

/** Resolves actual CrmBranch name from branch_id without fabricating a default branch. */
async function resolveCustomerBranchName(branchId, explicitName) {
  const numId = Number(branchId);
  if (Number.isInteger(numId) && numId > 0) {
    const branch = await crm.crmBranch.findUnique({ where: { id: numId }, select: { name: true } }).catch(() => null);
    if (branch?.name) return branch.name;
  }
  return explicitName ? String(explicitName).trim() || null : null;
}

/** Online customers have login data that staff must never receive. */
const toCustomer = ({ password_hash, is_active, last_login_at, ...customer }, extras = null) => ({
  ...customer,
  mobile: mobileOf(customer) || '',
  gstin: extras?.gstin ?? customer.gstin ?? null,
  dob: extras?.dob ?? customer.dob ?? null,
  company_name: extras?.company_name ?? customer.company_name ?? null,
  branch_id: extras?.branch_id ?? customer.branch_id ?? null,
  branch_name: extras?.branch_name ?? customer.branch_name ?? null,
  branch:
    extras?.branch ??
    (extras?.branch_id && extras?.branch_name ? { id: extras.branch_id, name: extras.branch_name } : null),
  country: extras?.country ?? customer.country ?? null,
  state: extras?.state ?? customer.state ?? null,
  pincode: extras?.pincode ?? customer.pincode ?? null,
  branch_access: extras?.branch_access ?? customer.branch_access ?? null,
  created_by_id: extras?.created_by_id ?? customer.created_by_id ?? null,
  created_by_name: extras?.created_by_name ?? customer.created_by_name ?? null,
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
    if (!value) return;
    if (path === 'customers') {
      const digits = String(value).replace(/\D/g, '').slice(-10);
      if (digits.length === 10) {
        const dup = await crm.crmCustomer.findFirst({
          where: { mobile: { endsWith: digits }, id: { not: exceptId } },
        });
        if (dup) throw conflict('Another customer already has this mobile number.', { code: 'DUPLICATE' });
        return;
      }
    }
    if (await type.model.findFirst({ where: { [type.unique]: value, id: { not: exceptId } } })) {
      throw conflict(`Another ${type.name.toLowerCase()} already has this ${type.unique} number.`, { code: 'DUPLICATE' });
    }
  };

  router.get(`/${path}`, authenticateCrm, can('canView'), handle(async (req, res) => {
    const rawSearch = String(req.query.search || '').trim();
    let where = searchIn(rawSearch, ...type.search);
    if (path === 'customers' && rawSearch) {
      const digits = rawSearch.replace(/\D/g, '');
      const last10 = digits.length > 10 ? digits.slice(-10) : digits;
      const orClauses = [
        { name: { contains: rawSearch, mode: 'insensitive' } },
        { mobile: { contains: rawSearch, mode: 'insensitive' } },
        { email: { contains: rawSearch, mode: 'insensitive' } },
      ];
      if (digits.length >= 2) {
        orClauses.push({ mobile: { contains: last10 } });
      }
      // Only search by numeric Customer ID when within PostgreSQL INT4 range (never for 10-digit mobile numbers).
      if (/^(?:cust-?)?(\d+)$/i.test(rawSearch) && digits.length > 0 && digits.length <= 9) {
        const matchId = Number(digits);
        if (Number.isInteger(matchId) && matchId > 0 && matchId <= 2147483647) {
          orClauses.push({ id: matchId });
        }
      }
      try {
        await ensureCustomerExtraColumns();
        const gstMatch = await crmPool.query(
          `SELECT id FROM "CrmCustomer" WHERE gstin ILIKE $1 LIMIT 100`,
          [`%${rawSearch}%`]
        );
        if (gstMatch.rows.length) {
          orClauses.push({ id: { in: gstMatch.rows.map((r) => r.id) } });
        }
      } catch {
        // Ignore GSTIN fallback search errors
      }
      where = { OR: orClauses };
    }
    const data = await listItems(type.model, req.query, { where, map: type.present });
    if (path === 'customers' && data.items.length) {
      const extras = await fetchExtrasMap(data.items.map((c) => c.id));
      data.items = data.items.map((c) => ({ ...c, ...(extras.get(c.id) || { gstin: null, dob: null }) }));
    }
    if (path === 'suppliers' && data.items.length) {
      const extras = await fetchSupplierExtrasMap(data.items.map((s) => s.id));
      data.items = data.items.map((s) => ({ ...s, ...(extras.get(s.id) || {}) }));
    }
    return res.json(data);
  }));

  if (path === 'customers') {
    router.get(`/customers/:id`, authenticateCrm, can('canView'), handle(async (req, res) => {
      const row = await find(req);
      const extras = (await fetchExtrasMap([row.id])).get(row.id);
      return res.json({ item: toCustomer(row, extras) });
    }));
  }

  if (path === 'suppliers') {
    router.post('/suppliers/gst/lookup', authenticateCrm, can('canView'), handle(async (req, res) => {
      const details = await lookupGstin(req.body?.gstin, { requestId: req.requestId });
      const existing = await crm.crmSupplier.findFirst({
        where: { gstin: { equals: details.gstin, mode: 'insensitive' } },
        select: { id: true, name: true, gstin: true },
      });
      return res.json({
        success: true,
        data: details,
        duplicateSupplier: existing
          ? { id: existing.id, name: existing.name, gstin: existing.gstin }
          : null,
      });
    }));

    router.get(`/suppliers/:id`, authenticateCrm, can('canView'), handle(async (req, res) => {
      const row = await find(req);
      const extras = await fetchSupplierExtrasMap([row.id]);
      return res.json({ item: { ...row, ...(extras.get(row.id) || {}) } });
    }));
  }

  router.post(`/${path}`, authenticateCrm, can('canCreate'), handle(async (req, res) => {
    const bodyForParse =
      path === 'suppliers'
        ? {
            ...req.body,
            name: req.body?.name || req.body?.contact_person_name || req.body?.company_name,
            phone: req.body?.phone || req.body?.contact_person_mobile || '0000000000',
            email: req.body?.email || req.body?.company_email || null,
          }
        : { ...req.body, mobile: req.body?.mobile ?? req.body?.phone };
    const data = parseFields(bodyForParse, type.fields);
    const gstin = path === 'customers' ? normalizeOptionalGstin(req.body?.gstin ?? req.body?.gst_number) : path === 'suppliers' ? normalizeOptionalGstin(req.body?.gstin) : undefined;
    const dob = path === 'customers' ? normalizeOptionalDob(req.body?.dob ?? req.body?.date_of_birth) : undefined;
    if (path === 'suppliers' && gstin !== undefined) data.gstin = gstin;
    await assertFree(data[type.unique]);
    // The opening balance is what is owed to a new supplier.
    if (data.opening_balance && !data.payable_balance) data.payable_balance = data.opening_balance;
    if (path === 'customers' && req.body?.active !== undefined) data.active = req.body.active ? 1 : 0;
    const row = await type.model.create({ data });
    if (path === 'customers') {
      const rawBranchId = req.body?.branch_id ?? req.crmUser?.branchId ?? null;
      const numericBranchId = Number(rawBranchId) > 0 ? Number(rawBranchId) : null;
      const resolvedBranchName = await resolveCustomerBranchName(numericBranchId, req.body?.branch_name);
      await saveCustomerExtras(row.id, {
        gstin,
        dob,
        company_name: req.body?.company_name,
        branch_id: numericBranchId,
        branch_name: resolvedBranchName,
        country: req.body?.country,
        state: req.body?.state,
        pincode: req.body?.pincode,
        branch_access: req.body?.branch_access,
        created_by_id: req.crmUser?.id ?? null,
        created_by_name: req.crmUser?.name || req.crmUser?.username || null,
      });
    }
    if (path === 'suppliers') await saveSupplierExtras(row.id, req.body);
    await audit(req, 'CREATE', row, `Created ${type.name.toLowerCase()} ${row.name}`);
    const extras =
      path === 'customers'
        ? (await fetchExtrasMap([row.id])).get(row.id)
        : path === 'suppliers'
        ? await fetchSupplierExtrasMap([row.id])
        : null;
    return res.status(201).json({
      item:
        path === 'customers'
          ? toCustomer(row, extras)
          : { ...type.present(row), ...(extras?.get(row.id) || {}) },
    });
  }));

  router.put(`/${path}/:id`, authenticateCrm, can('canEdit'), handle(async (req, res) => {
    const current = await find(req);
    const bodyForParse =
      path === 'suppliers'
        ? {
            ...req.body,
            name: req.body?.name ?? req.body?.contact_person_name ?? req.body?.company_name,
            email: req.body?.email ?? req.body?.company_email,
          }
        : req.body;
    const data = parseFields(bodyForParse, type.fields, { partial: true });
    const gstin = path === 'customers' ? normalizeOptionalGstin(req.body?.gstin ?? req.body?.gst_number) : path === 'suppliers' ? normalizeOptionalGstin(req.body?.gstin) : undefined;
    const dob = path === 'customers' ? normalizeOptionalDob(req.body?.dob ?? req.body?.date_of_birth) : undefined;
    if (path === 'suppliers' && gstin !== undefined) data.gstin = gstin;
    if (path === 'suppliers' && req.body?.active !== undefined) data.active = req.body.active ? 1 : 0;
    await assertFree(data[type.unique], current.id);
    if (path === 'customers' && req.body?.active !== undefined) data.active = req.body.active ? 1 : 0;
    const row = await type.model.update({ where: { id: current.id }, data });
    if (path === 'customers') {
      const branchTouched = req.body?.branch_id !== undefined || req.body?.branch_name !== undefined;
      const resolvedBranchName = branchTouched
        ? await resolveCustomerBranchName(req.body?.branch_id, req.body?.branch_name)
        : undefined;
      // Intentionally do NOT overwrite created_by_id or created_by_name on edit.
      await saveCustomerExtras(row.id, {
        gstin,
        dob,
        company_name: req.body?.company_name,
        branch_id: req.body?.branch_id,
        branch_name: resolvedBranchName,
        country: req.body?.country,
        state: req.body?.state,
        pincode: req.body?.pincode,
        branch_access: req.body?.branch_access,
      });
    }
    if (path === 'suppliers') await saveSupplierExtras(row.id, req.body);
    const extras =
      path === 'customers'
        ? (await fetchExtrasMap([row.id])).get(row.id)
        : path === 'suppliers'
        ? (await fetchSupplierExtrasMap([row.id])).get(row.id)
        : null;
    await audit(req, 'UPDATE', row, `Updated ${type.name.toLowerCase()} ${row.name}`);
    return res.json({ item: path === 'customers' ? toCustomer(row, extras) : { ...type.present(row), ...(extras || {}) } });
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

async function enrichCustomerSummary(row, extras) {
  const base = toCustomer(row, extras);
  try {
    const invoices = await crm.crmInvoice.findMany({
      where: {
        customer_id: row.id,
        status: { notIn: ['HOLD', 'EXPIRED_HOLD', 'CANCELLED', 'VOID'] },
      },
      orderBy: { id: 'desc' },
      take: 200,
    });
    const latest = invoices[0] || null;
    const totalPurchase = invoices.reduce((s, inv) => s + (Number(inv.total_amount) || 0), 0);
    const duePayment = invoices.reduce((s, inv) => s + Math.max(0, Number(inv.due_amount) || 0), 0);
    const itemCounts = new Map();
    for (const inv of invoices) {
      const items = Array.isArray(inv.items) ? inv.items : [];
      for (const it of items) {
        const name = String(it?.product_name || it?.name || '').trim();
        if (!name) continue;
        const qty = Math.max(1, Number(it?.qty ?? it?.quantity ?? 1) || 1);
        itemCounts.set(name, (itemCounts.get(name) || 0) + qty);
      }
    }
    let mostPurchasedItem = null;
    let bestQty = 0;
    for (const [name, qty] of itemCounts.entries()) {
      if (qty > bestQty) {
        bestQty = qty;
        mostPurchasedItem = name;
      }
    }
    return {
      ...base,
      last_visited: latest?.invoice_date || (latest?.createdAt ? new Date(latest.createdAt).toISOString().slice(0, 10) : null),
      last_bill_no: latest?.invoice_no || null,
      last_bill_amount: latest ? Number(latest.total_amount || 0) : 0,
      preferred_payment_mode: latest?.payment_mode || null,
      most_purchased_item: mostPurchasedItem,
      due_payment: Number(duePayment.toFixed(2)),
      total_purchase: Number(totalPurchase.toFixed(2)),
      total_bills: invoices.length,
    };
  } catch {
    return base;
  }
}

router.get('/customers/by-mobile/:mobile', authenticateCrm, can('canView'), handle(async (req, res) => {
  const digits = req.params.mobile.replace(/\D/g, '').slice(-10);
  if (digits.length < 10) throw badRequest('Enter a 10-digit mobile number.');
  const row = await findOr404(crm.crmCustomer, { mobile: { endsWith: digits } }, 'Customer');
  const extras = (await fetchExtrasMap([row.id])).get(row.id);
  return res.json({ item: await enrichCustomerSummary(row, extras) });
}));

router.get('/customers/:id/history', authenticateCrm, can('canView'), handle(async (req, res) => {
  const customer = await findOr404(crm.crmCustomer, { id: id(req) }, 'Customer');
  const extras = (await fetchExtrasMap([customer.id])).get(customer.id);
  const invoices = await crm.crmInvoice.findMany({ where: { customer_id: customer.id, status: { not: 'HOLD' } }, orderBy: { id: 'desc' }, take: 200 });
  return res.json({ item: await enrichCustomerSummary(customer, extras), invoices });
}));

router.get('/customers/:id/details', authenticateCrm, can('canView'), handle(async (req, res) => {
  const customerId = id(req);
  const customer = await findOr404(crm.crmCustomer, { id: customerId }, 'Customer');
  const extras = (await fetchExtrasMap([customer.id])).get(customer.id);
  const summary = await enrichCustomerSummary(customer, extras);

  const custDigits = String(customer.mobile || '').replace(/\D/g, '').slice(-10);
  const matchesCustomerData = (d = {}) => {
    const cid = Number(d.customer_id ?? d.customerId);
    if (Number.isInteger(cid) && cid > 0) return cid === customer.id;
    const dMob = String(d.customer_mobile || d.mobile || '').replace(/\D/g, '').slice(-10);
    return Boolean(custDigits && dMob && dMob === custDigits);
  };

  const [invoices, loyaltyTransactions, masterRecords] = await Promise.all([
    crm.crmInvoice.findMany({
      where: { customer_id: customer.id, status: { notIn: ['HOLD', 'EXPIRED_HOLD'] } },
      orderBy: { id: 'desc' },
      take: 300,
    }),
    crm.customerLoyaltyTransaction.findMany({
      where: { customer_id: customer.id },
      orderBy: { id: 'desc' },
      take: 300,
    }),
    crm.crmMasterRecord.findMany({
      where: { collection: { in: ['sale_returns', 'exchanges', 'wallet_transactions'] } },
      orderBy: { id: 'desc' },
      take: 500,
    }),
  ]);

  const invoiceIds = invoices.map((inv) => inv.id);
  const invoiceNos = invoices.map((inv) => inv.invoice_no).filter(Boolean);

  const paymentOr = [];
  if (invoiceIds.length) paymentOr.push({ invoice_id: { in: invoiceIds } });
  if (invoiceNos.length) paymentOr.push({ reference_no: { in: invoiceNos } });

  const payments = paymentOr.length
    ? await crm.crmPayment.findMany({
        where: { OR: paymentOr },
        orderBy: { id: 'desc' },
        take: 300,
      })
    : [];

  const exchanges = [];
  const creditNotes = [];
  const creditsHistory = [];

  for (const row of masterRecords) {
    const d = row?.data && typeof row.data === 'object' ? row.data : {};
    if (!matchesCustomerData(d)) continue;
    if (row.collection === 'exchanges') {
      exchanges.push({
        id: row.id,
        code: row.code || d.exchange_no || `EXC-${row.id}`,
        date: d.exchange_date || d.date || row.createdAt,
        old_invoice_no: d.old_invoice_no || d.original_invoice_no || null,
        return_total: Number(d.return_total || 0),
        new_total: Number(d.new_total || 0),
        payable_amount: Number(d.payable_amount ?? d.difference_amount ?? 0),
        status: d.status || 'COMPLETED',
        branch_name: d.branch_name || null,
      });
    } else if (row.collection === 'wallet_transactions') {
      const amount = Number(d.amount ?? d.credit_amount ?? 0);
      const txnType = String(d.type || d.txn_type || 'CREDIT').toUpperCase();
      creditsHistory.push({
        id: row.id,
        code: row.code || d.reference_no || `CRD-${row.id}`,
        date: d.date || row.createdAt,
        type: txnType,
        amount,
        balance_after: d.balance_after ?? null,
        reference_no: d.reference_no || d.invoice_no || null,
        description: d.description || d.notes || d.remarks || '',
      });
      if (txnType.includes('CREDIT') || txnType.includes('NOTE') || txnType.includes('REFUND')) {
        creditNotes.push({
          id: row.id,
          credit_note_no: row.code || d.credit_note_no || d.reference_no || `CN-${row.id}`,
          date: d.date || row.createdAt,
          amount: Math.abs(amount),
          reference_no: d.reference_no || d.invoice_no || null,
          remarks: d.description || d.notes || d.remarks || '',
          status: d.status || 'ISSUED',
        });
      }
    } else if (row.collection === 'sale_returns') {
      const refundMethod = String(d.refund_method || d.refund_mode || '').toUpperCase();
      const refundAmt = Number(d.refund_amount ?? d.return_total ?? d.total_amount ?? 0);
      if (refundAmt > 0 && (refundMethod.includes('CREDIT') || refundMethod.includes('WALLET'))) {
        creditNotes.push({
          id: row.id,
          credit_note_no: row.code || d.return_no || `CN-${row.id}`,
          date: d.return_date || d.date || row.createdAt,
          amount: refundAmt,
          reference_no: d.invoice_no || d.original_invoice_no || null,
          remarks: d.reason || d.remarks || 'Return Store Credit',
          status: d.status || 'COMPLETED',
        });
      }
    }
  }

  const currentLoyaltyPoints = Number(customer.loyalty_points || 0);
  const oldestLoyalty = loyaltyTransactions.length ? loyaltyTransactions[loyaltyTransactions.length - 1] : null;
  const openingLoyaltyPoints = oldestLoyalty
    ? Math.max(0, Number(oldestLoyalty.balance_after || 0) - Number(oldestLoyalty.points || 0))
    : currentLoyaltyPoints;

  const currentCreditPoints = Number(customer.credit_balance || 0);
  const totalCreditDelta = creditsHistory.reduce((acc, t) => {
    const isDebit = String(t.type || '').includes('DEBIT') || String(t.type || '').includes('REDEEM') || String(t.type || '').includes('USED');
    return acc + (isDebit ? -Math.abs(Number(t.amount || 0)) : Math.abs(Number(t.amount || 0)));
  }, 0);
  const openingCreditPoints = creditsHistory.length
    ? Math.max(0, Number((currentCreditPoints - totalCreditDelta).toFixed(2)))
    : currentCreditPoints;

  return res.json({
    success: true,
    item: summary,
    accountSummary: {
      opening_loyalty_points: openingLoyaltyPoints,
      current_loyalty_points: currentLoyaltyPoints,
      opening_credit_points: openingCreditPoints,
      current_credit_points: currentCreditPoints,
    },
    invoices,
    creditNotes,
    exchanges,
    loyaltyTransactions,
    creditsHistory,
    payments,
  });
}));

router.get('/suppliers/:id/ledger', authenticateCrm, can('canView'), handle(async (req, res) => {
  const supplier = await findOr404(crm.crmSupplier, { id: id(req) }, 'Supplier');
  const purchases = await crm.crmPurchase.findMany({ where: { supplier_id: supplier.id }, orderBy: { id: 'desc' }, take: 200 });
  return res.json({ item: supplier, purchases });
}));

module.exports = router;
