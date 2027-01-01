/** Punches, breaks, overtime, corrections and attendance reports. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { sendCsv } = require('../../common/http/csv');
const { badRequest, conflict, forbidden, notFound } = require('../../common/http/errors');
const { f, parseFields, idOf } = require('../../common/validators/fields');
const { hasCrmPermission } = require('../crm/middleware/crmAuth');
const attendance = require('../hr/attendance/attendance.service');
const { decide } = require('../hr/decisions');
const { tellHr } = require('../hr/me/me.service');
const { overtimeRateOf } = require('../hr/payroll/payroll.calc');
const { ACTIVE, can, nameOf, staffWhere } = require('../hr/shared/access');
const { addDays, assertPeriod, daysBetween, isDay, monthRange, weekdayOf } = require('../hr/shared/day');
const { defaultShiftOf, getSettings } = require('../hr/shared/settings');
const { structureOf } = require('../hr/staff/staff.service');
const { WITH_BREAKS, presentDay, presentBreak, daysOf, todayOf, presentCorrection, COLUMNS, dayRows, figuresOf, scheduleOf } = require('./attendance.service');
const { sendPdf } = require('./pdf');
const { changes, dayFrom, iso, keepFile, listOf, mine, pageOf, pagination, periodOfMonth, reasonOf, signedIn, tokenInAddress } = require('./shared');

const router = express.Router();
const WITH_BRANCH = { branch: true };

// Punches ---------------------------------------------------------------------------------------

/** The app sends 0, 0 when the phone gave no position. */
const pointOf = ({ latitude, longitude, notes } = {}) => ({ ...(Number(latitude) || Number(longitude) ? { lat: latitude, lng: longitude } : {}), note: String(notes || '').slice(0, 300) || undefined });
const own = (employee) => ({ employee_id: employee.id });
const recordOf = (id) => crm.hrAttendance.findUnique({ where: { id }, include: WITH_BREAKS });

for (const [path, act, message] of [['punch-in', attendance.punchIn, 'Punched in successfully.'], ['punch-out', attendance.punchOut, 'Punched out successfully.']]) {
  router.post(`/mobile/attendance/${path}`, ...mine('attendance'), changes, handle(async (req, res) => {
    const { id } = await act(req.employee, pointOf(req.body));
    const row = await recordOf(id);
    const status = row.status === 'PRESENT' && row.is_late ? 'LATE' : row.status;
    return res.json({ success: true, message, data: { ...presentDay(req.employee, { day: row.day, status }, row), timezone: 'Asia/Kolkata', timestampSource: 'server' } });
  }));
}
router.get('/mobile/attendance/today', ...mine('attendance'), handle(async (req, res) => res.json({ success: true, data: await todayOf(req.employee) })));

/** A whole month, as the app counts its days. Without a month it is the last days, page by page. */
router.get('/mobile/attendance/history', ...mine('attendance'), handle(async (req, res) => {
  const { employee, query } = req;
  const now = attendance.today();
  const month = query.month ? periodOfMonth(query) : null;
  const joined = employee.joiningDate?.toISOString().slice(0, 10);
  const first = joined && joined > addDays(now, -366) ? joined : addDays(now, -366);
  const from = month ? month.from : first;
  const to = month && month.to < now ? month.to : now;
  const total = Math.max(0, daysBetween(from, to));
  const paging = month ? { limit: 31, offset: 0 } : pageOf(query);
  const last = addDays(to, -paging.offset);
  const begin = addDays(last, 1 - paging.limit);
  const days = last < from ? [] : (await daysOf([employee], { from: begin < from ? from : begin, to: last })).get(employee.id);
  const attendances = days.filter((day) => day.kind !== 'NOT_JOINED').map(({ kind, ...day }) => day);
  return res.json({ success: true, data: { attendances, pagination: pagination(paging, total) } });
}));

