/** Punches, breaks, corrections and overtime. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { ACTIVE, PERSON, staffWhere, toPerson, nameOf } = require('../shared/access');
const { dayOf, addDays, dayField, momentOf, monthRange, assertPeriod } = require('../shared/day');
const { assertOwnFile } = require('../shared/files.service');
const { getSettings, defaultShiftOf } = require('../shared/settings');
const calc = require('./attendance.calc');

const BREAK_TYPES = ['LUNCH', 'TEA', 'PERSONAL', 'MEETING'];
const POINT = { lat: f.number({ min: -90, max: 90 }), lng: f.number({ min: -180, max: 180 }), accuracy: f.number({ min: 0, max: 100000 }), battery: f.int({ min: 0, max: 100 }) };
const PUNCH = { ...POINT, note: f.string({ max: 300 }) };

const today = () => dayOf(Date.now());
const WITH_BREAKS = { breaks: { orderBy: { start_at: 'asc' } } };

/** One punch of a person at a time. The lock ends with the transaction. */
const lockEmployee = (tx, id) => tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${id} FOR UPDATE`;

async function shiftFor(tx, employeeId, day, settings) {
  const assignments = await tx.hrShiftAssignment.findMany({ where: { employee_id: employeeId, from_day: { lte: day }, OR: [{ to_day: null }, { to_day: { gte: day } }] }, include: { shift: true } });
  return calc.shiftOn(assignments, day, defaultShiftOf(settings));
}

/** Where the store is and how near one has to be, or null when the store has no position. */
function fenceOf(employee, settings) {
  const [lat, lng] = [Number(employee.branch?.latitude), Number(employee.branch?.longitude)];
  if (!employee.branch?.latitude || !employee.branch?.longitude || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return { lat, lng, name: employee.branch.name, radius: employee.hrProfile?.punch_radius_m || settings.attendance.store_radius?.[employee.branchId] || settings.attendance.punch_radius_m };
}

const remoteOn = (tx, employeeId, day) => tx.hrRemoteWorkRequest.findFirst({ where: { employee_id: employeeId, status: 'APPROVED', from_day: { lte: day }, to_day: { gte: day } }, select: { id: true } });

/** Refuses a punch away from the store, unless remote work was approved. */
async function checkPlace(tx, employee, point, settings, day) {
  const isRemote = employee.hrProfile?.work_mode === 'REMOTE' || Boolean(await remoteOn(tx, employee.id, day));
  const fence = fenceOf(employee, settings);
  if (isRemote || !settings.attendance.geofence || !fence) return { isRemote, distance: null };
  if (point.lat === undefined || point.lng === undefined) throw badRequest('Please turn on your location to punch.', { code: 'LOCATION_NEEDED' });
  const distance = calc.distanceMetres(point, fence);
  if (distance > fence.radius) {
    throw badRequest(`You are ${distance} m from ${fence.name}. You can punch within ${fence.radius} m.`, { code: 'OUTSIDE_STORE', details: { distance, radius: fence.radius } });
  }
  return { isRemote, distance };
}

const presentAttendance = (row) => row && {
  id: row.id, day: row.day, check_in: row.check_in, check_out: row.check_out, status: row.status, is_late: row.is_late, is_remote: row.is_remote, auto_closed: row.auto_closed, break_seconds: row.break_seconds,
  worked_seconds: calc.workedSeconds({ checkIn: row.check_in, checkOut: row.check_out || (row.day === today() ? new Date() : row.check_in), breaks: row.breaks }),
  breaks: row.breaks || [], note: row.note,
  // Clients need the position of a punch only for the attendance map.
  position: row.in_lat === null ? null : { lat: row.in_lat, lng: row.in_lng },
};

/** The open attendance of a person. A night shift that began yesterday is still open today. */
const openAttendance = (tx, employeeId) =>
  tx.hrAttendance.findFirst({ where: { employee_id: employeeId, day: { gte: addDays(today(), -1) }, check_in: { not: null }, check_out: null }, include: WITH_BREAKS, orderBy: { day: 'desc' } });

async function punchIn(employee, body) {
  const point = parseFields(body, PUNCH);
  const settings = await getSettings();
  const day = today();
  return crmTransaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await openAttendance(tx, employee.id);
    if (open?.day === day) throw conflict('You have already punched in today.');
    if (open) await closeAttendance(tx, open, { settings, at: null });
    const existing = await tx.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day } } });
    if (existing?.check_in) throw conflict('You have already punched in and out today. Ask for a correction if that is wrong.');
    const { isRemote } = await checkPlace(tx, employee, point, settings, day);
    const now = new Date();
    const shift = await shiftFor(tx, employee.id, day, settings);
    const data = { branch_id: employee.branchId, check_in: now, check_out: null, status: 'PRESENT', is_late: calc.isLate(now, day, shift), is_remote: isRemote, in_lat: point.lat ?? null, in_lng: point.lng ?? null, note: point.note ?? null, source: 'APP' };
    const row = await tx.hrAttendance.upsert({ where: { employee_id_day: { employee_id: employee.id, day } }, create: { employee_id: employee.id, day, ...data }, update: data, include: WITH_BREAKS });
    return presentAttendance(row);
  });
}

/**
 * Ends an attendance. at null means that nobody punched out: the day is then closed one minute
 * before midnight and counts as a half day, until HR corrects it.
 */
async function closeAttendance(tx, row, { settings, at, point = {}, note }) {
  const forgotten = at === null;
  const out = forgotten ? momentOf(row.day, '23:59') : at;
  await tx.hrBreak.updateMany({ where: { attendance_id: row.id, end_at: null }, data: { end_at: out } });
  const breaks = await tx.hrBreak.findMany({ where: { attendance_id: row.id } });
  const seconds = calc.workedSeconds({ checkIn: row.check_in, checkOut: out, breaks });
  const { count } = await tx.hrAttendance.updateMany({
    where: { id: row.id, check_out: null },
    data: {
      check_out: out, auto_closed: forgotten, status: forgotten ? 'HALF_DAY' : calc.statusAfter(seconds, settings.attendance), break_seconds: calc.breakSeconds(breaks, new Date(row.check_in).getTime(), out.getTime()),
      out_lat: point.lat ?? null, out_lng: point.lng ?? null, ...(note ? { note } : {}),
    },
  });
  if (!count) throw conflict('You have already punched out.');
  // Nobody is paid overtime for a punch that was forgotten.
  if (!forgotten) await syncOvertime(tx, row.id, settings);
  return tx.hrAttendance.findUnique({ where: { id: row.id }, include: WITH_BREAKS });
}

async function punchOut(employee, body) {
  const point = parseFields(body, PUNCH);
  const settings = await getSettings();
  return crmTransaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await openAttendance(tx, employee.id);
    if (!open) throw conflict('You have not punched in yet.');
    await checkPlace(tx, employee, point, settings, open.day);
    return presentAttendance(await closeAttendance(tx, open, { settings, at: new Date(), point, note: point.note }));
  });
}

async function startBreak(employee, body) {
  const { type } = parseFields(body, { type: f.oneOf(BREAK_TYPES, { default: 'LUNCH' }) });
  return crmTransaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await openAttendance(tx, employee.id);
    if (!open) throw conflict('Punch in before you take a break.');
    if (open.breaks.some((b) => !b.end_at)) throw conflict('You are already on a break.');
    await tx.hrBreak.create({ data: { attendance_id: open.id, type, start_at: new Date() } });
    return presentAttendance(await tx.hrAttendance.findUnique({ where: { id: open.id }, include: WITH_BREAKS }));
  });
}

async function endBreak(employee) {
  return crmTransaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await openAttendance(tx, employee.id);
    const running = open?.breaks.find((b) => !b.end_at);
    if (!running) throw conflict('You are not on a break.');
    await tx.hrBreak.update({ where: { id: running.id }, data: { end_at: new Date() } });
    const breaks = await tx.hrBreak.findMany({ where: { attendance_id: open.id } });
    const row = await tx.hrAttendance.update({ where: { id: open.id }, data: { break_seconds: calc.breakSeconds(breaks, new Date(open.check_in).getTime(), Date.now()) }, include: WITH_BREAKS });
    return presentAttendance(row);
  });
}

/** What the punch screen shows. */
async function todayOf(employee) {
  const settings = await getSettings();
  const day = today();
  const [open, own, shift, remote, holiday] = await Promise.all([
    openAttendance(crm, employee.id),
    crm.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day } }, include: WITH_BREAKS }),
    shiftFor(crm, employee.id, day, settings),
    remoteOn(crm, employee.id, day),
    crm.hrHoliday.findFirst({ where: { day } }),
  ]);
  const row = open || own;
  return {
    day, attendance: presentAttendance(row), on_break: Boolean(row?.breaks.some((b) => !b.end_at)),
    shift: { name: shift.name, start_time: shift.start_time, end_time: shift.end_time, grace_minutes: shift.grace_minutes, working_days: shift.working_days },
    fence: settings.attendance.geofence && !remote && employee.hrProfile?.work_mode !== 'REMOTE' ? fenceOf(employee, settings) : null, is_remote: Boolean(remote) || employee.hrProfile?.work_mode === 'REMOTE', holiday: holiday ? { id: holiday.id, name: holiday.name, day: holiday.day, type: holiday.type, description: holiday.description ?? null } : null,
  };
}

// Overtime --------------------------------------------------------------------------------------

/** Keeps the overtime of a day in step with its punches. What HR decided on is never changed. */
async function syncOvertime(tx, attendanceId, settings, remarks) {
  const row = await tx.hrAttendance.findUnique({ where: { id: attendanceId }, include: { ...WITH_BREAKS, overtime: true } });
  if (row.overtime && row.overtime.status !== 'PENDING') return row.overtime;
  const shift = await shiftFor(tx, row.employee_id, row.day, settings);
  const minutes = calc.overtimeOf({ day: row.day, checkIn: row.check_in, checkOut: row.check_out, breaks: row.breaks, shift });
  if (!minutes.total) {
    if (row.overtime) await tx.hrOvertime.delete({ where: { id: row.overtime.id } });
    return null;
  }
  const data = { scheduled_start: shift.start_time, scheduled_end: shift.end_time, before_minutes: minutes.before, after_minutes: minutes.after, total_minutes: minutes.total, ...(remarks ? { remarks } : {}) };
  return tx.hrOvertime.upsert({ where: { attendance_id: row.id }, create: { employee_id: row.employee_id, attendance_id: row.id, day: row.day, ...data }, update: data });
}

// HR --------------------------------------------------------------------------------------------

const EDIT = {
  employee_id: f.int({ required: true, min: 1 }), day: dayField({ required: true }), check_in: f.string({ max: 5, nullable: true }), check_out: f.string({ max: 5, nullable: true }),
  status: f.oneOf(['PRESENT', 'HALF_DAY', 'ABSENT']), note: f.string({ required: true, max: 300, message: 'Please say why the attendance is changed.' }),
};
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Turns "10:00" and "19:00" into moments. An end before the start belongs to the next morning. */
function readTimes(day, checkIn, checkOut) {
  for (const time of [checkIn, checkOut]) if (time && !TIME.test(time)) throw badRequest('Times must look like 09:30.');
  if (checkOut && !checkIn) throw badRequest('Enter the time of arrival as well.');
  const from = checkIn ? momentOf(day, checkIn) : null;
  const to = checkOut ? momentOf(day, checkOut, checkOut <= checkIn ? 1 : 0) : null;
  if (from && from > new Date()) throw badRequest('The time of arrival is in the future.');
  if (to && to > new Date()) throw badRequest('The time of leaving is in the future.');
  return { from, to };
}

/** Writes a day by hand. Used by HR and by an approved correction. */
async function writeDay(tx, { employee, day, from, to, status, note, source }, settings) {
  if (day > today()) throw badRequest('Attendance cannot be entered for a day in the future.');
  await lockEmployee(tx, employee.id);
  await assertMonthOpen(tx, employee.id, day);
  const existing = await tx.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day } }, include: WITH_BREAKS });
  const shift = await shiftFor(tx, employee.id, day, settings);
  if (existing && to) await tx.hrBreak.updateMany({ where: { attendance_id: existing.id, end_at: null }, data: { end_at: to } });
  const seconds = calc.workedSeconds({ checkIn: from, checkOut: to, breaks: existing?.breaks });
  const data = {
    check_in: from, check_out: to, auto_closed: false, is_late: Boolean(from) && calc.isLate(from, day, shift), note, source, branch_id: employee.branchId,
    status: status || (from && to ? calc.statusAfter(seconds, settings.attendance) : from ? 'PRESENT' : 'ABSENT'),
  };
  const row = await tx.hrAttendance.upsert({ where: { employee_id_day: { employee_id: employee.id, day } }, create: { employee_id: employee.id, day, ...data }, update: data, include: WITH_BREAKS });
  await syncOvertime(tx, row.id, settings);
  return row;
}

/** A month whose payslip was approved is closed. */
async function assertMonthOpen(tx, employeeId, day) {
  const slip = await tx.hrPayslip.findUnique({ where: { employee_id_year_month: { employee_id: employeeId, year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) } }, select: { status: true } });
  if (slip) throw conflict(`The payslip of this month is already ${slip.status.toLowerCase()}. Open it again first.`);
}

async function editDay(user, body) {
  const input = parseFields(body, EDIT);
  const settings = await getSettings();
  const { from, to } = readTimes(input.day, input.check_in, input.check_out);
  return crmTransaction(async (tx) => {
    const employee = await tx.crmEmployee.findFirst({ where: { AND: [staffWhere(user), { id: input.employee_id }] } });
    if (!employee) throw notFound('Employee not found');
    if (employee.userId === user.id) throw badRequest('You cannot change your own attendance.');
    return { employee: toPerson(employee), attendance: presentAttendance(await writeDay(tx, { employee, day: input.day, from, to, status: input.status, note: input.note, source: 'HR' }, settings)) };
  });
}

/** Everybody on one day, also those who have not come. */
async function daily(user, query) {
  const day = query.day ? dayField().convert(query.day) : today();
  const settings = await getSettings();
  const where = { AND: [staffWhere(user, query), { status: ACTIVE }, { OR: [{ joiningDate: null }, { joiningDate: { lte: new Date(day) } }] }] };
  const [people, records, leaves, holiday, assignments] = await Promise.all([
    crm.crmEmployee.findMany({ where, select: PERSON, orderBy: [{ firstName: 'asc' }, { id: 'asc' }] }),
    crm.hrAttendance.findMany({ where: { day, employee: staffWhere(user, query) }, include: { ...WITH_BREAKS, overtime: { select: { total_minutes: true, status: true } } } }),
    crm.hrLeaveRequest.findMany({ where: { status: 'APPROVED', from_day: { lte: day }, to_day: { gte: day }, employee: staffWhere(user, query) }, select: { employee_id: true, type: true, half_day: true } }),
    crm.hrHoliday.findFirst({ where: { day } }),
    crm.hrShiftAssignment.findMany({ where: { from_day: { lte: day }, OR: [{ to_day: null }, { to_day: { gte: day } }], employee: staffWhere(user, query) }, include: { shift: true } }),
  ]);
  const recordOf = new Map(records.map((r) => [r.employee_id, r]));
  const leaveOf = new Map(leaves.map((l) => [l.employee_id, l]));
  const shiftsOf = Map.groupBy(assignments, (a) => a.employee_id);
  const fallback = defaultShiftOf(settings);
  const all = people.map((person) => {
    const record = recordOf.get(person.id);
    const shift = calc.shiftOn(shiftsOf.get(person.id), day, fallback);
    const [result] = calc.classifyMonth({
      year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)), today: today(), records: record ? [record] : [], holidays: holiday ? [holiday] : [], defaultShift: shift,
      leaves: leaveOf.has(person.id) ? [{ ...leaveOf.get(person.id), status: 'APPROVED', from_day: day, to_day: day }] : [], paidLeaveCap: 31,
    }).days.filter((d) => d.day === day);
    return { employee: toPerson(person), status: result.status, leave_type: result.leave_type || null, shift: { name: shift.name, start_time: shift.start_time, end_time: shift.end_time }, overtime: record?.overtime || null, attendance: presentAttendance(record) };
  });
  const breakOf = (r) => (r.attendance && !r.attendance.check_out ? r.attendance.breaks.find((b) => !b.end_at) : null);
  const is = { present: (r) => ['PRESENT', 'HALF_DAY', 'HOLIDAY_WORKED', 'WEEKLY_OFF_WORKED', 'HALF_DAY_LEAVE'].includes(r.status) && r.attendance, late: (r) => r.attendance?.is_late, leave: (r) => /LEAVE/.test(r.status), absent: (r) => ['ABSENT', 'UPCOMING'].includes(r.status), working: (r) => r.attendance?.check_in && !r.attendance.check_out, off: (r) => ['HOLIDAY', 'WEEKLY_OFF'].includes(r.status), remote: (r) => r.attendance?.is_remote, on_break: (r) => Boolean(breakOf(r)) };
  const breaks = Object.fromEntries(BREAK_TYPES.map((type) => [type, all.filter((r) => breakOf(r)?.type === type).length]));
  const counts = { total: all.length, ...Object.fromEntries(Object.entries(is).map(([key, test]) => [key, all.filter(test).length])) };
  const wanted = is[String(query.status || '').toLowerCase()];
  const rows = wanted ? all.filter(wanted) : all;
  const paging = parsePage(query);
  const stores = [...Map.groupBy(all, (r) => r.employee.branch_name || 'No store')].map(([name, group]) => ({ name, total: group.length, ...Object.fromEntries(['present', 'absent', 'late', 'leave', 'on_break'].map((key) => [key, group.filter(is[key]).length])) }));
  return { day, holiday: holiday?.name || null, counts, breaks, stores, items: rows.slice(paging.skip, paging.skip + paging.take), ...pageMeta(paging, rows.length) };
}

/**
 * The classified month of many people with a fixed number of queries.
 * Payroll, the register, the calendar and the reports all read from here, so they always agree.
 */
async function loadMonths(tx, employees, { year, month }) {
  const { from, to } = monthRange(year, month);
  const ids = employees.map((e) => e.id);
  const mine = { employee_id: { in: ids } };
  const [settings, records, leaves, holidays, assignments] = await Promise.all([
    getSettings(tx),
    tx.hrAttendance.findMany({ where: { ...mine, day: { gte: from, lte: to } } }),
    tx.hrLeaveRequest.findMany({ where: { ...mine, status: 'APPROVED', from_day: { lte: to }, to_day: { gte: from } } }),
    tx.hrHoliday.findMany({ where: { day: { gte: from, lte: to } } }),
    tx.hrShiftAssignment.findMany({ where: { ...mine, from_day: { lte: to }, OR: [{ to_day: null }, { to_day: { gte: from } }] }, include: { shift: true } }),
  ]);
  const group = (rows) => Map.groupBy(rows, (row) => row.employee_id);
  const [recordsOf, leavesOf, assignmentsOf] = [group(records), group(leaves), group(assignments)];
  return new Map(employees.map((e) => [e.id, calc.classifyMonth({
    year, month, today: today(), joiningDay: e.joiningDate ? e.joiningDate.toISOString().slice(0, 10) : null, records: recordsOf.get(e.id), leaves: leavesOf.get(e.id), holidays, assignments: assignmentsOf.get(e.id),
    defaultShift: defaultShiftOf(settings), paidLeaveCap: settings.leave.paid_days_per_month,
  })]));
}

async function monthOf(employee, period) {
  return (await loadMonths(crm, [employee], period)).get(employee.id);
}

/** One line per person with a letter for each day. */
async function register(user, query, period) {
  const where = { AND: [staffWhere(user, query), { status: ACTIVE }] };
  const paging = parsePage(query, 25, 500);
  const [people, total] = await Promise.all([
    crm.crmEmployee.findMany({ where, select: { ...PERSON, joiningDate: true }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where }),
  ]);
  const months = await loadMonths(crm, people, period);
  return { ...period, items: people.map((person) => ({ employee: toPerson(person), totals: months.get(person.id).totals, days: months.get(person.id).days.map(({ day, status, is_late, is_remote, check_in, check_out }) => ({ day, status, is_late, is_remote, check_in, check_out })) })), ...pageMeta(paging, total) };
}

// Corrections -----------------------------------------------------------------------------------

const CORRECTION = { day: dayField({ required: true }), check_in: f.string({ max: 5, nullable: true }), check_out: f.string({ max: 5, nullable: true }), status: f.oneOf(['PRESENT', 'HALF_DAY']), proof_file_id: f.string({ max: 40, nullable: true }), reason: f.string({ required: true, min: 5, max: 500, message: 'Please describe what is wrong.' }) };

async function requestCorrection(employee, body) {
  const input = parseFields(body, CORRECTION);
  if (input.day > today()) throw badRequest('You can only correct a day that has passed.');
  if (input.day < addDays(today(), -62)) throw badRequest('Only the last two months can be corrected. Please talk to HR.');
  if (!input.check_in && !input.status) throw badRequest('Enter the right times or the right status.');
  const { from, to } = readTimes(input.day, input.check_in, input.check_out);
  const proof = await assertOwnFile(input.proof_file_id, employee.id);
  await assertMonthOpen(crm, employee.id, input.day);
  if (await crm.hrAttendanceCorrection.findFirst({ where: { employee_id: employee.id, day: input.day, status: 'PENDING' } })) throw conflict('You already asked for a correction of this day.');
  const current = await crm.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day: input.day } } });
  return crm.hrAttendanceCorrection.create({
    data: { employee_id: employee.id, day: input.day, requested_check_in: from, requested_check_out: to, requested_status: input.status ?? null, reason: input.reason, proof_file_id: proof, original: current ? { check_in: current.check_in, check_out: current.check_out, status: current.status } : undefined },
  });
}

async function applyCorrection(tx, request) {
  const employee = await tx.crmEmployee.findUnique({ where: { id: request.employee_id } });
  const current = await tx.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day: request.day } } });
  return writeDay(tx, {
    employee, day: request.day, from: request.requested_check_in || current?.check_in || null, to: request.requested_check_out || current?.check_out || null, status: request.requested_status, note: request.reason, source: 'CORRECTION',
  }, await getSettings(tx));
}

// Location --------------------------------------------------------------------------------------

const LATE_MS = 5 * 60000;
/**
 * The position is only kept while the person is punched in. at is when it was measured: a phone without
 * a network sends its points later, and those add to the way of the day but are not where somebody is now.
 */
async function saveLocation(employee, body, { at = new Date() } = {}) {
  const point = parseFields(body, { ...POINT, lat: { ...POINT.lat, required: true }, lng: { ...POINT.lng, required: true } });
  const open = await openAttendance(crm, employee.id);
  if (!open) return { tracking: false };
  const settings = await getSettings();
  const fence = fenceOf(employee, settings);
  const distance = fence ? calc.distanceMetres(point, fence) : null;
  const outside = Boolean(fence && !open.is_remote && distance > fence.radius);
  const isOld = Date.now() - at.getTime() > LATE_MS;
  if (at.getTime() - Date.now() > LATE_MS || (isOld && at < open.check_in)) return { tracking: true, distance, outside };
  const data = { lat: point.lat, lng: point.lng, accuracy_m: point.accuracy ?? null, battery: point.battery ?? null, distance_m: distance, is_outside: outside, at };
  await crm.$transaction([
    ...(isOld ? [] : [crm.hrLiveLocation.upsert({ where: { employee_id: employee.id }, create: { employee_id: employee.id, ...data }, update: data })]),
    crm.hrLocationPoint.create({ data: { employee_id: employee.id, day: open.day, lat: point.lat, lng: point.lng, is_outside: outside, at } }),
  ]);
  return { tracking: true, distance, outside };
}

async function live(user, query) {
  const rows = await crm.hrLiveLocation.findMany({
    where: { at: { gte: new Date(Date.now() - 24 * 3600000) }, employee: { ...staffWhere(user, query), hrAttendance: { some: { check_in: { not: null }, check_out: null, day: { gte: addDays(today(), -1) } } } } },
    include: { employee: { select: PERSON } }, orderBy: { at: 'desc' },
  });
  return rows.map(({ employee, ...row }) => ({ ...row, employee: toPerson(employee) }));
}

/** Points nearer than 15 m are the inaccuracy of the phone and not a way that somebody walked. */
function wayOf(points) {
  let last = null;
  let metres = 0;
  for (const point of points) {
    const step = last ? calc.distanceMetres(last, point) : 0;
    if (!last || step >= 15) {
      metres += step;
      last = point;
    }
  }
  return metres;
}

async function way(employeeId, day) {
  const points = await crm.hrLocationPoint.findMany({ where: { employee_id: employeeId, day }, orderBy: { at: 'asc' }, select: { lat: true, lng: true, is_outside: true, at: true }, take: 2000 });
  return { day, metres: wayOf(points), points };
}

async function distances(employeeId, { from, to }) {
  const points = await crm.hrLocationPoint.findMany({ where: { employee_id: employeeId, day: { gte: from, lte: to } }, orderBy: { at: 'asc' }, select: { day: true, lat: true, lng: true }, take: 50000 });
  return [...Map.groupBy(points, (p) => p.day)].map(([day, rows]) => ({ day, metres: wayOf(rows), points: rows.length })).reverse();
}

// Work in the background ------------------------------------------------------------------------

/** Closes what nobody punched out of. Night shifts get until noon of the next day. */
async function closeForgotten() {
  const settings = await getSettings();
  const latest = dayOf(Date.now() - 12 * 3600000);
  const rows = await crm.hrAttendance.findMany({ where: { check_in: { not: null }, check_out: null, day: { lt: latest } }, take: 200 });
  for (const row of rows) await crmTransaction((tx) => closeAttendance(tx, row, { settings, at: null })).catch((err) => { if (err.statusCode !== 409) throw err; });
  return rows.length;
}

/** The way of a day is kept for 60 days. */
const forgetOldWays = () => crmPool.query('DELETE FROM "HrLocationPoint" WHERE day < $1', [addDays(today(), -60)]);

module.exports = {
  BREAK_TYPES, today, nameOf, punchIn, punchOut, startBreak, endBreak, todayOf, presentAttendance, daily, editDay, loadMonths, monthOf, register, requestCorrection, applyCorrection, assertMonthOpen, syncOvertime,
  saveLocation, live, way, distances, closeForgotten, forgetOldWays, idOf, assertPeriod, shiftFor, fenceOf, remoteOn,
};
