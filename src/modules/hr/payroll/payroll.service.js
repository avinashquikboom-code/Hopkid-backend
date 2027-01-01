/**
 * Salaries. An open month is worked out from the attendance each time it is looked at, so there are
 * no drafts that can be out of date. Approving freezes the calculation in HrPayslip and closes the
 * month: claims, RKD and advances are booked then, and only then.
 */
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { money } = require('../../../common/utils/documentNumber');
const { ACTIVE, PERSON, nameOf, staffWhere, toPerson, findStaff, orMissing } = require('../shared/access');
const { dayOf, monthRange, addDays } = require('../shared/day');
const { notifyEmployee } = require('../shared/notify');
const { getSettings } = require('../shared/settings');
const attendance = require('../attendance/attendance.service');
const commission = require('../commission/commission.service');
const { structureOf, readBox, maskPrivate } = require('../staff/staff.service');
const { calculatePayslip, rupeesInWords, grossOf } = require('./payroll.calc');

const PAY = { branch: true, hrSalary: true, hrProfile: { select: { private_box: true } } };
/** Bills of the last three closed months are looked at again, for returns and edits that came later. */
const LOOK_BACK = 3;

const keyOf = ({ year, month }) => `${year}-${String(month).padStart(2, '0')}`;
const monthBefore = ({ year, month }, count) => {
  const at = year * 12 + (month - 1) - count;
  return { year: Math.floor(at / 12), month: (at % 12) + 1 };
};
const sumBy = (rows, key, read) => rows.reduce((map, row) => map.set(row[key], money((map.get(row[key]) || 0) + read(row))), new Map());

/** What bills of closed months earn today, less what was already paid for them. */
async function adjustmentsOf(tx, ids, period) {
  const months = Array.from({ length: LOOK_BACK }, (_, i) => monthBefore(period, i + 1));
  const slips = await tx.hrPayslip.findMany({ where: { employee_id: { in: ids }, OR: months.map(({ year, month }) => ({ year, month })) }, select: { employee_id: true, year: true, month: true, detail: true } });
  if (!slips.length) return new Map();
  const closed = new Map(slips.map((slip) => [`${slip.employee_id}:${keyOf(slip)}`, slip]));
  const booked = new Map();
  for (const slip of slips) {
    for (const { month, amount } of slip.detail.commission_booked || []) {
      const key = `${slip.employee_id}:${month}`;
      booked.set(key, money((booked.get(key) || 0) + amount));
    }
  }
  const result = new Map();
  await Promise.all(months.map(async (month) => {
    const employeeIds = slips.filter((s) => keyOf(s) === keyOf(month)).map((s) => s.employee_id);
    const { from, to } = monthRange(month.year, month.month);
    const totals = await commission.totalsOf({ from, to, employeeIds });
    for (const id of employeeIds) {
      const key = `${id}:${keyOf(month)}`;
      // Slips from before a month was looked at by HR have nothing booked, and are left alone.
      if (!closed.get(key).detail.commission_booked) continue;
      const amount = money((totals.get(id)?.commission || 0) - (booked.get(key) || 0));
      if (amount) result.set(id, [...(result.get(id) || []), { month: keyOf(month), amount }]);
    }
  }));
  return result;
}

