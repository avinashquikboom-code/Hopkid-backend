/** Attendance in the shapes of the old app. */
const { crm } = require('../../database');
const calc = require('../hr/attendance/attendance.calc');
const { loadMonths, today } = require('../hr/attendance/attendance.service');
const { eachDay, timeOf, weekdayOf } = require('../hr/shared/day');
const { nameOf } = require('../hr/shared/access');
const { iso, fileUrl, moment } = require('./shared');

const WITH_BREAKS = { breaks: { orderBy: { start_at: 'asc' } } };
const officeOf = ({ branch }) => branch && { id: branch.id, name: branch.name, address: branch.address || '' };

/** The word of the old app for a day of the month. */
function statusOf(day) {
  if (day.status === 'PRESENT') return day.is_late ? 'LATE' : 'PRESENT';
  if (day.status === 'PART_PAID_LEAVE') return 'PAID_LEAVE';
  if (day.status === 'HALF_DAY_LEAVE') return day.check_in ? 'HALF_DAY' : 'LEAVE';
  // Nobody is absent before the day is over, but the old app has no other word for it.
  return day.status === 'UPCOMING' ? 'ABSENT' : day.status;
}

const clock = (seconds) => ({ hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60), totalMinutes: Math.floor(seconds / 60) });
const presentBreak = (employeeId, day) => (row) => ({ id: row.id, employeeId, attendanceId: row.attendance_id, type: row.type, startAt: iso(row.start_at), endAt: iso(row.end_at), date: day });

/** One day of a person. record is the attendance with its breaks, or nothing. */
function presentDay(employee, { day, status, note = null }, record) {
  const breaks = record?.breaks || [];
  const running = record?.check_out ? null : breaks.find((b) => !b.end_at);
  // The app counts the running break by itself.
  const rest = record?.check_out ? record.break_seconds : calc.breakSeconds(breaks.filter((b) => b.end_at), 0, Infinity);
  return {
    id: record?.id ?? `virt_${employee.id}_${day.replace(/-/g, '')}`, employeeId: employee.id, date: day, status,
    checkIn: iso(record?.check_in), checkInTime: iso(record?.check_in), checkOut: iso(record?.check_out), checkOutTime: iso(record?.check_out),
    isOnBreak: Boolean(running), breakStartTime: iso(running?.start_at), totalBreakSeconds: rest, breakTime: { minutes: Math.floor(rest / 60), seconds: rest }, breakRecords: breaks.map(presentBreak(employee.id, day)),
    workDuration: clock(calc.workedSeconds({ checkIn: record?.check_in, checkOut: record?.check_out, breaks })), notes: record?.note || note,
    location: record?.in_lat == null ? null : { latitude: record.in_lat, longitude: record.in_lng }, latitude: record?.in_lat ?? null, longitude: record?.in_lng ?? null, office: officeOf(employee),
  };
}

/** The days of some people from the newest to the oldest, also those without a punch: Map of id to [{ day, status, ... }]. */
async function daysOf(employees, { from, to }) {
  const months = [...new Set(eachDay(from, to).map((day) => day.slice(0, 7)))].map((text) => ({ year: Number(text.slice(0, 4)), month: Number(text.slice(5)) }));
  const [loaded, records] = await Promise.all([
    Promise.all(months.map((month) => loadMonths(crm, employees, month))),
    crm.hrAttendance.findMany({ where: { employee_id: { in: employees.map((e) => e.id) }, day: { gte: from, lte: to } }, include: WITH_BREAKS }),
  ]);
  const recordOf = new Map(records.map((r) => [`${r.employee_id} ${r.day}`, r]));
  return new Map(employees.map((employee) => [employee.id, loaded.flatMap((of) => of.get(employee.id).days)
    .filter(({ day }) => day >= from && day <= to)
    .map((day) => ({ ...presentDay(employee, { day: day.day, status: statusOf(day), note: day.label ? `Holiday: ${day.label}` : day.leave_type ? `Leave: ${day.leave_type}` : null }, recordOf.get(`${employee.id} ${day.day}`)), kind: day.status }))
    .reverse()]));
}

