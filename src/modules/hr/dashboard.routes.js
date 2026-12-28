/** The live dashboard of HR and the settings. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { hasCrmPermission } = require('../crm/middleware/crmAuth');
const { ACTIVE, PERSON, staffWhere, toPerson, withPerson, can, audit } = require('./shared/access');
const { dayOf, addDays, monthRange } = require('./shared/day');
const { getSettings, saveSettings } = require('./shared/settings');
const attendance = require('./attendance/attendance.service');
const commission = require('./commission/commission.service');

const router = express.Router();

const QUEUES = [
  { key: 'leave', area: 'leave', model: 'hrLeaveRequest' }, { key: 'corrections', area: 'attendance', model: 'hrAttendanceCorrection' }, { key: 'overtime', area: 'attendance', model: 'hrOvertime' }, { key: 'remote_work', area: 'attendance', model: 'hrRemoteWorkRequest' },
  { key: 'shift_requests', area: 'attendance', model: 'hrShiftRequest' }, { key: 'expenses', area: 'payroll', model: 'hrExpense' }, { key: 'advances', area: 'payroll', model: 'hrAdvance' }, { key: 'rkd', area: 'payroll', model: 'hrRkdRequest' },
  { key: 'bank_requests', area: 'payroll', model: 'hrBankChangeRequest' }, { key: 'access_requests', area: 'staff', model: 'hrAccessRequest' },
];

/** How many requests wait. Areas that somebody may not see are left out. */
async function waiting(user) {
  const open = QUEUES.filter((q) => hasCrmPermission(user, `hr_${q.area}`, 'canView'));
  const counts = await Promise.all(open.map((q) => crm[q.model].count({ where: { status: 'PENDING', employee: staffWhere(user) } })));
  return Object.fromEntries(open.map((q, i) => [q.key, counts[i]]));
}
router.get('/waiting', handle(async (req, res) => res.json({ item: await waiting(req.crmUser) })));

/** Present, late and on leave for each of the last days. */
async function trend(user, query, days) {
  const to = dayOf(Date.now());
  const from = addDays(to, 1 - days);
  const employee = staffWhere(user, query);
  const [present, late, half] = await Promise.all([{ check_in: { not: null } }, { is_late: true }, { status: 'HALF_DAY' }].map((where) =>
    crm.hrAttendance.groupBy({ by: ['day'], where: { day: { gte: from, lte: to }, employee, ...where }, _count: { _all: true } })));
  const count = (rows, day) => rows.find((r) => r.day === day)?._count._all || 0;
  return Array.from({ length: days }, (_, i) => addDays(from, i)).map((day) => ({ day, present: count(present, day), late: count(late, day), half_day: count(half, day) }));
}

/** Work anniversaries of the next days. */
async function celebrations(user, query) {
  const people = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(user, query), { status: ACTIVE }, { joiningDate: { not: null } }] }, select: { ...PERSON, joiningDate: true } });
  const today = dayOf(Date.now());
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  return people.flatMap((person) => {
    const joined = person.joiningDate.toISOString().slice(0, 10);
    const day = days.find((d) => d.slice(5) === joined.slice(5));
    const years = day ? Number(day.slice(0, 4)) - Number(joined.slice(0, 4)) : 0;
    return years > 0 ? [{ day, years, employee: toPerson(person) }] : [];
  }).sort((a, b) => (a.day < b.day ? -1 : 1)).slice(0, 10);
}

router.get('/dashboard', handle(async (req, res) => {
  const { crmUser: user, query } = req;
  const sees = (area) => hasCrmPermission(user, `hr_${area}`, 'canView');
  const today = dayOf(Date.now());
  const period = monthRange(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const [day, counts, days, tasks, sales, holidays, newcomers, anniversaries, away] = await Promise.all([
    sees('attendance') ? attendance.daily(user, { branch_id: query.branch_id, limit: 100 }) : null,
    waiting(user),
    sees('attendance') ? trend(user, { branch_id: query.branch_id }, 14) : [],
    sees('tasks') ? crm.hrTask.groupBy({ by: ['status'], where: { employee: staffWhere(user, { branch_id: query.branch_id }) }, _count: { _all: true } }) : [],
    sees('commission') ? commission.report(user, { branch_id: query.branch_id, limit: 5 }, { from: period.from, to: today }) : null,
    crm.hrHoliday.findMany({ where: { day: { gte: today } }, orderBy: { day: 'asc' }, take: 5 }),
    sees('staff') ? crm.crmEmployee.count({ where: { AND: [staffWhere(user, { branch_id: query.branch_id }), { status: ACTIVE }, { joiningDate: { gte: new Date(period.from) } }] } }) : null,
    sees('staff') ? celebrations(user, { branch_id: query.branch_id }) : [],
    sees('leave')
      ? crm.hrLeaveRequest.findMany({ where: { status: 'APPROVED', to_day: { gte: today }, from_day: { lte: addDays(today, 14) }, employee: staffWhere(user, { branch_id: query.branch_id }) }, select: { id: true, type: true, from_day: true, to_day: true, days: true, employee: { select: PERSON } }, orderBy: { from_day: 'asc' }, take: 10 }).then((rows) => rows.map(withPerson))
      : [],
  ]);
  return res.json({
    item: {
      day: today, holiday: day?.holiday ?? null, attendance: day?.counts ?? null, breaks: day?.breaks ?? null, stores: day?.stores ?? [], away, recent: day ? day.items.filter((r) => r.attendance?.check_in).sort((a, b) => b.attendance.check_in - a.attendance.check_in).slice(0, 8) : [],
      waiting: counts, trend: days, tasks: Object.fromEntries(tasks.map((t) => [t.status, t._count._all])), commission: sales ? { ...sales.totals, from: period.from, to: today, top: sales.items } : null, holidays, newcomers, anniversaries,
    },
  });
}));

router.get('/settings', can('settings'), handle(async (_req, res) => res.json({ item: await getSettings() })));
router.put('/settings', can('settings', 'canEdit'), handle(async (req, res) => {
  const before = await getSettings();
  const item = await saveSettings(req.body);
  await audit(req, 'UPDATE', 'HrSettings', null, 'Changed the HR settings', { oldValues: before, newValues: item });
  return res.json({ item });
}));

module.exports = router;
