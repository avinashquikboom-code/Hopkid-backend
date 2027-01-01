/** Shifts, shift changes, remote work, and what comes next on the home page. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { idOf } = require('../../common/validators/fields');
const { shiftOn } = require('../hr/attendance/attendance.calc');
const { forBranch } = require('../hr/engagement/engagement.routes');
const { requestRemoteWork, requestShift, tellHr } = require('../hr/me/me.service');
const { can, nameOf, staffWhere } = require('../hr/shared/access');
const { addDays, dayOf, eachDay, timeOf, weekdayOf } = require('../hr/shared/day');
const { defaultShiftOf, getSettings } = require('../hr/shared/settings');
const { decision, decideOnce } = require('./reviews');
const { changes, dayFrom, iso, listOf, mine, moment, reasonOf, requestsOf, signedIn } = require('./shared');

const router = express.Router();
const today = () => dayOf(Date.now());
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const presentShift = (shift) => ({
  id: String(shift.id ?? 0), name: shift.name, startTime: shift.start_time, endTime: shift.end_time, workingDays: [...shift.working_days].sort((a, b) => a - b).map((day) => WEEK[day - 1]), graceMinutes: shift.grace_minutes, breakMinutes: shift.break_minutes, color: shift.color || '#3BA38B',
});
const openFrom = (day) => ({ OR: [{ to_day: null }, { to_day: { gte: day } }] });

// Shifts ----------------------------------------------------------------------------------------

/** HR sees all shifts, an employee the ones of the own store. */
router.get('/shifts', signedIn, handle(async (req, res) => {
  const me = await crm.crmEmployee.findUnique({ where: { userId: req.crmUser.id }, select: { branchId: true } });
  const { rows, pagination } = await listOf('hrShift', req.query, { where: { active: true, ...forBranch(me?.branchId ?? req.crmUser.branchId) }, orderBy: [{ start_time: 'asc' }, { id: 'asc' }], limit: 100 });
  return res.json({ success: true, data: rows.map(presentShift), pagination });
}));
router.get('/employee/shifts', ...mine('shifts'), handle(async (req, res) => {
  const { employee } = req;
  const day = today();
  const [settings, assignment] = await Promise.all([getSettings(), crm.hrShiftAssignment.findFirst({ where: { employee_id: employee.id, from_day: { lte: day }, ...openFrom(day) }, include: { shift: true }, orderBy: [{ from_day: 'desc' }, { id: 'desc' }] })]);
  const since = assignment?.from_day || dayOf(employee.joiningDate || Date.now());
  return res.json({ success: true, assignment: { employeeId: String(employee.id), employeeName: nameOf(employee), department: employee.department || 'Unassigned', shift: presentShift(assignment?.shift || defaultShiftOf(settings)), effectiveFrom: moment(since) } });
}));
router.get('/mobile/shift-rules', ...mine('shifts'), handle(async (req, res) => {
  const where = { kind: 'SHIFT_RULE', active: true, AND: [forBranch(req.employee.branchId), { OR: [{ effective_day: null }, { effective_day: { lte: today() } }] }] };
  const { rows, pagination } = await listOf('hrGuideline', req.query, { where, orderBy: [{ priority: 'desc' }, { id: 'desc' }], limit: 100 });
  const week = Date.now() - 7 * 86400000;
  return res.json({ success: true, data: rows.map((row) => ({ id: row.id, title: row.title, content: row.content, shiftType: null, branchId: row.branch_id && String(row.branch_id), priority: row.priority, isActive: true, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt), isNew: row.updatedAt.getTime() >= week })), pagination });
}));