router.get('/mobile/attendance/schedule/monthly', ...mine(), handle(async (req, res) => {
  const { employee } = req;
  const { year, month, from, to } = periodOfMonth(req.query);
  const [settings, assignments, holidays] = await Promise.all([
    getSettings(), crm.hrShiftAssignment.findMany({ where: { ...own(employee), from_day: { lte: to }, OR: [{ to_day: null }, { to_day: { gte: from } }] }, include: { shift: true } }),
    crm.hrHoliday.findMany({ where: { day: { gte: from, lte: to } } }),
  ]);
  const schedule = scheduleOf({ from, to, assignments, fallback: defaultShiftOf(settings), holidays, employee });
  return res.json({ success: true, data: { month, year, employee: { id: employee.id, employeeCode: employee.employeeCode, name: nameOf(employee), designation: employee.designation }, schedule } });
}));

// Breaks ----------------------------------------------------------------------------------------

const startBreak = [...mine('attendance'), changes, handle(async (req, res) => {
  const { breaks, day } = await attendance.startBreak(req.employee, { type: String(req.body?.type || 'LUNCH').toUpperCase() });
  const row = presentBreak(req.employee.id, day)(breaks.at(-1));
  return res.json({ success: true, message: 'Break started successfully.', data: { ...row, breakStartTime: row.startAt, status: 'ON_BREAK' } });
})];
const endBreak = [...mine('attendance'), changes, handle(async (req, res) => {
  const { breaks, day, break_seconds: total } = await attendance.endBreak(req.employee);
  const row = presentBreak(req.employee.id, day)(breaks.at(-1));
  const seconds = Math.floor((new Date(row.endAt) - new Date(row.startAt)) / 1000);
  return res.json({ success: true, message: 'Break ended successfully.', data: { ...row, durationSeconds: seconds, breakEndTime: row.endAt, breakDuration: { minutes: Math.floor(seconds / 60), seconds }, totalBreakTimeToday: total, status: 'ACTIVE' } });
})];
router.post('/breaks/start', ...startBreak);
router.post('/mobile/attendance/break/start', ...startBreak);
router.post('/breaks/end', ...endBreak);
router.post('/mobile/attendance/break/end', ...endBreak);
router.get('/breaks/today', ...mine('attendance'), handle(async (req, res) => {
  const { breakRecords: breaks } = await todayOf(req.employee);
  return res.json({ success: true, breaks, activeBreak: breaks.find((b) => !b.endAt) || null });
}));

// Overtime --------------------------------------------------------------------------------------

const presentOvertime = (rate) => (row) => ({
  id: row.id, employeeId: row.employee_id, attendanceId: row.attendance_id, shiftId: null, overtimeDate: row.day, scheduledStartTime: row.scheduled_start, scheduledEndTime: row.scheduled_end, actualCheckIn: iso(row.attendance?.check_in), actualCheckOut: iso(row.attendance?.check_out),
  beforeShiftMinutes: row.before_minutes, afterShiftMinutes: row.after_minutes, totalOvertimeMinutes: row.total_minutes, approvalStatus: row.status, approvedBy: row.status === 'APPROVED' ? row.reviewed_by_id : null, approvedAt: iso(row.reviewed_at), rejectionReason: row.status === 'REJECTED' ? row.review_note : null,
  remarks: row.remarks, hourlyRate: rate, payableAmount: Math.round((row.total_minutes / 60) * rate * 100) / 100, shift: null,
});
const rateOf = async ({ id }) => overtimeRateOf(structureOf(await crm.crmEmployee.findUnique({ where: { id }, include: { hrSalary: true } })));
const WITH_TIMES = { attendance: { select: { check_in: true, check_out: true } } };

router.get('/mobile/overtime/today', ...mine('overtime'), handle(async (req, res) => {
  const { employee, query } = req;
  const day = isDay(query.date) ? String(query.date) : attendance.today();
  const [row, shift] = await Promise.all([
    crm.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day } }, include: { overtime: true } }), getSettings().then((settings) => attendance.shiftFor(crm, employee.id, day, settings)),
  ]);
  const overtime = row?.overtime;
  return res.json({
    success: true,
    data: {
      date: day, hasAttendance: Boolean(row), attendanceId: row?.id ?? null, scheduledShift: { name: shift.name, startTime: shift.start_time, endTime: shift.end_time }, scheduledStartTime: shift.start_time, scheduledEndTime: shift.end_time, actualCheckIn: iso(row?.check_in), actualCheckOut: iso(row?.check_out),
      beforeShiftMinutes: overtime?.before_minutes ?? 0, afterShiftMinutes: overtime?.after_minutes ?? 0, totalOvertimeMinutes: overtime?.total_minutes ?? 0, approvalStatus: overtime?.status ?? 'NONE', rejectionReason: overtime?.status === 'REJECTED' ? overtime.review_note : null, remarks: overtime?.remarks ?? null,
    },
  });
}));

