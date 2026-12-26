/** Money that comes in and goes out besides the bills, invoice payment allocation, and expenses. */
const express = require('express');
const { crm, crmPool, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, financialYearOf, money } = require('../../../common/utils/documentNumber');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findRecord } = require('../shared/records');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('payments', action)];

/** 1 adds to the bank account, -1 takes from it. */
const DIRECTION = { ADD_MONEY: 1, PAYMENT_RECEIVED: 1, OPENING_BALANCE: 1, TAKE_MONEY_OUT: -1, ADVANCE_PAYMENT: -1 };
const amount = f.number({ required: true, min: 0.01 });
const optionalId = f.int({ min: 1, nullable: true });
const SHARED = {
  amount,
  branch_id: optionalId,
  financial_year: f.string({ max: 9 }),
  payment_mode: f.string({ max: 30 }),
  notes: f.string({ max: 2000, nullable: true }),
};

const readMoney = (body, fields) => {
  const input = parseFields(body, { ...SHARED, ...fields });
  return { ...input, financial_year: input.financial_year || financialYearOf() };
};

let paymentMetaReady = false;
async function ensurePaymentMetaColumns() {
  if (paymentMetaReady) return;
  await crmPool.query(`
    ALTER TABLE "CrmPayment"
      ADD COLUMN IF NOT EXISTS customer_id integer,
      ADD COLUMN IF NOT EXISTS mobile text,
      ADD COLUMN IF NOT EXISTS product_name text,
      ADD COLUMN IF NOT EXISTS kasar numeric(14,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_outstanding numeric(14,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS due_amount numeric(14,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS invoice_ids jsonb DEFAULT '[]'::jsonb;
  `);
  paymentMetaReady = true;
}

const META_KEYS = ['customer_id', 'mobile', 'product_name', 'kasar', 'total_outstanding', 'due_amount', 'invoice_ids'];

async function fetchPaymentMetaMap(ids) {
  if (!ids.length) return new Map();
  await ensurePaymentMetaColumns();
  const r = await crmPool.query(
    `SELECT id, ${META_KEYS.join(', ')} FROM "CrmPayment" WHERE id = ANY($1::int[])`,
    [ids]
  );
  return new Map(r.rows.map((row) => [row.id, row]));
}

