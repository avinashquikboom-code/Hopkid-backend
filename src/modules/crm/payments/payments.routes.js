/** Money that comes in and goes out besides the bills, and expenses. Bank balances follow along. */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { documentNumber, todayIso, financialYearOf, money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findRecord } = require('../shared/records');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('payments', action)];

/** 1 adds to the bank account, -1 takes from it. */
const DIRECTION = { ADD_MONEY: 1, PAYMENT_RECEIVED: 1, OPENING_BALANCE: 1, TAKE_MONEY_OUT: -1, ADVANCE_PAYMENT: -1 };
const amount = f.number({ required: true, min: 0.01 });
const optionalId = f.int({ min: 1, nullable: true });
const SHARED = { amount, branch_id: optionalId, financial_year: f.string({ max: 9 }), payment_mode: f.string({ max: 30 }), notes: f.string({ max: 2000, nullable: true }) };
const readMoney = (body, fields) => {
  const input = parseFields(body, { ...SHARED, ...fields });
  return { ...input, financial_year: input.financial_year || financialYearOf() };
};

async function moveBankBalance(tx, bankId, change) {
  if (!bankId) return null;
  await tx.$queryRaw`SELECT id FROM "CrmMasterRecord" WHERE id = ${bankId} FOR UPDATE`;
  const bank = await findRecord('banks', bankId, tx);
  await tx.crmMasterRecord.update({ where: { id: bankId }, data: { data: { ...bank.data, current_balance: money(Number(bank.data?.current_balance || 0) + change) } } });
  return bank;
}

const namesOf = async (collection) => new Map((await crm.crmMasterRecord.findMany({ where: { collection } })).map((r) => [r.id, r.name]));

router.get('/payments', can('canView'), handle(async (req, res) => {
  const banks = await namesOf('banks');
  return res.json(await listItems(crm.crmPayment, req.query, {
    where: { ...(req.query.txnType ? { txn_type: String(req.query.txnType) } : {}), ...searchIn(req.query.search, 'party_name', 'payment_no', 'reference_no') },
    map: (p) => ({ ...p, txn_no: p.payment_no, txn_date: p.payment_date, account_name: banks.get(p.account_id) ?? null }),
  }));
}));

router.post('/payments', can('canCreate'), handle(async (req, res) => {
  const input = readMoney(req.body, {
    txn_type: f.oneOf(Object.keys(DIRECTION), { required: true }),
    account_id: optionalId,
    party_name: f.string({ max: 200, default: '' }),
    reference_no: f.string({ max: 100, nullable: true }),
  });
  const item = await crmTransaction(async (tx) => {
    await moveBankBalance(tx, input.account_id, DIRECTION[input.txn_type] * input.amount);
    return tx.crmPayment.create({ data: { ...input, payment_no: documentNumber('PAY'), payment_date: todayIso() } });
  });
  await recordCrmAudit({ req, action: 'CREATE', module: 'Payments', entityType: 'CrmPayment', entityId: item.id, description: `${item.txn_type} of ₹${item.amount} (${item.payment_no})` });
  return res.status(201).json({ item });
}));

router.get('/expenses', can('canView'), handle(async (req, res) => {
  const banks = await namesOf('banks');
  return res.json(await listItems(crm.crmExpense, req.query, {
    where: searchIn(req.query.search, 'expense_no', 'expense_type', 'vendor_name'),
    map: (e) => ({ ...e, expense_type_name: e.expense_type, bank_name: banks.get(e.bank_id) ?? null }),
  }));
}));

router.post('/expenses', can('canCreate'), handle(async (req, res) => {
  const input = readMoney(req.body, {
    expense_type_id: f.int({ required: true, min: 1, message: 'Choose an expense type.' }), bank_id: optionalId, vendor_name: f.string({ max: 200, nullable: true }),
  });
  const item = await crmTransaction(async (tx) => {
    const type = await findRecord('expense-types', input.expense_type_id, tx);
    await moveBankBalance(tx, input.bank_id, -input.amount);
    return tx.crmExpense.create({
      data: { ...input, payment_mode: input.payment_mode || (input.bank_id ? 'BANK' : 'CASH'), expense_no: documentNumber('EXP'), expense_date: todayIso(), expense_type: type.name },
    });
  });
  await recordCrmAudit({ req, action: 'CREATE', module: 'Payments', entityType: 'CrmExpense', entityId: item.id, description: `Expense ${item.expense_no}: ${item.expense_type}, ₹${item.amount}` });
  return res.status(201).json({ item });
}));

module.exports = router;