const hours = (minutes) => Math.round((minutes / 60) * 100) / 100;
router.get('/mobile/overtime/summary', ...mine('overtime'), handle(async (req, res) => {
  const { year, month, from, to } = periodOfMonth(req.query);
  const [sums, rate] = await Promise.all([
    crm.hrOvertime.groupBy({ by: ['status'], where: { ...own(req.employee), day: { gte: from, lte: to } }, _sum: { total_minutes: true, before_minutes: true, after_minutes: true }, _count: { _all: true } }), rateOf(req.employee),
  ]);
  const of = (key, status) => sums.filter((row) => !status || row.status === status).reduce((sum, row) => sum + (row._sum[key] || 0), 0);
  const [total, approved, pending, rejected] = [undefined, 'APPROVED', 'PENDING', 'REJECTED'].map((status) => of('total_minutes', status));
  const count = sums.reduce((sum, row) => sum + row._count._all, 0);
  return res.json({
    success: true,
    data: {
      month: from.slice(0, 7), year, monthNumber: month, totalMinutes: total, totalHours: hours(total), totalOvertimeMinutes: total, totalOvertimeHours: hours(total), approvedMinutes: approved, approvedHours: hours(approved), pendingMinutes: pending, pendingHours: hours(pending),
      rejectedMinutes: rejected, rejectedHours: hours(rejected), beforeShiftMinutes: of('before_minutes'), afterShiftMinutes: of('after_minutes'), estimatedEarnings: Math.round(hours(approved) * rate * 100) / 100, count, recordCount: count,
    },
  });
}));
router.get('/mobile/overtime/history', ...mine('overtime'), handle(async (req, res) => {
  const { query } = req;
  const period = query.month ? periodOfMonth(query) : null;
  const status = String(query.status || 'ALL').toUpperCase();
  const where = { ...own(req.employee), ...(period ? { day: { gte: period.from, lte: period.to } } : {}), ...(status === 'ALL' ? {} : { status }) };
  const [{ rows, total, pagination: page }, rate] = await Promise.all([listOf('hrOvertime', query, { where, include: WITH_TIMES, orderBy: [{ day: 'desc' }, { id: 'desc' }] }), rateOf(req.employee)]);
  const records = rows.map(presentOvertime(rate));
  return res.json({ success: true, data: { items: records, records, totalCount: total, total, page: page.page, limit: page.limit, totalPages: page.totalPages, pagination: page } });
}));
/** Overtime is measured from the punches, so the request only adds what it was for. */
router.post('/mobile/overtime/request', ...mine('overtime'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const day = dayFrom(body.date);
  if (!isDay(day)) throw badRequest('Date is required');
  const { reason } = parseFields(body, { reason: f.string({ required: true, max: 500, message: 'Reason/justification is required' }) });
  const row = await crm.hrAttendance.findUnique({ where: { employee_id_day: { employee_id: employee.id, day } } });
  if (!row?.check_in) throw badRequest('You have no punch on this day. Please ask for an attendance correction first.');
  if (!row.check_out) throw badRequest('Please punch out first. The overtime is then counted from your punches.');
  const overtime = await attendance.syncOvertime(crm, row.id, await getSettings(), reason);
  if (!overtime) throw badRequest('Your punches of this day show no work outside your shift. If they are wrong, please ask for an attendance correction.');
  if (overtime.status !== 'PENDING') throw conflict(`HR already decided on this overtime: ${overtime.status.toLowerCase()}.`);
  await tellHr(employee, 'attendance', 'Overtime', `${overtime.total_minutes} minutes on ${day}`);
  return res.status(201).json({ success: true, message: `Your request for ${overtime.total_minutes} minutes, as your punches show, waits for HR.`, data: presentOvertime(await rateOf(employee))({ ...overtime, attendance: row }) });
}));

// Corrections -----------------------------------------------------------------------------------