async function savePaymentMeta(id, meta = {}, client = crmPool) {
  await ensurePaymentMetaColumns();
  const sets = [];
  const params = [];
  for (const key of META_KEYS) {
    if (meta[key] !== undefined) {
      if (key === 'customer_id') {
        const n = Number(meta[key]);
        params.push(Number.isInteger(n) && n > 0 ? n : null);
      } else if (key === 'kasar' || key === 'total_outstanding' || key === 'due_amount') {
        params.push(money(Math.max(0, Number(meta[key]) || 0)));
      } else if (key === 'invoice_ids') {
        params.push(JSON.stringify(Array.isArray(meta[key]) ? meta[key] : []));
      } else {
        params.push(meta[key] === '' || meta[key] === null ? null : String(meta[key]).trim());
      }
      sets.push(`${key} = $${params.length}`);
    }
  }
  if (!sets.length) return;
  params.push(id);
  const queryable = typeof client.query === 'function' ? client : crmPool;
  await queryable.query(`UPDATE "CrmPayment" SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

async function moveBankBalance(tx, bankId, change) {
  if (!bankId) return null;
  await tx.$queryRaw`SELECT id FROM "CrmMasterRecord" WHERE id = ${bankId} FOR UPDATE`;
  const bank = await findRecord('banks', bankId, tx);
  await tx.crmMasterRecord.update({
    where: { id: bankId },
    data: { data: { ...bank.data, current_balance: money(Number(bank.data?.current_balance || 0) + change) } },
  });
  return bank;
}

const namesOf = async (collection) =>
  new Map((await crm.crmMasterRecord.findMany({ where: { collection } })).map((r) => [r.id, r.name]));

const branchNamesOf = async () =>
  new Map((await crm.crmBranch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));

const branchScope = (user, requestedBranchId) => {
  if (!isUnrestrictedAdmin(user) && user?.branchId) {
    return { branch_id: Number(user.branchId) };
  }
  if (requestedBranchId && Number(requestedBranchId) > 0) {
    return { branch_id: Number(requestedBranchId) };
  }
  return {};
};

const assertBranchAllowed = (user, recordBranchId) => {
  if (!isUnrestrictedAdmin(user) && user?.branchId && recordBranchId && Number(recordBranchId) !== Number(user.branchId)) {
    throw forbidden('You do not have access to records from another branch.');
  }
};

const normalizeDate = (raw) => {
  const s = String(raw || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return todayIso();
};

/* ── PAYMENTS CRUD ─────────────────────────────────────────────────────────── */
router.get('/payments', can('canView'), handle(async (req, res) => {
  const [banks, branches] = await Promise.all([namesOf('banks'), branchNamesOf()]);
  const scope = branchScope(req.crmUser, req.query.branchId);
  const data = await listItems(crm.crmPayment, req.query, {
    where: {
      ...scope,
      ...(req.query.txnType ? { txn_type: String(req.query.txnType) } : {}),
      ...searchIn(req.query.search, 'party_name', 'payment_no', 'reference_no', 'notes'),
    },
    map: (p) => ({
      ...p,
      txn_no: p.payment_no,
      txn_date: p.payment_date,
      account_name: banks.get(p.account_id) ?? null,
      branch_name: branches.get(p.branch_id) ?? null,
    }),
  });
  if (data.items.length) {
    const metaMap = await fetchPaymentMetaMap(data.items.map((x) => x.id));
    data.items = data.items.map((x) => {
      const m = metaMap.get(x.id) || {};
      return {
        ...x,
        customer_id: m.customer_id ?? null,
        mobile: m.mobile ?? null,
        product_name: m.product_name ?? null,
        kasar: Number(m.kasar ?? 0),
        total_outstanding: Number(m.total_outstanding ?? 0),
        due_amount: Number(m.due_amount ?? 0),
        invoice_ids: Array.isArray(m.invoice_ids) ? m.invoice_ids : [],
      };
    });
  }
  return res.json(data);
}));

/* Customer outstanding invoices for Payment Received */
router.get('/payments/received/outstanding-invoices', can('canView'), handle(async (req, res) => {
  const customerId = req.query.customer_id ? Number(req.query.customer_id) : null;
  const mobile = String(req.query.mobile || '').replace(/\D/g, '').slice(-10);
  if (!customerId && mobile.length < 4) {
    return res.json({ items: [], total_outstanding: 0 });
  }
  const scope = branchScope(req.crmUser, req.query.branchId);
  const orClauses = [];
  if (customerId && Number.isInteger(customerId) && customerId > 0) orClauses.push({ customer_id: customerId });
  if (mobile.length >= 4) orClauses.push({ customer_mobile: { contains: mobile } });
  const invoices = await crm.crmInvoice.findMany({
    where: {
      ...scope,
      status: { not: 'HOLD' },
      due_amount: { gt: 0 },
      OR: orClauses,
    },
    orderBy: [{ invoice_date: 'asc' }, { id: 'asc' }],
    take: 200,
    select: {
      id: true,
      invoice_no: true,
      invoice_date: true,
      branch_id: true,
      branch_name: true,
      customer_id: true,
      customer_name: true,
      customer_mobile: true,
      total_amount: true,
      paid_amount: true,
      due_amount: true,
      payment_status: true,
    },
  });
  const totalOutstanding = money(invoices.reduce((s, inv) => s + Number(inv.due_amount || 0), 0));
  return res.json({ items: invoices, total_outstanding: totalOutstanding });
}));

/* Transactional Payment Received Allocation across selected invoices */
router.post('/payments/received/allocate', can('canCreate'), handle(async (req, res) => {
  const body = req.body || {};
  const invoiceIds = Array.isArray(body.invoice_ids)
    ? [...new Set(body.invoice_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const givenAmount = money(Number(body.given_amount ?? body.amount ?? 0));
  const kasar = money(Math.max(0, Number(body.kasar ?? 0)));
  const paymentMode = String(body.payment_mode || 'CASH').trim().toUpperCase();
  const paymentDate = normalizeDate(body.payment_date);
  const accountId = body.account_id ? Number(body.account_id) : null;
  const branchId = !isUnrestrictedAdmin(req.crmUser) && req.crmUser?.branchId
    ? Number(req.crmUser.branchId)
    : body.branch_id
    ? Number(body.branch_id)
    : null;

  if (!invoiceIds.length) throw badRequest('Select at least one outstanding invoice.');
  if (givenAmount <= 0) throw badRequest('Given amount must be greater than zero.');
  if (kasar < 0) throw badRequest('Kasar cannot be negative.');

  const result = await crmTransaction(async (tx) => {
    const locked = await tx.$queryRawUnsafe(
      `SELECT id, invoice_no, customer_id, customer_name, customer_mobile, branch_id, total_amount, paid_amount, due_amount FROM "CrmInvoice" WHERE id = ANY($1::int[]) ORDER BY invoice_date ASC, id ASC FOR UPDATE`,
      invoiceIds
    );
    if (!locked.length) throw notFound('Selected invoices were not found.');
    const totalOutstanding = money(locked.reduce((s, inv) => s + Number(inv.due_amount || 0), 0));
    if (totalOutstanding <= 0) throw conflict('Selected invoices have no remaining outstanding balance.');
    const totalSettlement = money(givenAmount + kasar);
    if (totalSettlement > totalOutstanding + 0.01) {
      throw badRequest(`Given amount + Kasar (₹${totalSettlement}) cannot exceed selected outstanding (₹${totalOutstanding}).`);
    }

    let remainingGiven = givenAmount;
    let remainingKasar = kasar;
    for (const inv of locked) {
      const invDue = money(Number(inv.due_amount || 0));
      if (invDue <= 0) continue;
      const takeGiven = money(Math.min(invDue, remainingGiven));
      const leftAfterGiven = money(invDue - takeGiven);
      const takeKasar = money(Math.min(leftAfterGiven, remainingKasar));
      const settled = money(takeGiven + takeKasar);
      if (settled <= 0) continue;
      const nextPaid = money(Number(inv.paid_amount || 0) + settled);
      const nextDue = money(Math.max(0, invDue - settled));
      const nextStatus = nextDue <= 0.009 ? 'PAID' : 'PARTIAL';
      await tx.crmInvoice.update({
        where: { id: inv.id },
        data: { paid_amount: nextPaid, due_amount: nextDue, payment_status: nextStatus },
      });
      remainingGiven = money(Math.max(0, remainingGiven - takeGiven));
      remainingKasar = money(Math.max(0, remainingKasar - takeKasar));
    }

    await moveBankBalance(tx, accountId, givenAmount);
    const first = locked[0];
    const remainingDue = money(Math.max(0, totalOutstanding - totalSettlement));
    const payment = await tx.crmPayment.create({
      data: {
        txn_type: 'PAYMENT_RECEIVED',
        account_id: accountId,
        party_name: String(body.customer_name || first.customer_name || '').trim(),
        payment_mode: paymentMode,
        amount: givenAmount,
        reference_no: locked.map((i) => i.invoice_no).join(', ').slice(0, 100),
        branch_id: branchId ?? first.branch_id ?? null,
        financial_year: String(body.financial_year || financialYearOf()),
        notes: body.notes ? String(body.notes).trim().slice(0, 2000) : null,
        payment_no: documentNumber('PAY'),
        payment_date: paymentDate,
      },
    });
    return { payment, totalOutstanding, remainingDue, kasar, customerId: first.customer_id, mobile: first.customer_mobile || body.mobile || null, invoiceIds };
  });

  await savePaymentMeta(result.payment.id, {
    customer_id: result.customerId,
    mobile: result.mobile,
    kasar: result.kasar,
    total_outstanding: result.totalOutstanding,
    due_amount: result.remainingDue,
    invoice_ids: result.invoiceIds,
  });

  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Payments',
    entityType: 'CrmPayment',
    entityId: result.payment.id,
    description: `Received ₹${givenAmount} (Kasar ₹${kasar}) against ${result.invoiceIds.length} invoice(s) (${result.payment.payment_no})`,
  });

  return res.status(201).json({
    item: {
      ...result.payment,
      txn_no: result.payment.payment_no,
      txn_date: result.payment.payment_date,
      kasar: result.kasar,
      total_outstanding: result.totalOutstanding,
      due_amount: result.remainingDue,
      invoice_ids: result.invoiceIds,
    },
  });
}));

router.get('/payments/:id', can('canView'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const row = await crm.crmPayment.findUnique({ where: { id } });
  if (!row) throw notFound('Payment record not found.');
  assertBranchAllowed(req.crmUser, row.branch_id);
  const meta = (await fetchPaymentMetaMap([row.id])).get(row.id) || {};
  return res.json({ item: { ...row, txn_no: row.payment_no, txn_date: row.payment_date, ...meta } });
}));

router.post('/payments', can('canCreate'), handle(async (req, res) => {
  const input = readMoney(req.body, {
    txn_type: f.oneOf(Object.keys(DIRECTION), { required: true }),
    account_id: optionalId,
    party_name: f.string({ max: 200, default: '' }),
    reference_no: f.string({ max: 100, nullable: true }),
  });
  const branchId = !isUnrestrictedAdmin(req.crmUser) && req.crmUser?.branchId
    ? Number(req.crmUser.branchId)
    : input.branch_id;

  if (input.txn_type === 'OPENING_BALANCE' && branchId) {
    const existing = await crm.crmPayment.findFirst({
      where: { txn_type: 'OPENING_BALANCE', branch_id: branchId, financial_year: input.financial_year },
    });
    if (existing) {
      throw conflict(`An opening balance already exists for this branch in FY ${input.financial_year}.`);
    }
  }

  const paymentDate = normalizeDate(req.body?.payment_date || req.body?.txn_date || req.body?.entry_date);
  const item = await crmTransaction(async (tx) => {
    await moveBankBalance(tx, input.account_id, DIRECTION[input.txn_type] * input.amount);
    return tx.crmPayment.create({
      data: { ...input, branch_id: branchId, payment_no: documentNumber('PAY'), payment_date: paymentDate },
    });
  });
  await savePaymentMeta(item.id, {
    customer_id: req.body?.customer_id,
    mobile: req.body?.mobile,
    product_name: req.body?.product_name,
    kasar: req.body?.kasar,
    total_outstanding: req.body?.total_outstanding,
    due_amount: req.body?.due_amount,
    invoice_ids: req.body?.invoice_ids,
  });
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Payments',
    entityType: 'CrmPayment',
    entityId: item.id,
    description: `${item.txn_type} of ₹${item.amount} (${item.payment_no})`,
  });
  return res.status(201).json({ item: { ...item, txn_no: item.payment_no, txn_date: item.payment_date } });
}));

router.put('/payments/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmPayment.findUnique({ where: { id } });
  if (!existing) throw notFound('Payment record not found.');
  assertBranchAllowed(req.crmUser, existing.branch_id);
  if (existing.txn_type === 'PAYMENT_RECEIVED') {
    throw conflict('Allocated invoice payments cannot be edited directly. Create a reversal or new payment.');
  }
  const nextAmount = req.body?.amount !== undefined ? money(Number(req.body.amount)) : Number(existing.amount);
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) throw badRequest('Amount must be greater than zero.');
  const nextAccountId = req.body?.account_id !== undefined ? (req.body.account_id ? Number(req.body.account_id) : null) : existing.account_id;
  const nextDate = req.body?.payment_date || req.body?.txn_date || req.body?.entry_date
    ? normalizeDate(req.body?.payment_date || req.body?.txn_date || req.body?.entry_date)
    : existing.payment_date;
  const dir = DIRECTION[existing.txn_type] || 1;

  const updated = await crmTransaction(async (tx) => {
    await moveBankBalance(tx, existing.account_id, -dir * Number(existing.amount));
    await moveBankBalance(tx, nextAccountId, dir * nextAmount);
    return tx.crmPayment.update({
      where: { id },
      data: {
        amount: nextAmount,
        account_id: nextAccountId,
        party_name: req.body?.party_name !== undefined ? String(req.body.party_name || '').trim() : existing.party_name,
        payment_mode: req.body?.payment_mode !== undefined ? String(req.body.payment_mode || 'CASH').trim() : existing.payment_mode,
        reference_no: req.body?.reference_no !== undefined ? (req.body.reference_no ? String(req.body.reference_no).trim() : null) : existing.reference_no,
        notes: req.body?.notes !== undefined ? (req.body.notes ? String(req.body.notes).trim() : null) : existing.notes,
        payment_date: nextDate,
      },
    });
  });
  await savePaymentMeta(id, {
    mobile: req.body?.mobile,
    product_name: req.body?.product_name,
  });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Payments', entityType: 'CrmPayment', entityId: id, description: `Updated ${updated.payment_no}` });
  return res.json({ item: { ...updated, txn_no: updated.payment_no, txn_date: updated.payment_date } });
}));

router.delete('/payments/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmPayment.findUnique({ where: { id } });
  if (!existing) throw notFound('Payment record not found.');
  assertBranchAllowed(req.crmUser, existing.branch_id);
  if (existing.txn_type === 'PAYMENT_RECEIVED') {
    throw conflict('Allocated invoice payments cannot be deleted directly.');
  }
  const dir = DIRECTION[existing.txn_type] || 1;
  await crmTransaction(async (tx) => {
    await moveBankBalance(tx, existing.account_id, -dir * Number(existing.amount));
    await tx.crmPayment.delete({ where: { id } });
  });
  await recordCrmAudit({ req, action: 'DELETE', module: 'Payments', entityType: 'CrmPayment', entityId: id, description: `Deleted ${existing.payment_no}` });
  return res.json({ ok: true });
}));

/* ── EXPENSES CRUD ─────────────────────────────────────────────────────────── */
router.get('/expenses', can('canView'), handle(async (req, res) => {
  const [banks, branches] = await Promise.all([namesOf('banks'), branchNamesOf()]);
  const scope = branchScope(req.crmUser, req.query.branchId);
  return res.json(
    await listItems(crm.crmExpense, req.query, {
      where: { ...scope, ...searchIn(req.query.search, 'expense_no', 'expense_type', 'vendor_name', 'notes') },
      map: (e) => ({
        ...e,
        expense_type_name: e.expense_type,
        bank_name: banks.get(e.bank_id) ?? null,
        branch_name: branches.get(e.branch_id) ?? null,
      }),
    })
  );
}));

router.post('/expenses', can('canCreate'), handle(async (req, res) => {
  const input = readMoney(req.body, {
    expense_type_id: f.int({ required: true, min: 1, message: 'Choose an expense type.' }),
    bank_id: optionalId,
    vendor_name: f.string({ max: 200, nullable: true }),
  });
  const branchId = !isUnrestrictedAdmin(req.crmUser) && req.crmUser?.branchId
    ? Number(req.crmUser.branchId)
    : input.branch_id;
  const expenseDate = normalizeDate(req.body?.expense_date);
  const item = await crmTransaction(async (tx) => {
    const type = await findRecord('expense-types', input.expense_type_id, tx);
    await moveBankBalance(tx, input.bank_id, -input.amount);
    return tx.crmExpense.create({
      data: {
        ...input,
        branch_id: branchId,
        payment_mode: input.payment_mode || (input.bank_id ? 'BANK' : 'CASH'),
        expense_no: documentNumber('EXP'),
        expense_date: expenseDate,
        expense_type: type.name,
      },
    });
  });
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Payments',
    entityType: 'CrmExpense',
    entityId: item.id,
    description: `Expense ${item.expense_no}: ${item.expense_type}, ₹${item.amount}`,
  });
  return res.status(201).json({ item });
}));

router.put('/expenses/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmExpense.findUnique({ where: { id } });
  if (!existing) throw notFound('Expense not found.');
  assertBranchAllowed(req.crmUser, existing.branch_id);
  const nextAmount = req.body?.amount !== undefined ? money(Number(req.body.amount)) : Number(existing.amount);
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) throw badRequest('Amount must be greater than zero.');
  const nextBankId = req.body?.bank_id !== undefined ? (req.body.bank_id ? Number(req.body.bank_id) : null) : existing.bank_id;
  const updated = await crmTransaction(async (tx) => {
    let expenseType = existing.expense_type;
    if (req.body?.expense_type_id) {
      const type = await findRecord('expense-types', Number(req.body.expense_type_id), tx);
      expenseType = type.name;
    }
    await moveBankBalance(tx, existing.bank_id, Number(existing.amount));
    await moveBankBalance(tx, nextBankId, -nextAmount);
    return tx.crmExpense.update({
      where: { id },
      data: {
        expense_type: expenseType,
        bank_id: nextBankId,
        amount: nextAmount,
        expense_date: req.body?.expense_date ? normalizeDate(req.body.expense_date) : existing.expense_date,
        vendor_name: req.body?.vendor_name !== undefined ? (req.body.vendor_name ? String(req.body.vendor_name).trim() : null) : existing.vendor_name,
        notes: req.body?.notes !== undefined ? (req.body.notes ? String(req.body.notes).trim() : null) : existing.notes,
      },
    });
  });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Payments', entityType: 'CrmExpense', entityId: id, description: `Updated expense ${updated.expense_no}` });
  return res.json({ item: updated });
}));

router.delete('/expenses/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmExpense.findUnique({ where: { id } });
  if (!existing) throw notFound('Expense not found.');
  assertBranchAllowed(req.crmUser, existing.branch_id);
  await crmTransaction(async (tx) => {
    await moveBankBalance(tx, existing.bank_id, Number(existing.amount));
    await tx.crmExpense.delete({ where: { id } });
  });
  await recordCrmAudit({ req, action: 'DELETE', module: 'Payments', entityType: 'CrmExpense', entityId: id, description: `Deleted expense ${existing.expense_no}` });
  return res.json({ ok: true });
}));

module.exports = router;
