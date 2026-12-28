/** Money that employees ask for: expenses, salary advances and RKD commission. */
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { money } = require('../../../common/utils/documentNumber');
const { staffWhere } = require('../shared/access');
const { dayField, dayOf, addDays, readMonth } = require('../shared/day');
const { assertOwnFile } = require('../shared/files.service');
const { settleAdvance } = require('../payroll/payroll.service');

const CATEGORIES = ['TRAVEL', 'FOOD', 'FUEL', 'STAY', 'PHONE', 'SUPPLIES', 'MEDICAL', 'OTHER'];
const lock = (tx, id) => tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${id} FOR UPDATE`;
/** The app sends a key of its own with each form, so that sending it twice makes one request. */
const SUBMISSION = f.string({ max: 64, pattern: /^[\w-]{8,64}$/, message: 'The submission key is not valid.' });

async function once(model, employeeId, key, make) {
  const find = () => key && crm[model].findUnique({ where: { submission_key: key } });
  const before = await find();
  if (before) return assertMine(before, employeeId);
  try {
    return await make();
  } catch (err) {
    if (err.code !== 'P2002' || !key) throw err;
    const same = await find();
    if (!same) throw err;
    return assertMine(same, employeeId);
  }
}
const assertMine = (row, employeeId) => {
  if (row.employee_id !== employeeId) throw conflict('Please send the form again.');
  return row;
};

const EXPENSE = {
  category: f.oneOf(CATEGORIES, { required: true }), amount: f.number({ required: true, min: 1, max: 1e7 }), day: dayField({ required: true }), description: f.string({ required: true, max: 500, message: 'Please describe the expense.' }),
  receipt_file_id: f.string({ max: 40, nullable: true }), submission_key: SUBMISSION,
};
async function addExpense(employee, body) {
  const input = parseFields(body, EXPENSE);
  const today = dayOf(Date.now());
  if (input.day > today) throw badRequest('The day of the expense is in the future.');
  if (input.day < addDays(today, -180)) throw badRequest('Expenses can be claimed for six months.');
  input.amount = money(input.amount);
  input.receipt_file_id = await assertOwnFile(input.receipt_file_id, employee.id);
  return once('hrExpense', employee.id, input.submission_key, () => crm.hrExpense.create({ data: { employee_id: employee.id, ...input } }));
}

/** What a person may still ask for: the limit HR set, less what is open or waiting. */
async function advanceRoom(tx, employeeId) {
  const [structure, open] = await Promise.all([
    tx.hrSalaryStructure.findUnique({ where: { employee_id: employeeId }, select: { advance_limit: true } }),
    tx.hrAdvance.findMany({ where: { employee_id: employeeId, status: { in: ['PENDING', 'APPROVED'] } }, select: { amount: true, paid_amount: true } }),
  ]);
  const limit = structure?.advance_limit || 0;
  const used = money(open.reduce((sum, a) => sum + a.amount - a.paid_amount, 0));
  return { limit, used, available: money(Math.max(0, limit - used)) };
}
async function askAdvance(employee, body) {
  const input = parseFields(body, { amount: f.number({ required: true, min: 1, max: 1e7 }), months: f.int({ min: 1, max: 24, default: 1 }), reason: f.string({ required: true, min: 5, max: 500, message: 'Please say why you need the advance.' }) });
  input.amount = money(input.amount);
  return crmTransaction(async (tx) => {
    await lock(tx, employee.id);
    const { limit, available } = await advanceRoom(tx, employee.id);
    if (!limit) throw badRequest('HR has not set an advance limit for you yet. Please ask HR.');
    if (input.amount > available) throw badRequest(available ? `You can ask for at most ${available} now.` : 'Your advance limit is used up.');
    return tx.hrAdvance.create({ data: { employee_id: employee.id, ...input, monthly_emi: money(Math.ceil((input.amount / input.months) * 100) / 100) } });
  });
}
/** HR may change the instalments when it approves. */
async function approveAdvance(tx, row, body) {
  const { months } = parseFields(body, { months: f.int({ min: 1, max: 24 }) });
  if (months && months !== row.months) await tx.hrAdvance.update({ where: { id: row.id }, data: { months, monthly_emi: Math.ceil((row.amount / months) * 100) / 100 } });
}
async function repayAdvance(user, id, body) {
  const input = parseFields(body, { amount: f.number({ required: true, min: 1, max: 1e7 }), method: f.oneOf(['CASH', 'BANK', 'UPI'], { default: 'CASH' }), note: f.string({ max: 300 }) });
  return crmTransaction(async (tx) => {
    const found = await tx.hrAdvance.findFirst({ where: { id: idOf(id), employee: staffWhere(user) } });
    if (!found) throw notFound('Advance not found');
    await lock(tx, found.employee_id);
    const row = await tx.hrAdvance.findUnique({ where: { id: found.id } });
    if (row.status !== 'APPROVED') throw conflict('Only an open advance can be repaid.');
    const left = money(row.amount - row.paid_amount);
    if (input.amount > left) throw badRequest(`Only ${left} is left to repay.`);
    await tx.hrAdvanceRepayment.create({ data: { advance_id: row.id, amount: money(input.amount), method: input.method, note: input.note ?? null } });
    await settleAdvance(tx, row.id, money(input.amount));
    return tx.hrAdvance.findUnique({ where: { id: row.id }, include: { repayments: { orderBy: { id: 'desc' } } } });
  });
}

const RKD = {
  product_name: f.string({ required: true, max: 200 }), quantity: f.int({ required: true, min: 1, max: 100000 }), commission_amount: f.number({ required: true, min: 1, max: 1e6 }), sale_reference: f.string({ max: 80, nullable: true }), particulars: f.string({ required: true, max: 500 }),
  salary_month: f.int({ min: 1, max: 12 }), salary_year: f.int({ min: 2000, max: 2100 }), submission_key: SUBMISSION,
};
async function addRkd(employee, body) {
  const input = parseFields(body, RKD);
  const { year, month } = readMonth({ year: input.salary_year, month: input.salary_month });
  input.commission_amount = money(input.commission_amount);
  if (input.sale_reference) input.sale_reference = input.sale_reference.toUpperCase();
  if (await crm.hrPayslip.findUnique({ where: { employee_id_year_month: { employee_id: employee.id, year, month } }, select: { id: true } })) throw conflict('The salary of this month is already approved. Choose the next month.');
  try {
    return await once('hrRkdRequest', employee.id, input.submission_key, () => crm.hrRkdRequest.create({ data: { employee_id: employee.id, ...input, salary_year: year, salary_month: month } }));
  } catch (err) {
    if (err.code === 'P2002') throw conflict('RKD was already asked for this sale.');
    throw err;
  }
}

/** HR may move RKD to the salary of another month when it approves. */
async function approveRkd(tx, row, body) {
  if (!body?.salary_month && !body?.salary_year) return;
  const { year, month } = readMonth({ year: body.salary_year, month: body.salary_month });
  if (await tx.hrPayslip.findUnique({ where: { employee_id_year_month: { employee_id: row.employee_id, year, month } }, select: { id: true } })) throw conflict('The salary of this month is already approved. Choose the next month.');
  await tx.hrRkdRequest.update({ where: { id: row.id }, data: { salary_year: year, salary_month: month } });
}

/** The wallet is worked out from the claims and advances. There is no balance that could drift. */
async function walletOf(employee) {
  const mine = { employee_id: employee.id };
  const sum = (model, field, where) => crm[model].aggregate({ where: { ...mine, ...where }, _sum: { [field]: true }, _count: { _all: true } }).then((r) => ({ amount: money(r._sum[field] || 0), count: r._count._all }));
  const [room, advances, pendingClaims, approvedClaims, paidClaims, pendingRkd, approvedRkd] = await Promise.all([
    advanceRoom(crm, employee.id),
    crm.hrAdvance.findMany({ where: { ...mine, status: 'APPROVED' }, orderBy: { id: 'desc' } }),
    sum('hrExpense', 'amount', { status: 'PENDING' }),
    sum('hrExpense', 'amount', { status: 'APPROVED', payslip_id: null }),
    sum('hrExpense', 'amount', { status: 'APPROVED', payslip_id: { not: null } }),
    sum('hrRkdRequest', 'commission_amount', { status: 'PENDING' }),
    sum('hrRkdRequest', 'commission_amount', { status: 'APPROVED', payslip_id: null }),
  ]);
  const owed = money(advances.reduce((total, a) => total + a.amount - a.paid_amount, 0));
  return { advance: { ...room, owed, next_instalment: money(advances.reduce((total, a) => total + Math.min(a.monthly_emi, a.amount - a.paid_amount), 0)) }, claims: { pending: pendingClaims, approved: approvedClaims, paid: paidClaims }, rkd: { pending: pendingRkd, approved: approvedRkd } };
}

module.exports = { CATEGORIES, addExpense, advanceRoom, askAdvance, approveAdvance, repayAdvance, addRkd, approveRkd, walletOf };