async function askForCorrection(req, day) {
  const { employee, body = {} } = req;
  if (!isDay(day)) throw badRequest('Please choose the day.');
  const wanted = String(body.requestedStatus || '').toUpperCase();
  if (!['PRESENT', 'LATE', 'HALF_DAY'].includes(wanted)) throw badRequest('Choose Present, Half Day or Late.');
  const reason = reasonOf(body.reason, 'Correction');
  if (!reason) throw badRequest('Please describe what is wrong.');
  // A link is the paper of an earlier request, which stays with that request.
  const isFile = /^data:/.test(String(body.supportingDoc || ''));
  const proof = isFile ? await keepFile(body.supportingDoc, { employee, userId: req.crmUser.id, name: `correction-${day}` }) : undefined;
  // Coming late is a day at work and is paid as one.
  const row = await attendance.requestCorrection(employee, { day, status: wanted === 'HALF_DAY' ? 'HALF_DAY' : 'PRESENT', reason: wanted === 'LATE' ? `Came late. ${reason}`.slice(0, 500) : reason, proof_file_id: proof }).catch(async (err) => {
    if (proof) await crm.hrFile.deleteMany({ where: { id: proof } });
    throw err;
  });
  await tellHr(employee, 'attendance', 'Attendance correction', day);
  return presentCorrection(req, { ...row, employee });
}
router.post('/mobile/attendance/correction-request', ...mine('attendance'), changes, handle(async (req, res) => {
  const request = await askForCorrection(req, dayFrom(req.body?.attendanceDate));
  return res.json({ success: true, message: 'Attendance correction request submitted successfully.', requestId: request.id, request });
}));
router.post('/mobile/attendance/correction-request/resubmit/:id', ...mine('attendance'), changes, handle(async (req, res) => {
  const old = await crm.hrAttendanceCorrection.findFirst({ where: { id: idOf(req.params.id), ...own(req.employee) } });
  if (!old) throw notFound('Correction not found');
  if (old.status !== 'REJECTED') throw badRequest('Only a rejected correction can be sent again.');
  const request = await askForCorrection(req, old.day);
  return res.json({ success: true, message: 'Correction request resubmitted successfully.', requestId: request.id, request, data: request });
}));
/** The page counts the requests of each kind and never asks for more, so it gets up to 100. */
router.get('/mobile/attendance/my-corrections', ...mine('attendance'), handle(async (req, res) => {
  const status = String(req.query.status || 'ALL').toUpperCase();
  const { rows, pagination: page } = await listOf('hrAttendanceCorrection', req.query, { where: { ...own(req.employee), ...(status === 'ALL' ? {} : { status }) }, orderBy: { id: 'desc' }, limit: 100 });
  const requests = rows.map((row) => presentCorrection(req, { ...row, employee: req.employee }));
  return res.json({ success: true, data: requests, requests, pagination: page });
}));

