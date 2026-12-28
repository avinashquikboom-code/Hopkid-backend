/** Leave requests and balances. */
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { ACTIVE, PERSON, staffWhere, toPerson, findStaff, orMissing } = require('../shared/access');
const { dayField, dayOf, addDays, eachDay, weekdayOf, assertPeriod, monthRange } = require('../shared/day');
const { getSettings, defaultShiftOf } = require('../shared/settings');
const { shiftOn } = require('../attendance/attendance.calc');
const { assertMonthOpen } = require('../attendance/attendance.service');

const TYPES = ['CASUAL', 'SICK', 'EARNED', 'MATERNITY', 'PATERNITY', 'UNPAID'];
const BALANCE_TYPES = TYPES.filter((type) => type !== 'UNPAID');
const LONG_TYPES = ['MATERNITY'];
const REQUEST = {
  type: f.oneOf(TYPES, { required: true }), from_day: dayField({ required: true }), to_day: dayField(), half_day: f.bool({ default: false }), reason: f.string({ required: true, min: 5, max: 500, message: 'Please say why you need leave.' }),
};

/** The balances of a year. People get the standard days of the settings until HR gives them others. */
async function balancesOf(tx, employeeIds, year) {
  const [settings, rows] = await Promise.all([getSettings(tx), tx.hrLeaveBalance.findMany({ where: { employee_id: { in: employeeIds }, year } })]);
  const saved = new Map(rows.map((row) => [`${row.employee_id}:${row.type}`, row]));
  return new Map(employeeIds.map((id) => [id, BALANCE_TYPES.map((type) => {
    const row = saved.get(`${id}:${type}`);
    const total = row?.total ?? settings.leave[type.toLowerCase()];
    const used = row?.used ?? 0;
    return { type, total, used, remaining: Math.max(0, total - used) };
  })]));
}

/** Working days of the period, by year, because a leave over New Year uses two balances. */
async function workingDays(tx, employeeId, { from_day: from, to_day: to, half_day: half }) {
  const [settings, holidays, assignments] = await Promise.all([
    getSettings(tx),
    tx.hrHoliday.findMany({ where: { day: { gte: from, lte: to } }, select: { day: true } }),
    tx.hrShiftAssignment.findMany({ where: { employee_id: employeeId, from_day: { lte: to }, OR: [{ to_day: null }, { to_day: { gte: from } }] }, include: { shift: true } }),
  ]);
  const off = new Set(holidays.map((h) => h.day));
  const days = eachDay(from, to).filter((day) => !off.has(day) && shiftOn(assignments, day, defaultShiftOf(settings)).working_days.includes(weekdayOf(day)));
  const byYear = {};
  for (const day of days) byYear[day.slice(0, 4)] = (byYear[day.slice(0, 4)] || 0) + (half ? 0.5 : 1);
  return { total: days.length * (half ? 0.5 : 1), byYear };
}