const currentShift = async ({ id }) => {
  const [settings, assignments] = await Promise.all([getSettings(), crm.hrShiftAssignment.findMany({ where: { employee_id: id }, include: { shift: true } })]);
  return (day) => shiftOn(assignments, day, defaultShiftOf(settings)).name;
};
const presentShiftRequest = (row, shiftAt) => ({
  id: row.id, employeeId: row.employee_id, currentShift: shiftAt(dayOf(row.createdAt)), requestedShift: row.shift.name, effectiveFrom: row.from_day, reason: row.reason, status: row.status, createdAt: iso(row.createdAt), decidedAt: iso(row.reviewed_at), decidedBy: row.reviewed_by_name, note: row.review_note,
});
router.get('/shift-requests/my', ...mine('shifts'), handle(async (req, res) => {
  const [{ rows, pagination }, shiftAt] = await Promise.all([listOf('hrShiftRequest', req.query, { where: { employee_id: req.employee.id }, include: { shift: true }, orderBy: { id: 'desc' } }), currentShift(req.employee)]);
  return res.json({ success: true, data: rows.map((row) => presentShiftRequest(row, shiftAt)), pagination });
}));
/** The app sends the name of the shift and no day, so that the change begins tomorrow. */
router.post('/shift-requests', ...mine('shifts'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const wanted = String(body.requestedShift || '').trim();
  const reason = reasonOf(body.reason, 'Shift change');
  if (!wanted || !reason) throw badRequest('Requested shift and reason are required.');
  const shifts = await crm.hrShift.findMany({ where: { active: true, name: { equals: wanted, mode: 'insensitive' }, ...forBranch(employee.branchId) }, orderBy: { id: 'asc' } });
  // Two stores can use one name. The one of the own store is meant.
  const shift = shifts.find((row) => row.branch_id === employee.branchId) || shifts[0];
  if (!shift) throw badRequest('This shift does not exist.');
  const row = await requestShift(employee, { shift_id: shift.id, from_day: dayFrom(body.effectiveFrom) || addDays(today(), 1), reason });
  await tellHr(employee, 'attendance', 'Shift change', `${shift.name} from ${row.from_day}`);
  return res.json({ success: true, message: 'Shift change request submitted successfully.', data: presentShiftRequest({ ...row, shift }, await currentShift(employee)) });
}));

// Remote work -----------------------------------------------------------------------------------