const correctionsWhere = ({ crmUser, query }) => {
  const status = String(query.status || 'ALL').toUpperCase();
  const [from, to] = [dayFrom(query.from), dayFrom(query.to)];
  return { employee: { ...staffWhere(crmUser), ...(query.employeeId ? { employeeCode: String(query.employeeId) } : {}) }, ...(status === 'ALL' ? {} : { status }), ...(from || to ? { day: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) };
};
const WITH_PERSON = { employee: { include: WITH_BRANCH } };
router.get('/hr/attendance/correction-requests', signedIn, can('attendance'), handle(async (req, res) => {
  const { rows, pagination: page } = await listOf('hrAttendanceCorrection', req.query, { where: correctionsWhere(req), include: WITH_PERSON, orderBy: { id: 'desc' }, limit: 100 });
  const data = rows.map((row) => presentCorrection(req, row));
  return res.json({ success: true, data, requests: data, pagination: page });
}));
router.get('/hr/attendance/correction-requests/export', tokenInAddress, signedIn, can('attendance'), handle(async (req, res) => {
  const rows = await crm.hrAttendanceCorrection.findMany({ where: correctionsWhere(req), include: WITH_PERSON, orderBy: { id: 'desc' }, take: 10000 });
  return sendCsv(res, 'attendance-corrections', [
    ['ID', (r) => r.id], ['Employee code', (r) => r.employeeId], ['Employee', (r) => r.employeeName], ['Designation', (r) => r.designation], ['Store', (r) => r.branch], ['Date', (r) => r.date.slice(0, 10)], ['Current status', (r) => r.currentStatus], ['Requested status', (r) => r.requestedStatus],
    ['Reason', (r) => r.reason], ['Status', (r) => r.status], ['Applied on', (r) => r.appliedOn], ['Reviewed by', (r) => r.reviewedBy], ['Review note', (r) => r.reviewNote],
  ], rows.map((row) => presentCorrection(req, row)));
}));
const DECISION = { status: f.oneOf(['APPROVED', 'REJECTED'], { required: true, message: 'status must be APPROVED or REJECTED' }), reviewNote: f.string({ max: 500 }) };
const decision = (body) => {
  const { status, reviewNote } = parseFields(body, DECISION);
  // The old app lets HR reject without a reason, but the person should see one.
  return { decision: status, note: reviewNote || (status === 'REJECTED' ? 'Rejected by HR' : undefined) };
};
router.post('/hr/attendance/correction-requests/bulk-review', signedIn, can('attendance', 'canEdit'), handle(async (req, res) => {
  const body = decision(req.body);
  const ids = [...new Set(Array.isArray(req.body.ids) ? req.body.ids.map(String) : [])];
  if (!ids.length || ids.length > 100) throw badRequest('Choose between 1 and 100 requests.');
  const results = [];
  for (const id of ids) {
    results.push(await decide(req, 'correction', id, body).then(() => ({ id, status: body.decision }), (err) => {
      if (!err.statusCode || err.statusCode >= 500) throw err;
      return { id, status: 'FAILED', reason: err.message };
    }));
  }
  const failed = results.filter((row) => row.status === 'FAILED');
  const done = ids.length - failed.length;
  if (!done) throw badRequest(failed[0].reason);
  return res.json({ success: true, processedCount: done, approvedCount: body.decision === 'APPROVED' ? done : 0, failedCount: failed.length, results, message: `${done} done.${failed.length ? ` ${failed.length} could not be processed.` : ''}` });
}));
router.patch('/hr/attendance/correction-requests/:id', signedIn, can('attendance', 'canEdit'), handle(async (req, res) => {
  const { id } = await decide(req, 'correction', req.params.id, decision(req.body));
  const row = await crm.hrAttendanceCorrection.findUnique({ where: { id }, include: WITH_PERSON });
  return res.json({ success: true, message: `Correction request ${row.status.toLowerCase()} successfully`, request: presentCorrection(req, row) });
}));

// Lists and reports of HR -----------------------------------------------------------------------

/** The people a request is about. Who has no rights in HR gets only the own days. */
async function peopleOf(req) {
  const { crmUser, query } = req;
  if (!hasCrmPermission(crmUser, 'hr_attendance', 'canView')) {
    const me = await crm.crmEmployee.findUnique({ where: { userId: crmUser.id }, select: { id: true } });
    if (!me) throw forbidden('Access denied. You do not have permission to view attendance data.');
    return { id: me.id };
  }
  const department = Number(query.departmentId) ? await crm.hrDepartment.findUnique({ where: { id: Number(query.departmentId) } }) : null;
  return { AND: [staffWhere(crmUser, { employee_id: query.employeeId, branch_id: query.officeId, department: department?.name, search: query.search }), { status: ACTIVE }] };
}
const PEOPLE = { include: WITH_BRANCH, orderBy: [{ firstName: 'asc' }, { id: 'asc' }] };

/** One row for each person and day. A page only reads the people who are on it. */
router.get('/mobile/attendance/all', signedIn, handle(async (req, res) => {
  const now = attendance.today();
  const first = dayFrom(req.query.from) || dayFrom(req.query.to) || now;
  const until = dayFrom(req.query.to) || now;
  if (!isDay(first) || !isDay(until)) throw badRequest('Dates must look like YYYY-MM-DD.');
  assertPeriod(first, until);
  const to = until > now ? now : until;
  const days = Math.max(0, daysBetween(first, to));
  const where = await peopleOf(req);
  const paging = pageOf(req.query, { limit: 50 });
  const total = days * (await crm.crmEmployee.count({ where }));
  let records = [];
  if (paging.offset < total) {
    const skip = Math.floor(paging.offset / days);
    const people = await crm.crmEmployee.findMany({ where, ...PEOPLE, skip, take: Math.ceil((paging.offset + paging.limit) / days) - skip });
    const byPerson = await daysOf(people, { from: first, to });
    const start = paging.offset - skip * days;
    records = people.flatMap((e) => byPerson.get(e.id).map(({ kind, ...day }) => ({
      ...day, employee: { id: e.id, employeeCode: e.employeeCode, firstName: e.firstName, lastName: e.lastName, designation: e.designation, department: e.department ? { id: null, name: e.department } : null, email: e.email, phone: e.mobileNumber },
    }))).slice(start, start + paging.limit);
  }
  const page = pagination(paging, total);
  return res.json({ success: true, from: first, to, page: page.page, limit: paging.limit, total, records, data: records, attendances: records, pagination: page });
}));

/** How many came on each of the last seven days. */
router.get('/hr/attendance-trend', signedIn, can('attendance'), handle(async (req, res) => {
  const to = attendance.today();
  const from = addDays(to, -6);
  const people = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(req.crmUser), { status: ACTIVE }] }, select: { id: true, joiningDate: true } });
  const months = [...new Set([from.slice(0, 7), to.slice(0, 7)])];
  const loaded = await Promise.all(months.map((text) => attendance.loadMonths(crm, people, { year: Number(text.slice(0, 4)), month: Number(text.slice(5)) })));
  const days = new Map(Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((day) => [day, { date: day, day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekdayOf(day) % 7], present: 0, absent: 0, late: 0, onLeave: 0 }]));
  for (const month of loaded) {
    for (const { days: all } of month.values()) {
      for (const { day, status, is_late: late } of all) {
        const row = days.get(day);
        if (!row) continue;
        if (/^PRESENT$|^HALF_DAY$|_WORKED$/.test(status)) row[late ? 'late' : 'present'] += 1;
        else if (/LEAVE/.test(status)) row.onLeave += 1;
        else if (status === 'ABSENT' || status === 'UPCOMING') row.absent += 1;
      }
    }
  }
  return res.json({ success: true, data: [...days.values()] });
}));

