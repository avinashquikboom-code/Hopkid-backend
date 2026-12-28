const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { can, audit } = require('../shared/access');
const { listRequests, review } = require('../shared/review');
const { notifyEmployee, decided } = require('../shared/notify');
const { readMonth, dayField, dayOf } = require('../shared/day');
const leave = require('./leave.service');

const router = express.Router();
const yearOf = (query) => Number(query.year) || Number(dayOf(Date.now()).slice(0, 4));

router.get('/leave', can('leave'), handle(async (req, res) => {
  const { from, to, type } = req.query;
  const where = { ...(type ? { type: String(type).toUpperCase() } : {}), ...(from ? { to_day: { gte: dayField().convert(from) } } : {}), ...(to ? { from_day: { lte: dayField().convert(to) } } : {}) };
  return res.json(await listRequests({ model: 'hrLeaveRequest', user: req.crmUser, query: req.query, where }));
}));
router.post('/leave', can('leave', 'canCreate'), handle(async (req, res) => {
  const { employee, item } = await leave.enter(req.crmUser, req.body);
  await notifyEmployee(crm, employee.id, { title: 'Leave entered', body: `HR entered ${item.days} days of leave from ${item.from_day}.`, category: 'LEAVE', type: 'leave', id: item.id });
  await audit(req, 'CREATE', 'HrLeaveRequest', item.id, `Entered ${item.days} days of ${item.type.toLowerCase()} leave for ${employee.firstName} ${employee.lastName}`);
  return res.status(201).json({ item });
}));
router.post('/leave/:id/review', can('leave', 'canEdit'), handle(async (req, res) => {
  const row = await review({ model: 'hrLeaveRequest', id: req.params.id, user: req.crmUser, body: req.body, name: 'Leave request', onApprove: leave.onApprove });
  await notifyEmployee(crm, row.employee_id, { ...decided(row, 'Leave'), category: 'LEAVE', type: 'leave', id: row.id });
  await audit(req, row.status, 'HrLeaveRequest', row.id, `${row.status} ${row.days} days of ${row.type.toLowerCase()} leave of ${row.employee.name}`);
  return res.json({ item: row });
}));
router.post('/leave/:id/cancel', can('leave', 'canEdit'), handle(async (req, res) => {
  const row = await leave.cancelByHr(req.crmUser, req.params.id);
  await notifyEmployee(crm, row.employee_id, { title: 'Leave cancelled', body: `HR cancelled your leave from ${row.from_day} to ${row.to_day}.`, category: 'LEAVE', type: 'leave', id: row.id });
  await audit(req, 'CANCEL', 'HrLeaveRequest', row.id, `Cancelled a leave request from ${row.from_day} to ${row.to_day}`);
  return res.json({ item: row });
}));
router.get('/leave/calendar', can('leave'), handle(async (req, res) => res.json(await leave.calendar(req.crmUser, req.query, readMonth(req.query)))));
router.get('/leave/overview', can('leave'), handle(async (req, res) => res.json(await leave.overview(req.crmUser, req.query, yearOf(req.query)))));
router.get('/leave/balances', can('leave'), handle(async (req, res) => res.json(await leave.listBalances(req.crmUser, req.query))));
router.put('/leave/balances/:employeeId', can('leave', 'canEdit'), handle(async (req, res) => {
  const item = await leave.saveBalances(req.crmUser, req.params.employeeId, req.body);
  await audit(req, 'UPDATE', 'HrLeaveBalance', item.employee.id, `Changed the leave balance of ${item.employee.name}`);
  return res.json({ item });
}));

router.get('/holidays', can('leave'), handle(async (req, res) => res.json({ items: await leave.listHolidays(yearOf(req.query)) })));
router.post('/holidays', can('leave', 'canCreate'), handle(async (req, res) => {
  const item = await leave.saveHoliday(null, req.body);
  await audit(req, 'CREATE', 'HrHoliday', item.id, `Added the holiday ${item.name} on ${item.day}`);
  return res.status(201).json({ item });
}));
router.put('/holidays/:id', can('leave', 'canEdit'), handle(async (req, res) => {
  const item = await leave.saveHoliday(req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrHoliday', item.id, `Changed the holiday ${item.name}`);
  return res.json({ item });
}));
router.delete('/holidays/:id', can('leave', 'canDelete'), handle(async (req, res) => {
  const item = await leave.deleteHoliday(req.params.id);
  await audit(req, 'DELETE', 'HrHoliday', item.id, `Deleted the holiday ${item.name}`);
  return res.json({ success: true });
}));

module.exports = router;