async function apply(employee, body) {
  const input = parseFields(body, REQUEST);
  input.to_day = input.half_day ? input.from_day : input.to_day || input.from_day;
  assertPeriod(input.from_day, input.to_day, { max: LONG_TYPES.includes(input.type) ? 200 : 90 });
  if (input.from_day < addDays(dayOf(Date.now()), -30)) throw badRequest('Leave can be entered at most 30 days later.');
  if (input.from_day > addDays(dayOf(Date.now()), 365)) throw badRequest('Leave can be planned at most one year ahead.');
  return crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${employee.id} FOR UPDATE`;
    const overlap = await tx.hrLeaveRequest.findFirst({ where: { employee_id: employee.id, status: { in: ['PENDING', 'APPROVED'] }, from_day: { lte: input.to_day }, to_day: { gte: input.from_day } } });
    if (overlap) throw conflict(`You already have a leave request from ${overlap.from_day} to ${overlap.to_day}.`);
    const { total, byYear } = await workingDays(tx, employee.id, input);
    if (!total) throw badRequest('There is no working day in this period.');
    await assertEnough(tx, employee.id, input.type, byYear);
    return tx.hrLeaveRequest.create({ data: { employee_id: employee.id, ...input, days: total } });
  });
}

/** HR enters leave for somebody, for example after a phone call. It is approved at once. */
async function enter(user, body) {
  const employee = await findStaff(user, body?.employee_id);
  if (employee.userId === user.id) throw badRequest('Ask for your own leave in the app.');
  const row = await apply(employee, body);
  await crmTransaction(async (tx) => {
    await onApprove(tx, row);
    await tx.hrLeaveRequest.update({ where: { id: row.id }, data: { status: 'APPROVED', reviewed_by_id: user.id, reviewed_by_name: user.name, reviewed_at: new Date() } });
  }).catch(async (err) => {
    await crm.hrLeaveRequest.delete({ where: { id: row.id } });
    throw err;
  });
  return { employee, item: { ...row, status: 'APPROVED' } };
}

async function assertEnough(tx, employeeId, type, byYear) {
  if (type === 'UNPAID') return;
  for (const [year, days] of Object.entries(byYear)) {
    const balance = (await balancesOf(tx, [employeeId], Number(year))).get(employeeId).find((b) => b.type === type);
    if (balance.remaining < days) throw badRequest(`Only ${balance.remaining} ${type.toLowerCase()} leave days are left in ${year}. Choose another type or unpaid leave.`);
  }
}

/** Adds to the used days. A balance row is created from the settings the first time. */
async function useDays(tx, employeeId, type, byYear, direction) {
  if (type === 'UNPAID') return;
  const settings = await getSettings(tx);
  for (const [year, days] of Object.entries(byYear)) {
    const key = { employee_id: employeeId, year: Number(year), type };
    await tx.hrLeaveBalance.upsert({ where: { employee_id_year_type: key }, create: { ...key, total: settings.leave[type.toLowerCase()], used: Math.max(0, days * direction) }, update: { used: { increment: days * direction } } });
  }
}

async function assertMonthsOpen(tx, row) {
  const months = new Set(eachDay(row.from_day, row.to_day).map((day) => day.slice(0, 7)));
  for (const month of months) await assertMonthOpen(tx, row.employee_id, `${month}-01`);
}

/** Runs inside the approval. The days are counted again, since a holiday may have been added. */
async function onApprove(tx, row) {
  await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${row.employee_id} FOR UPDATE`;
  await assertMonthsOpen(tx, row);
  const { total, byYear } = await workingDays(tx, row.employee_id, row);
  await assertEnough(tx, row.employee_id, row.type, byYear);
  await useDays(tx, row.employee_id, row.type, byYear, 1);
  if (total !== row.days) await tx.hrLeaveRequest.update({ where: { id: row.id }, data: { days: total } });
}