/** The calculation of many people at once, with a fixed number of queries. */
async function calculate(tx, employees, period) {
  const ids = employees.map((e) => e.id);
  const { from, to } = monthRange(period.year, period.month);
  const mine = { employee_id: { in: ids } };
  const [{ payroll: rules }, months, sold, adjustments, overtime, claims, rkd, advances, policies, targets] = await Promise.all([
    getSettings(tx),
    attendance.loadMonths(tx, employees, period),
    commission.totalsOf({ from, to, employeeIds: ids }),
    adjustmentsOf(tx, ids, period),
    tx.hrOvertime.groupBy({ by: ['employee_id'], where: { ...mine, status: 'APPROVED', day: { gte: from, lte: to } }, _sum: { total_minutes: true } }),
    tx.hrExpense.findMany({ where: { ...mine, status: 'APPROVED', payslip_id: null, day: { lte: to } } }),
    tx.hrRkdRequest.findMany({
      where: { ...mine, status: 'APPROVED', payslip_id: null, OR: [{ salary_year: null, reviewed_at: { lt: new Date(`${addDays(to, 1)}T00:00:00+05:30`) } }, { salary_year: { lt: period.year } }, { salary_year: period.year, salary_month: { lte: period.month } }] },
    }),
    tx.hrAdvance.findMany({ where: { ...mine, status: 'APPROVED', reviewed_at: { lt: new Date(`${addDays(to, 1)}T00:00:00+05:30`) } }, orderBy: { id: 'asc' } }),
    tx.hrDeductionPolicy.findMany({ where: { active: true }, orderBy: { id: 'asc' } }),
    tx.hrCommissionTarget.findMany({ where: { ...mine, year: period.year, month: period.month } }),
  ]);
  const minutes = new Map(overtime.map((o) => [o.employee_id, o._sum.total_minutes || 0]));
  const claimSum = sumBy(claims, 'employee_id', (r) => r.amount);
  const rkdSum = sumBy(rkd, 'employee_id', (r) => r.commission_amount);
  const advancesOf = Map.groupBy(advances, (a) => a.employee_id);
  const targetOf = new Map(targets.map((t) => [t.employee_id, t]));

  return new Map(employees.map((employee) => {
    const month = months.get(employee.id);
    const sales = sold.get(employee.id) || commission.NOTHING;
    const changes = adjustments.get(employee.id) || [];
    const target = targetOf.get(employee.id);
    const bonus = target && sales.sales >= target.target_amount ? target.bonus_amount : 0;
    const result = calculatePayslip({
      structure: structureOf(employee), attendance: month.totals, rules,
      extras: {
        overtimeMinutes: minutes.get(employee.id), commission: sales.commission, commissionAdjustment: changes.reduce((sum, c) => sum + c.amount, 0), targetBonus: bonus,
        claims: claimSum.get(employee.id), rkd: rkdSum.get(employee.id), advances: advancesOf.get(employee.id), policies,
      },
    });
    return [employee.id, {
      ...result, attendance: month.totals, days: month.days, sales, commission_booked: [{ month: keyOf(period), amount: sales.commission }, ...changes],
      claim_ids: claims.filter((c) => c.employee_id === employee.id).map((c) => c.id), rkd_ids: rkd.filter((r) => r.employee_id === employee.id).map((r) => r.id),
    }];
  }));
}

/**
 * Pay of each calendar day. Every full day is worth a thirtieth of the salary, whatever the month,
 * so a month of 31 or 28 days needs one line that brings the sum back to the salary.
 */
function dayWise(detail) {
  const daily = detail.gross / 30;
  const extra = detail.extra_days.count ? detail.extra_days.amount / detail.extra_days.count : 0;
  const days = detail.days.map(({ day, status, label, leave_type, check_in, check_out, is_late, units }) => ({ day, status, label: label || null, leave_type: leave_type || null, check_in, check_out, is_late, units, amount: money(daily * units + (status.endsWith('_WORKED') ? extra : 0)) }));
  const total = money((detail.gross * detail.payable_days) / 30 + detail.extra_days.amount);
  return { daily_salary: money(daily), days, adjustment: money(total - days.reduce((sum, d) => sum + d.amount, 0)), total };
}

const personOf = (e) => ({ id: e.id, code: e.employeeCode, name: nameOf(e), designation: e.designation, department: e.department || '', branch_name: e.branch?.name || '', joining_day: e.joiningDate ? e.joiningDate.toISOString().slice(0, 10) : null });

const presentOpen = (employee, period, detail) => {
  const { days, claim_ids, rkd_ids, commission_booked, advances, ...rest } = detail;
  return { id: null, status: 'OPEN', ...period, employee: personOf(employee), ...rest, net_in_words: rupeesInWords(rest.take_home), has_salary: rest.gross > 0 };
};
const presentSlip = (slip) => {
  const { claim_ids, rkd_ids, commission_booked, advances, days, ...detail } = slip.detail;
  return { ...detail, id: slip.id, status: slip.status, year: slip.year, month: slip.month, approved_by: slip.approved_by, approved_at: slip.approved_at, paid_by: slip.paid_by, paid_at: slip.paid_at, payment_ref: slip.payment_ref, net_in_words: rupeesInWords(slip.take_home), has_salary: slip.gross > 0 };
};

