/** Leave and holidays. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const leave = require('../hr/leave/leave.service');
const { tellHr } = require('../hr/me/me.service');
const { can, nameOf, staffWhere } = require('../hr/shared/access');
const { dayOf } = require('../hr/shared/day');
const { sendPdf } = require('./pdf');
const { decision, decideOnce } = require('./reviews');
const { changes, dayFrom, iso, listOf, mine, reasonOf, requestsOf, signedIn, tokenInAddress } = require('./shared');

const router = express.Router();
const today = () => dayOf(Date.now());
const WITH_PERSON = { employee: { include: { branch: true, user: { select: { email: true } } } } };

const label = (word) => word.charAt(0) + word.slice(1).toLowerCase();
const presentLeave = (row, employee) => ({
  id: String(row.id), type: row.type, typeLabel: `${label(row.type)} Leave`, fromDate: row.from_day, toDate: row.to_day, reason: row.reason, status: row.status, statusLabel: label(row.status), appliedOn: dayOf(row.createdAt), reviewedBy: row.reviewed_by_name, reviewedAt: iso(row.reviewed_at), reviewNote: row.review_note,
  days: row.days, halfDay: row.half_day, employeeId: String(employee.id), employeeName: nameOf(employee), department: employee.department || 'N/A',
});
const presentForHr = ({ employee, ...row }) => ({
  ...presentLeave(row, employee),
  employee: { id: String(employee.id), employeeCode: employee.employeeCode, name: nameOf(employee), firstName: employee.firstName, lastName: employee.lastName || '', designation: employee.designation, email: employee.user?.email || '', office: employee.branch?.name || 'N/A', department: employee.department || 'N/A' },
});

/** The app can only read whole days here. Half a day that was used counts as a day, so that it never promises too much. */
const wholeDays = ({ total, remaining }) => ({ total: Math.floor(total), used: Math.max(0, Math.floor(total) - Math.floor(remaining)), remaining: Math.floor(remaining) });
async function balancesOf({ id }) {
  const rows = (await leave.balancesOf(crm, [id], Number(today().slice(0, 4)))).get(id);
  return Object.fromEntries(['CASUAL', 'SICK', 'EARNED'].map((type) => [type.toLowerCase(), wholeDays(rows.find((row) => row.type === type))]));
}

// Of the employee -------------------------------------------------------------------------------

router.get('/mobile/leave/my-leaves', ...mine('leave'), handle(async (req, res) => {
  const { employee } = req;
  const [{ rows, pagination }, leaveBalances] = await Promise.all([listOf('hrLeaveRequest', req.query, { where: { employee_id: employee.id }, orderBy: { id: 'desc' }, limit: 100 }), balancesOf(employee)]);
  return res.json({
    success: true,
    data: { employee: { id: String(employee.id), employeeCode: employee.employeeCode, name: nameOf(employee), designation: employee.designation }, leaveRequests: rows.map((row) => presentLeave(row, employee)), leaveBalances, canViewBalance: true, canViewHistory: true, pagination },
  });
}));
router.post('/employee/leaves', ...mine('leave'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const unplanned = String(body.leaveCategory || '').toUpperCase() === 'UNPLANNED';
  const reason = reasonOf(body.reason, 'Leave');
  const row = await leave.apply(employee, { type: String(body.type || '').toUpperCase(), from_day: dayFrom(body.fromDate), to_day: dayFrom(body.toDate), reason: reason && unplanned ? `Unplanned. ${reason}`.slice(0, 500) : reason });
  await tellHr(employee, 'leave', 'Leave request', `${row.from_day} to ${row.to_day}`);
  return res.status(201).json({ success: true, message: 'Leave request submitted successfully.', data: presentLeave(row, employee) });
}));
router.post('/employee/leaves/:id/cancel', ...mine('leave'), changes, handle(async (req, res) => {
  const row = await leave.cancelMine(req.employee, req.params.id);
  return res.json({ success: true, message: 'Leave request cancelled successfully.', data: presentLeave(row, req.employee) });
}));

const LEAVES = [['Type', 1], ['From', 1], ['To', 1], ['Days', 0.6, 'right'], ['Status', 1], ['Reason', 2.6]];
const leaveRow = (row) => [label(row.type), row.from_day, row.to_day, row.days, label(row.status), row.reason];
const yearOf = ({ year }) => (/^20\d\d$/.test(String(year)) ? String(year) : today().slice(0, 4));
const inYear = (year) => ({ from_day: { lte: `${year}-12-31` }, to_day: { gte: `${year}-01-01` } });

