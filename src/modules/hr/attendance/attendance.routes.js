const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { can, audit, findStaff, staffWhere } = require('../shared/access');
const { listRequests, review } = require('../shared/review');
const { notifyEmployee, decided } = require('../shared/notify');
const { readMonth, readPeriod, dayField, dayOf } = require('../shared/day');
const attendance = require('./attendance.service');
const { decide } = require('../decisions');

const router = express.Router();

router.get('/attendance', can('attendance'), handle(async (req, res) => res.json(await attendance.daily(req.crmUser, req.query))));
router.put('/attendance', can('attendance', 'canEdit'), handle(async (req, res) => {
  const item = await attendance.editDay(req.crmUser, req.body);
  await audit(req, 'UPDATE', 'HrAttendance', item.attendance.id, `Changed the attendance of ${item.employee.name} on ${item.attendance.day}`, { newValues: { status: item.attendance.status, note: item.attendance.note } });
  return res.json({ item });
}));
router.get('/attendance/register', can('attendance'), handle(async (req, res) => res.json(await attendance.register(req.crmUser, req.query, readMonth(req.query)))));

router.get('/attendance/employees/:id', can('attendance'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json({ item: await attendance.monthOf(employee, readMonth(req.query)) });
}));

router.get('/corrections', can('attendance'), handle(async (req, res) => res.json(await listRequests({ model: 'hrAttendanceCorrection', user: req.crmUser, query: req.query }))));
router.post('/corrections/:id/review', can('attendance', 'canEdit'), handle(async (req, res) => res.json({ item: await decide(req, 'correction', req.params.id, req.body) })));

router.get('/overtime', can('attendance'), handle(async (req, res) => {
  const { from, to } = readPeriod(req.query);
  const where = { day: { gte: from, lte: to } };
  const include = { attendance: { select: { check_in: true, check_out: true } } };
  const [page, sums] = await Promise.all([
    listRequests({ model: 'hrOvertime', user: req.crmUser, query: req.query, where, include, orderBy: [{ day: 'desc' }, { id: 'desc' }] }),
    crm.hrOvertime.groupBy({ by: ['status'], where: { AND: [where, { employee: staffWhere(req.crmUser, req.query) }] }, _sum: { total_minutes: true } }),
  ]);
  return res.json({ ...page, minutes: Object.fromEntries(sums.map((row) => [row.status, row._sum.total_minutes])) });
}));
router.post('/overtime/:id/review', can('attendance', 'canEdit'), handle(async (req, res) => {
  const row = await review({ model: 'hrOvertime', id: req.params.id, user: req.crmUser, body: req.body, name: 'Overtime', onApprove: (tx, request) => attendance.assertMonthOpen(tx, request.employee_id, request.day) });
  await notifyEmployee(crm, row.employee_id, { ...decided(row, 'Overtime'), category: 'OVERTIME', type: 'overtime', id: row.id });
  await audit(req, row.status, 'HrOvertime', row.id, `${row.status} ${row.total_minutes} minutes of overtime of ${row.employee.name}`);
  return res.json({ item: row });
}));

router.get('/remote-work', can('attendance'), handle(async (req, res) => res.json(await listRequests({ model: 'hrRemoteWorkRequest', user: req.crmUser, query: req.query }))));
router.post('/remote-work/:id/review', can('attendance', 'canEdit'), handle(async (req, res) => res.json({ item: await decide(req, 'remote', req.params.id, req.body) })));

router.get('/locations', can('attendance'), handle(async (req, res) => res.json({ items: await attendance.live(req.crmUser, req.query) })));
router.get('/locations/:id/way', can('attendance'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json({ item: await attendance.way(employee.id, req.query.day ? dayField().convert(req.query.day) : dayOf(Date.now())) });
}));

module.exports = router;