/** The payroll page: one line per person, frozen or open. */
async function listMonth(user, query, period) {
  const { from, to } = monthRange(period.year, period.month);
  const where = { AND: [staffWhere(user, query), { OR: [{ status: ACTIVE }, { hrPayslips: { some: period } }] }, { OR: [{ joiningDate: null }, { joiningDate: { lte: new Date(to) } }] }] };
  const employees = await crm.crmEmployee.findMany({ where, include: PAY, orderBy: [{ firstName: 'asc' }, { id: 'asc' }] });
  const slips = new Map((await crm.hrPayslip.findMany({ where: { ...period, employee_id: { in: employees.map((e) => e.id) } } })).map((s) => [s.employee_id, s]));
  const open = employees.filter((e) => !slips.has(e.id));
  const calculated = await calculate(crm, open, period);
  const all = employees.map((e) => {
    const slip = slips.get(e.id);
    const d = slip ? slip.detail : calculated.get(e.id);
    return {
      id: slip?.id ?? null, status: slip?.status ?? 'OPEN', employee: toPerson(e), gross: d.gross, total_earnings: d.total_earnings, total_deductions: d.total_deductions, net: d.net, commission: d.commission, take_home: d.take_home,
      present: d.attendance.present, absent: d.attendance.absent, payable_days: d.payable_days, has_salary: d.gross > 0, paid_at: slip?.paid_at ?? null,
    };
  });
  const status = String(query.status || '').toUpperCase();
  const rows = status && status !== 'ALL' ? all.filter((r) => r.status === status) : all;
  const paging = parsePage(query, 20, 500);
  const total = (key, list = all) => money(list.reduce((sum, r) => sum + r[key], 0));
  return {
    ...period, from, to, can_approve: dayOf(Date.now()) > to,
    summary: {
      employees: all.length, open: all.filter((r) => r.status === 'OPEN').length, approved: all.filter((r) => r.status === 'APPROVED').length, paid: all.filter((r) => r.status === 'PAID').length, without_salary: all.filter((r) => !r.has_salary).length,
      gross: total('gross'), deductions: total('total_deductions'), net: total('net'), commission: total('commission'), take_home: total('take_home'), paid_amount: total('take_home', all.filter((r) => r.status === 'PAID')),
    },
    items: rows.slice(paging.skip, paging.skip + paging.take), ...pageMeta(paging, rows.length),
  };
}

/** The calculation of one month: frozen when there is a payslip, otherwise from the attendance of now. */
async function detailOf(employee, period) {
  const slip = await crm.hrPayslip.findUnique({ where: { employee_id_year_month: { employee_id: employee.id, ...period } } });
  if (slip) return { slip, detail: slip.detail, person: slip.detail.employee };
  const full = await crm.crmEmployee.findUnique({ where: { id: employee.id }, include: PAY });
  return { slip: null, full, detail: (await calculate(crm, [full], period)).get(full.id), person: personOf(full) };
}
async function slipOf(employee, period) {
  const { slip, full, detail } = await detailOf(employee, period);
  return slip ? { ...presentSlip(slip), date_wise: dayWise(detail) } : { ...presentOpen(full, period, detail), bank: bankOf(full), date_wise: dayWise(detail) };
}
const bankOf = (employee) => {
  const { bank_name, account_number, pan, pf_number, esic_number } = maskPrivate(readBox(employee.hrProfile?.private_box));
  return { bank_name: bank_name || null, account_number, pan, pf_number, esic_number };
};

const SELECTION = { employee_ids: f.list({ required: true, of: f.int({ min: 1 }), max: 500, message: 'Choose the employees.' }) };

/** Freezes the month for the chosen people. One person who can't be approved doesn't stop the others. */
async function approve(user, body, period) {
  const { employee_ids: ids } = parseFields(body, SELECTION);
  const { to } = monthRange(period.year, period.month);
  if (dayOf(Date.now()) <= to) throw badRequest(`This month can be approved from ${addDays(to, 1)}, when all its days are known.`);
  const employees = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(user), { id: { in: ids } }] }, include: PAY });
  const approved = [];
  const failed = ids.filter((id) => !employees.some((e) => e.id === id)).map((id) => ({ employee_id: id, error: 'Employee not found' }));
  for (const employee of employees) {
    try {
      approved.push(await approveOne(user, employee, period));
    } catch (err) {
      if (!err.statusCode && err.code !== 'P2002') throw err;
      failed.push({ employee_id: employee.id, name: nameOf(employee), error: err.code === 'P2002' ? 'Already approved' : err.message });
    }
  }
  return { approved, failed };
}