const presentRemote = (row) => ({
  id: String(row.id), employeeId: String(row.employee_id), fromDate: moment(row.from_day), toDate: moment(row.to_day), reason: row.reason, status: row.status, appliedOn: iso(row.createdAt), reviewedBy: row.reviewed_by_name, reviewedAt: iso(row.reviewed_at), reviewNote: row.review_note, createdAt: iso(row.createdAt),
});
router.get('/mobile/remote-work/my-requests', ...mine('remote_work'), handle(async (req, res) => {
  const { rows, pagination } = await listOf('hrRemoteWorkRequest', req.query, { where: { employee_id: req.employee.id }, orderBy: { id: 'desc' } });
  return res.json({ success: true, data: rows.map(presentRemote), pagination });
}));
router.post('/mobile/remote-work/apply', ...mine('remote_work'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const input = { from_day: dayFrom(body.fromDate), to_day: dayFrom(body.toDate), reason: reasonOf(body.reason, 'Remote work') };
  const old = body.requestId ? await crm.hrRemoteWorkRequest.findFirst({ where: { id: idOf(body.requestId), employee_id: employee.id } }) : null;
  if (body.requestId && !old) throw notFound('Request not found for this employee.');
  if (old?.status === 'APPROVED') throw conflict('Approved requests cannot be resubmitted.');
  // One that still waits is replaced. A rejected one stays, so that its history can be read.
  const waits = old?.status === 'PENDING';
  if (waits) await crm.hrRemoteWorkRequest.updateMany({ where: { id: old.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  const row = await requestRemoteWork(employee, input).catch(async (err) => {
    if (waits) await crm.hrRemoteWorkRequest.updateMany({ where: { id: old.id, status: 'CANCELLED' }, data: { status: 'PENDING' } });
    throw err;
  });
  await tellHr(employee, 'attendance', 'Remote work', `${row.from_day} to ${row.to_day}`);
  return res.json({ success: true, message: `Remote work request ${old ? 'resubmitted' : 'submitted'} successfully.`, data: presentRemote(row) });
}));

const WITH_PERSON = { employee: { include: { branch: true } } };
const presentRemoteForHr = ({ employee, ...row }) => ({ ...presentRemote(row), employee: { id: employee.id, employeeCode: employee.employeeCode, firstName: employee.firstName, lastName: employee.lastName || '', designation: employee.designation, department: employee.department || null, office: employee.branch?.name || null } });
router.get('/hr/remote-work/requests', signedIn, can('attendance'), handle(async (req, res) => {
  const { rows, pagination } = await requestsOf('hrRemoteWorkRequest', req.query, { where: { employee: staffWhere(req.crmUser) }, include: WITH_PERSON });
  return res.json({ success: true, data: rows.map(presentRemoteForHr), pagination });
}));
router.patch('/hr/remote-work/:id', signedIn, can('attendance', 'canEdit'), handle(async (req, res) => {
  // Approved remote work that is taken back counts as rejected.
  const revoke = String(req.body?.status).toUpperCase() === 'REVOKED';
  const input = decision({ status: revoke ? 'REJECTED' : String(req.body?.status || '').toUpperCase(), reviewNote: req.body?.reviewNote || (revoke ? 'Taken back by HR' : undefined) });
  const { id } = await decideOnce(req, 'remote', 'hrRemoteWorkRequest', req.params.id, input);
  return res.json({ success: true, message: `Remote work request ${revoke ? 'revoked' : input.decision.toLowerCase()} successfully.`, data: presentRemoteForHr(await crm.hrRemoteWorkRequest.findUnique({ where: { id }, include: WITH_PERSON })) });
}));

// What comes next -------------------------------------------------------------------------------

const DAYS_AHEAD = 31;
async function nextShift(employee, day, leaves) {
  const until = addDays(day, DAYS_AHEAD);
  const [settings, assignments, holidays] = await Promise.all([
    getSettings(), crm.hrShiftAssignment.findMany({ where: { employee_id: employee.id, from_day: { lte: until }, ...openFrom(day) }, include: { shift: true } }), crm.hrHoliday.findMany({ where: { day: { gte: day, lte: until } }, select: { day: true } }),
  ]);
  const off = new Set(holidays.map((row) => row.day));
  const now = timeOf(Date.now());
  for (const date of eachDay(day, until)) {
    const shift = shiftOn(assignments, date, defaultShiftOf(settings));
    const over = date === day && shift.end_time > shift.start_time && shift.end_time <= now;
    const away = leaves.some((row) => !row.half_day && row.from_day <= date && row.to_day >= date);
    if (over || away || off.has(date) || !shift.working_days.includes(weekdayOf(date))) continue;
    const { id, name, startTime, endTime, color } = presentShift(shift);
    return { shiftId: id, name, startTime, endTime, color, nextDate: date, dayName: new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }) };
  }
  return null;
}
router.get('/mobile/dashboard/upcoming', ...mine(), handle(async (req, res) => {
  const { employee } = req;
  const day = today();
  const [holiday, leaves, news] = await Promise.all([
    crm.hrHoliday.findFirst({ where: { day: { gte: day } }, orderBy: { day: 'asc' } }), crm.hrLeaveRequest.findMany({ where: { employee_id: employee.id, status: 'APPROVED', to_day: { gte: day } }, orderBy: { from_day: 'asc' }, take: 20 }),
    crm.hrNotification.findFirst({ where: { employee_id: employee.id, campaign_id: { not: null } }, include: { campaign: true }, orderBy: { id: 'desc' } }),
  ]);
  const [next] = leaves;
  return res.json({
    success: true,
    data: {
      upcomingShift: await nextShift(employee, day, leaves),
      upcomingHoliday: holiday && { id: holiday.id, name: holiday.name, date: holiday.day, isPublic: holiday.type === 'MANDATORY', description: holiday.description },
      upcomingLeave: next ? { id: next.id, type: next.type, fromDate: next.from_day, toDate: next.to_day, reason: next.reason } : null,
      // There is no fixed pay day. The app leaves the line out.
      salaryDate: null,
      latestAnnouncement: news && { id: news.campaign_id, title: news.title, content: news.body, category: news.campaign.type, publishedBy: news.campaign.created_by || 'HR', createdAt: iso(news.createdAt) },
    },
  });
}));

module.exports = router;