const untilNow = ({ from, to }) => ({ from, to: to > attendance.today() ? attendance.today() : to });
const monthName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const personLine = (e) => [e.employeeCode, e.designation, e.branch?.name].filter(Boolean).join('  |  ');

router.get('/mobile/attendance/my-report/download', tokenInAddress, ...mine('attendance'), handle(async (req, res) => {
  const { employee } = req;
  const { year, month } = periodOfMonth(req.query);
  const period = untilNow(monthRange(year, month));
  const days = period.to < period.from ? [] : (await daysOf([employee], period)).get(employee.id);
  return sendPdf(res, `attendance-${employee.employeeCode}-${period.from.slice(0, 7)}`, { title: nameOf(employee), lines: [`Attendance of ${monthName(period.from)}`, personLine(employee)], sections: [{ figures: figuresOf(days) }, { heading: 'Day by day', columns: COLUMNS, rows: dayRows(days) }] });
}));
router.get('/mobile/attendance/report/download', tokenInAddress, signedIn, can('attendance'), handle(async (req, res) => {
  const { year, month } = periodOfMonth(req.query);
  const period = untilNow(monthRange(year, month));
  const people = await crm.crmEmployee.findMany({ where: await peopleOf(req), ...PEOPLE, take: 500 });
  const byPerson = period.to < period.from ? new Map(people.map((e) => [e.id, []])) : await daysOf(people, period);
  const summary = { heading: 'All people', columns: [['Employee', 2.4], ['Store', 2], ...figuresOf([]).map(([label]) => [label, 1, 'right'])], rows: people.map((e) => [`${nameOf(e)} (${e.employeeCode})`, e.branch?.name || '-', ...figuresOf(byPerson.get(e.id)).map(([, value]) => value)]) };
  return sendPdf(res, `hr-attendance-${period.from.slice(0, 7)}`, {
    title: 'HR attendance report', lines: [monthName(period.from), `${people.length} people`], landscape: true,
    sections: [...(people.length === 1 ? [] : [summary]), ...people.map((e) => ({ newPage: true, heading: nameOf(e), note: personLine(e), figures: figuresOf(byPerson.get(e.id)), columns: COLUMNS, rows: dayRows(byPerson.get(e.id)) }))],
  });
}));

module.exports = router;