async function approveOne(user, employee, period) {
  if (employee.userId === user.id && user.roleName !== 'Super Admin') throw forbidden('You cannot approve your own salary.');
  return crmTransaction(async (tx) => {
    // Punches, corrections and approvals of this person wait until the month is closed.
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${employee.id} FOR UPDATE`;
    const fresh = await tx.crmEmployee.findUnique({ where: { id: employee.id }, include: PAY });
    if (await tx.hrPayslip.findUnique({ where: { employee_id_year_month: { employee_id: employee.id, ...period } }, select: { id: true } })) throw conflict('Already approved');
    const { to } = monthRange(period.year, period.month);
    const waiting = await tx.hrAttendance.count({ where: { employee_id: employee.id, day: { gte: `${to.slice(0, 7)}-01`, lte: to }, check_in: { not: null }, check_out: null } });
    if (waiting) throw conflict('Still punched in. Close the attendance first.');
    const detail = (await calculate(tx, [fresh], period)).get(employee.id);
    if (!detail.gross) throw badRequest('No salary is set');
    const slip = await tx.hrPayslip.create({
      data: {
        employee_id: employee.id, ...period, status: 'APPROVED', gross: detail.gross, deductions: detail.total_deductions, net: detail.net, commission: detail.commission, take_home: detail.take_home,
        detail: JSON.parse(JSON.stringify({ ...detail, employee: personOf(fresh), bank: bankOf(fresh) })), approved_by: user.name, approved_at: new Date(),
      },
    });
    await tx.hrExpense.updateMany({ where: { id: { in: detail.claim_ids } }, data: { payslip_id: slip.id } });
    await tx.hrRkdRequest.updateMany({ where: { id: { in: detail.rkd_ids } }, data: { payslip_id: slip.id } });
    for (const { advance_id, amount } of detail.advances) {
      await tx.hrAdvanceRepayment.create({ data: { advance_id, payslip_id: slip.id, amount, method: 'PAYROLL' } });
      await settleAdvance(tx, advance_id, amount);
    }
    await notifyEmployee(tx, employee.id, { title: 'Payslip ready', body: `Your payslip for ${keyOf(period)} is ready.`, category: 'PAYROLL', type: 'payslip', id: slip.id });
    return { id: slip.id, employee_id: employee.id, take_home: slip.take_home };
  });
}

/** Adds a repayment to an advance and closes it when nothing is left. A negative amount takes one back. */
async function settleAdvance(tx, id, amount) {
  const advance = await tx.hrAdvance.update({ where: { id }, data: { paid_amount: { increment: amount } } });
  const paid = money(advance.paid_amount);
  await tx.hrAdvance.update({ where: { id }, data: { paid_amount: paid, status: paid >= advance.amount ? 'REPAID' : 'APPROVED' } });
}

async function findSlip(user, id, tx = crm) {
  const slip = await tx.hrPayslip.findFirst({ where: { id: idOf(id), employee: staffWhere(user) }, include: { employee: { select: { ...PERSON, userId: true } } } });
  if (!slip) throw notFound('Payslip not found');
  return slip;
}

async function markPaid(user, body) {
  const { ids, payment_ref: reference } = parseFields(body, { ids: f.list({ required: true, of: f.int({ min: 1 }), max: 500 }), payment_ref: f.string({ max: 120 }) });
  const slips = await crm.hrPayslip.findMany({ where: { id: { in: ids }, status: 'APPROVED', employee: staffWhere(user) }, select: { id: true, employee_id: true, year: true, month: true } });
  const paid = [];
  for (const slip of slips) {
    const { count } = await crm.hrPayslip.updateMany({ where: { id: slip.id, status: 'APPROVED' }, data: { status: 'PAID', paid_by: user.name, paid_at: new Date(), payment_ref: reference ?? null } });
    if (!count) continue;
    paid.push(slip.id);
    await notifyEmployee(crm, slip.employee_id, { title: 'Salary paid', body: `Your salary for ${keyOf(slip)} was paid.`, category: 'PAYROLL', type: 'payslip', id: slip.id });
  }
  return { paid, skipped: ids.filter((id) => !paid.includes(id)) };
}

/** Undoes an approval that was not paid yet, with everything that was booked by it. */
async function reopen(user, id) {
  return crmTransaction(async (tx) => {
    const slip = await findSlip(user, id, tx);
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${slip.employee_id} FOR UPDATE`;
    if (slip.status !== 'APPROVED') throw conflict('A paid salary cannot be opened again.');
    const later = await tx.hrPayslip.findFirst({ where: { employee_id: slip.employee_id, OR: [{ year: { gt: slip.year } }, { year: slip.year, month: { gt: slip.month } }] }, select: { id: true } });
    if (later) throw conflict('A later month is already approved. Open that one first.');
    for (const repayment of await tx.hrAdvanceRepayment.findMany({ where: { payslip_id: slip.id } })) {
      await tx.hrAdvanceRepayment.delete({ where: { id: repayment.id } });
      await settleAdvance(tx, repayment.advance_id, -repayment.amount);
    }
    const { count } = await tx.hrPayslip.deleteMany({ where: { id: slip.id, status: 'APPROVED' } });
    if (!count) throw conflict('This payslip was changed just now. Please load it again.');
    return slip;
  });
}