/** What the punch page shows. A night shift that is still open belongs to yesterday. */
async function todayOf(employee) {
  const day = today();
  const open = await crm.hrAttendance.findFirst({ where: { employee_id: employee.id, check_in: { not: null }, check_out: null, day: { lt: day } }, orderBy: { day: 'desc' }, include: WITH_BREAKS });
  const isNight = open && calc.shiftWindow(open.day, { start_time: '00:00', end_time: '00:00' }).end.getTime() + 12 * 3600000 > Date.now();
  const { kind, ...row } = isNight ? presentDay(employee, { day: open.day, status: open.is_late ? 'LATE' : 'PRESENT' }, open) : (await daysOf([employee], { from: day, to: day })).get(employee.id)[0];
  const working = Boolean(row.checkIn && !row.checkOut);
  return { ...row, id: String(row.id).startsWith('virt') ? null : row.id, canPunchIn: !row.checkIn, canPunchOut: working && !row.isOnBreak, canStartBreak: working && !row.isOnBreak, canEndBreak: row.isOnBreak };
}

// Corrections -----------------------------------------------------------------------------------

function presentCorrection(req, { employee, ...row }) {
  const day = moment(row.day);
  const branch = employee?.branch?.name || '';
  return {
    id: String(row.id), employeeId: employee?.employeeCode, attendanceDate: day, date: day, dateToCorrect: day, currentStatus: row.original?.status || 'ABSENT', requestedStatus: row.requested_status || 'PRESENT', requestedCheckIn: iso(row.requested_check_in), requestedCheckOut: iso(row.requested_check_out),
    reason: row.reason, supportingDoc: fileUrl(req, row.proof_file_id), status: row.status, appliedOn: iso(row.createdAt), reviewedBy: row.reviewed_by_name, reviewedAt: iso(row.reviewed_at), reviewNote: row.review_note, approvalEffectDate: iso(row.reviewed_at),
    employeeName: employee && nameOf(employee), designation: employee?.designation, branch,
    employee: employee && { id: employee.id, employeeCode: employee.employeeCode, name: nameOf(employee), designation: employee.designation, officeName: branch, departmentName: employee.department || '' },
  };
}

// Reports ---------------------------------------------------------------------------------------

const time = (moment) => timeOf(moment) || '-';
const duration = ({ hours, minutes, totalMinutes }) => (totalMinutes ? `${hours}h ${minutes}m` : '-');
const dayText = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' });
const COLUMNS = [['Date', 1.3], ['Status', 1.3], ['In', 0.8], ['Out', 0.8], ['Break', 0.8, 'right'], ['Worked', 1, 'right'], ['Note', 2.4]];
const dayRows = (days) => [...days].reverse().filter((d) => d.kind !== 'NOT_JOINED').map((d) => [dayText(d.date), d.status.replace(/_/g, ' ').toLowerCase(), time(d.checkIn), time(d.checkOut), d.breakTime.minutes ? `${d.breakTime.minutes}m` : '-', duration(d.workDuration), d.notes || '']);
const count = (days, ...words) => days.filter((d) => words.includes(d.status)).length;
const figuresOf = (days) => [
  ['Present', count(days, 'PRESENT', 'LATE', 'HOLIDAY_WORKED', 'WEEKLY_OFF_WORKED')], ['Late', count(days, 'LATE')], ['Half days', count(days, 'HALF_DAY')], ['Leave', count(days, 'LEAVE', 'PAID_LEAVE', 'UNPAID_LEAVE')],
  ['Absent', days.filter((d) => d.kind === 'ABSENT').length], ['Days off', count(days, 'HOLIDAY', 'WEEKLY_OFF')],
];

// Schedule --------------------------------------------------------------------------------------

const scheduleOf = ({ from, to, assignments, fallback, holidays, employee }) => eachDay(from, to).map((day) => {
  const shift = calc.shiftOn(assignments, day, fallback);
  const holiday = holidays.find((h) => h.day === day);
  const isWeekend = Boolean(holiday) || !shift.working_days.includes(weekdayOf(day));
  return { date: day, dayOfWeek: weekdayOf(day) % 7, isWeekend, holiday: holiday?.name ?? null, shift: isWeekend ? null : { id: shift.id ?? 0, name: shift.name, startTime: shift.start_time, endTime: shift.end_time, shiftType: null }, office: officeOf(employee) };
});

module.exports = { WITH_BREAKS, presentDay, presentBreak, daysOf, todayOf, presentCorrection, COLUMNS, dayRows, figuresOf, scheduleOf };