router.get('/mobile/leave/my-report/download', tokenInAddress, ...mine('leave'), handle(async (req, res) => {
  const { employee } = req;
  const year = yearOf(req.query);
  const [rows, balances] = await Promise.all([crm.hrLeaveRequest.findMany({ where: { employee_id: employee.id, ...inYear(year) }, orderBy: { from_day: 'asc' }, take: 500 }), leave.balancesOf(crm, [employee.id], Number(year))]);
  const left = balances.get(employee.id).filter(({ type }) => ['CASUAL', 'SICK', 'EARNED'].includes(type));
  return sendPdf(res, `leave-report-${employee.employeeCode}-${year}`, { title: nameOf(employee), lines: [`Leave in ${year}`, [employee.employeeCode, employee.designation, employee.branch?.name].filter(Boolean).join('  |  ')], sections: [{ figures: left.map(({ type, remaining, total }) => [`${label(type)} left`, `${remaining} of ${total}`]) }, { heading: 'Requests', columns: LEAVES, rows: rows.map(leaveRow) }] });
}));

// Of HR -----------------------------------------------------------------------------------------

router.get('/mobile/leave/hr/requests', signedIn, can('leave'), handle(async (req, res) => {
  const where = { employee: staffWhere(req.crmUser, { employee_id: req.query.employeeId }) };
  const [{ rows, pagination }, counts] = await Promise.all([requestsOf('hrLeaveRequest', req.query, { where, include: WITH_PERSON }), crm.hrLeaveRequest.groupBy({ by: ['status'], where, _count: { _all: true } })]);
  const count = (word) => counts.filter((row) => !word || row.status === word).reduce((sum, row) => sum + row._count._all, 0);
  const leaveRequests = rows.map(presentForHr);
  return res.json({ success: true, data: { leaveRequests, summary: { total: count(), pending: count('PENDING'), approved: count('APPROVED'), rejected: count('REJECTED') }, pagination } });
}));
for (const [path, status] of [['approve', 'APPROVED'], ['reject', 'REJECTED']]) {
  router.post(`/mobile/leave/hr/:id/${path}`, signedIn, can('leave', 'canEdit'), handle(async (req, res) => {
    const { id } = await decideOnce(req, 'leave', 'hrLeaveRequest', req.params.id, decision({ status, reviewNote: req.body?.reviewNote }));
    const row = presentForHr(await crm.hrLeaveRequest.findUnique({ where: { id }, include: WITH_PERSON }));
    return res.json({ success: true, message: `Leave request ${status.toLowerCase()} successfully.`, data: row });
  }));
}
router.get('/mobile/leave/report/download', tokenInAddress, signedIn, can('leave'), handle(async (req, res) => {
  const year = yearOf(req.query);
  const rows = await crm.hrLeaveRequest.findMany({ where: { ...inYear(year), employee: staffWhere(req.crmUser, { employee_id: req.query.employeeId }) }, include: WITH_PERSON, orderBy: [{ from_day: 'desc' }, { id: 'desc' }], take: 2000 });
  const count = (status) => rows.filter((row) => row.status === status).length;
  return sendPdf(res, `hr-leave-report-${year}`, {
    title: `Leave in ${year}`, lines: [`Made on ${today()}`], landscape: true,
    sections: [{ figures: [['Requests', rows.length], ['Waiting', count('PENDING')], ['Approved', count('APPROVED')], ['Rejected', count('REJECTED')]] }, { heading: 'Requests', columns: [['Employee', 1.8], ['Store', 1.4], ...LEAVES], rows: rows.map((row) => [`${nameOf(row.employee)} (${row.employee.employeeCode})`, row.employee.branch?.name || '-', ...leaveRow(row)]) }],
  });
}));

// Holidays --------------------------------------------------------------------------------------

/** The app plans up to a year ahead, so this year and the next are enough. */
const holidays = () => crm.hrHoliday.findMany({ where: { day: { gte: `${today().slice(0, 4)}-01-01`, lte: `${Number(today().slice(0, 4)) + 1}-12-31` } }, orderBy: { day: 'asc' } });
const presentHoliday = (row) => ({ id: String(row.id), name: row.name, date: row.day, isPublic: row.type === 'MANDATORY', description: row.description });
router.get('/employee/holidays', signedIn, handle(async (_req, res) => res.json({ success: true, holidays: (await holidays()).map(presentHoliday) })));
router.get('/holidays', signedIn, handle(async (_req, res) => res.json({ success: true, holidays: (await holidays()).map(presentHoliday), sundaysAreHolidays: true })));

module.exports = router;