const STRUCTURE = {
  basic: f.number({ min: 0, max: 1e8 }), hra: f.number({ min: 0, max: 1e8 }), medical: f.number({ min: 0, max: 1e8 }), travel: f.number({ min: 0, max: 1e8 }), special: f.number({ min: 0, max: 1e8 }), incentive: f.number({ min: 0, max: 1e8 }), bonus: f.number({ min: 0, max: 1e8 }),
  pf_enabled: f.bool(), pf_rate: f.number({ min: 0, max: 100 }), esic_enabled: f.bool(), esic_rate: f.number({ min: 0, max: 100 }), professional_tax: f.number({ min: 0, max: 100000 }), tds: f.number({ min: 0, max: 1e7 }),
  overtime_rate: f.number({ min: 0, max: 100000, nullable: true }), overtime_multiplier: f.number({ min: 0, max: 10 }), advance_limit: f.number({ min: 0, max: 1e8 }),
};
async function saveStructure(user, employeeId, body) {
  const employee = await findStaff(user, employeeId, { include: { hrSalary: true } });
  if (employee.userId === user.id && user.roleName !== 'Super Admin') throw forbidden('You cannot change your own salary.');
  const input = parseFields(body, STRUCTURE, { partial: true });
  const { gross: _gross, saved: _saved, updatedAt: _updated, ...before } = structureOf(employee);
  const data = { ...before, ...input };
  await crm.$transaction([
    crm.hrSalaryStructure.upsert({ where: { employee_id: employee.id }, create: data, update: data }),
    // The CRM shows one figure for the salary.
    crm.crmEmployee.update({ where: { id: employee.id }, data: { salary: grossOf(data) } }),
  ]);
  return { employee, before: grossOf(before), item: structureOf(await crm.crmEmployee.findUnique({ where: { id: employee.id }, include: { hrSalary: true } })) };
}

/** Everybody's structure, for the structure page. */
async function listStructures(user, query) {
  const where = { AND: [staffWhere(user, query), { status: ACTIVE }] };
  const paging = parsePage(query);
  const [rows, total] = await Promise.all([crm.crmEmployee.findMany({ where, include: { branch: true, hrSalary: true }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }), crm.crmEmployee.count({ where })]);
  return { items: rows.map((e) => ({ employee: toPerson(e), structure: structureOf(e) })), ...pageMeta(paging, total) };
}

/** Payslips an employee can open: those that HR approved. */
async function listMine(employee, query) {
  const paging = parsePage(query, 12);
  const [rows, total] = await Promise.all([
    crm.hrPayslip.findMany({ where: { employee_id: employee.id }, orderBy: [{ year: 'desc' }, { month: 'desc' }], skip: paging.skip, take: paging.take, select: { id: true, year: true, month: true, status: true, gross: true, deductions: true, net: true, commission: true, take_home: true, paid_at: true } }),
    crm.hrPayslip.count({ where: { employee_id: employee.id } }),
  ]);
  return { items: rows, ...pageMeta(paging, total) };
}

const POLICY = {
  name: f.string({ required: true, max: 100 }), type: f.oneOf(['LATE_MARK', 'HALF_DAY', 'ABSENT'], { required: true }), deduction_type: f.oneOf(['FIXED', 'PERCENT', 'PER_DAY'], { required: true }), value: f.number({ required: true, min: 0, max: 100000 }),
  free_count: f.int({ min: 0, max: 31 }), max_amount: f.number({ min: 0, nullable: true }), description: f.string({ max: 300, nullable: true }), active: f.bool(),
};
async function savePolicy(id, body) {
  const input = parseFields(body, POLICY, { partial: Boolean(id) });
  if (input.deduction_type === 'PERCENT' && input.value > 100) throw badRequest('A percentage can be at most 100.');
  return id ? orMissing(crm.hrDeductionPolicy.update({ where: { id: idOf(id) }, data: input }), 'Deduction') : crm.hrDeductionPolicy.create({ data: input });
}

module.exports = { listMonth, detailOf, slipOf, approve, markPaid, reopen, saveStructure, listStructures, listMine, findSlip, presentSlip, dayWise, savePolicy, settleAdvance };