/** Employees can cancel until the leave begins. HR can also take back an approved one later. */
async function cancel(where, { byHr = false, user } = {}) {
  return crmTransaction(async (tx) => {
    const row = await tx.hrLeaveRequest.findFirst({ where });
    if (!row) throw notFound('Leave request not found');
    if (!['PENDING', 'APPROVED'].includes(row.status)) throw conflict(`This request is already ${row.status.toLowerCase()}.`);
    if (!byHr && row.status === 'APPROVED' && row.from_day <= dayOf(Date.now())) throw conflict('This leave has already begun. Please ask HR to change it.');
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${row.employee_id} FOR UPDATE`;
    if (row.status === 'APPROVED') await assertMonthsOpen(tx, row);
    const { count } = await tx.hrLeaveRequest.updateMany({
      where: { id: row.id, status: row.status }, data: { status: 'CANCELLED', ...(byHr ? { reviewed_by_id: user.id, reviewed_by_name: user.name, reviewed_at: new Date() } : {}) },
    });
    if (!count) throw conflict('This request was changed just now. Please load it again.');
    if (row.status === 'APPROVED') {
      // Gives back the number that was taken, also when the calendar has changed since.
      const { byYear, total } = await workingDays(tx, row.employee_id, row);
      const given = total === row.days ? byYear : { [row.from_day.slice(0, 4)]: row.days };
      await useDays(tx, row.employee_id, row.type, given, -1);
    }
    return { ...row, status: 'CANCELLED' };
  });
}

const cancelMine = (employee, id) => cancel({ id: idOf(id), employee_id: employee.id });
const cancelByHr = (user, id) => cancel({ id: idOf(id), employee: staffWhere(user) }, { byHr: true, user });

async function listBalances(user, query) {
  const year = Number(query.year) || Number(dayOf(Date.now()).slice(0, 4));
  const where = { AND: [staffWhere(user, query), { status: ACTIVE }] };
  const paging = parsePage(query);
  const [people, total] = await Promise.all([
    crm.crmEmployee.findMany({ where, select: PERSON, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where }),
  ]);
  const balances = await balancesOf(crm, people.map((p) => p.id), year);
  return { year, items: people.map((p) => ({ employee: toPerson(p), balances: balances.get(p.id) })), ...pageMeta(paging, total) };
}

async function saveBalances(user, employeeId, body) {
  const employee = await findStaff(user, employeeId);
  const { year, ...totals } = parseFields(body, { year: f.int({ required: true, min: 2000, max: 2100 }), casual: f.number({ min: 0, max: 365 }), sick: f.number({ min: 0, max: 365 }), earned: f.number({ min: 0, max: 365 }), maternity: f.number({ min: 0, max: 365 }), paternity: f.number({ min: 0, max: 365 }) });
  await crm.$transaction(Object.entries(totals).map(([type, total]) => {
    const key = { employee_id: employee.id, year, type: type.toUpperCase() };
    return crm.hrLeaveBalance.upsert({ where: { employee_id_year_type: key }, create: { ...key, total }, update: { total } });
  }));
  return { employee: toPerson(employee), year, balances: (await balancesOf(crm, [employee.id], year)).get(employee.id) };
}

/** Who is away in a month, for the availability calendar. */
async function calendar(user, query, { year, month }) {
  const { from, to } = monthRange(year, month);
  const [leaves, holidays] = await Promise.all([
    crm.hrLeaveRequest.findMany({ where: { status: { in: ['APPROVED', 'PENDING'] }, from_day: { lte: to }, to_day: { gte: from }, employee: staffWhere(user, query) }, include: { employee: { select: PERSON } }, orderBy: { from_day: 'asc' } }),
    crm.hrHoliday.findMany({ where: { day: { gte: from, lte: to } }, orderBy: { day: 'asc' } }),
  ]);
  return { year, month, holidays, items: leaves.map(({ employee, id, type, from_day, to_day, half_day, status }) => ({ id, type, from_day, to_day, half_day, status, employee: toPerson(employee) })) };
}

/** Approved days by month and type, and how the requests of a year were answered. A leave counts in the month in which it begins. */
async function overview(user, query, year) {
  const rows = await crm.hrLeaveRequest.groupBy({ by: ['from_day', 'type', 'status'], where: { from_day: { gte: `${year}-01-01`, lte: `${year}-12-31` }, employee: staffWhere(user, query) }, _sum: { days: true }, _count: { _all: true } });
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, days: 0 }));
  const types = Object.fromEntries(TYPES.map((type) => [type, 0]));
  const requests = { PENDING: 0, APPROVED: 0, REJECTED: 0, CANCELLED: 0 };
  for (const { from_day: day, type, status, _sum: sum, _count: count } of rows) {
    requests[status] += count._all;
    if (status !== 'APPROVED') continue;
    months[Number(day.slice(5, 7)) - 1].days += sum.days;
    types[type] += sum.days;
  }
  return { year, months, types: TYPES.map((type) => ({ type, days: types[type] })), requests };
}

// Holidays --------------------------------------------------------------------------------------

const HOLIDAY = { day: dayField({ required: true }), name: f.string({ required: true, max: 120 }), type: f.oneOf(['MANDATORY', 'OPTIONAL'], { default: 'MANDATORY' }), description: f.string({ max: 300, nullable: true }) };
const listHolidays = (year) => crm.hrHoliday.findMany({ where: { day: { gte: `${year}-01-01`, lte: `${year}-12-31` } }, orderBy: { day: 'asc' } });

/** A holiday on a fixed date, like Republic Day, can be entered for five years at once. */
async function saveHoliday(id, body) {
  const input = parseFields(body, HOLIDAY, { partial: Boolean(id) });
  if (id) return orMissing(crm.hrHoliday.update({ where: { id: idOf(id) }, data: input }), 'Holiday');
  const item = await crm.hrHoliday.create({ data: input });
  if (body?.every_year === true && !input.day.endsWith('-02-29')) {
    const later = [1, 2, 3, 4].map((years) => ({ ...input, day: `${Number(input.day.slice(0, 4)) + years}${input.day.slice(4)}` }));
    await crm.hrHoliday.createMany({ data: later, skipDuplicates: true });
  }
  return item;
}
const deleteHoliday = (id) => orMissing(crm.hrHoliday.delete({ where: { id: idOf(id) } }), 'Holiday');

module.exports = { TYPES, balancesOf, apply, enter, onApprove, cancelMine, cancelByHr, listBalances, saveBalances, calendar, overview, listHolidays, saveHoliday, deleteHoliday, workingDays };
