/** Shifts, who works in them, and the guidelines that go with them. */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { ACTIVE, PERSON, can, audit, staffWhere, toPerson, readBranch } = require('../shared/access');
const { dayField, timeField, dayOf, addDays } = require('../shared/day');
const { listRequests, review } = require('../shared/review');
const { notifyEmployee, decided } = require('../shared/notify');

const router = express.Router();
const FIELDS = {
  name: f.string({ required: true, max: 80 }), start_time: timeField({ required: true }), end_time: timeField({ required: true }), working_days: f.list({ of: f.int({ min: 1, max: 7 }), max: 7 }),
  grace_minutes: f.int({ min: 0, max: 240 }), break_minutes: f.int({ min: 0, max: 480 }), color: f.string({ max: 7, pattern: /^#[0-9a-fA-F]{6}$/ }), branch_id: f.int({ min: 1, nullable: true }), active: f.bool(),
};

const readShift = async (req, options) => {
  const input = parseFields(req.body, FIELDS, options);
  if (input.start_time && input.start_time === input.end_time) throw badRequest('A shift cannot end when it starts.');
  if (input.working_days && !input.working_days.length) throw badRequest('Choose at least one working day.');
  if (input.working_days) input.working_days = [...new Set(input.working_days)].sort();
  if (input.branch_id) input.branch_id = await readBranch(req.crmUser, input.branch_id);
  return input;
};
const findShift = async (id) => {
  const shift = await crm.hrShift.findUnique({ where: { id: idOf(id) } });
  if (!shift) throw notFound('Shift not found');
  return shift;
};
/** The assignment that counts on a day. */
const onDay = (day) => ({ from_day: { lte: day }, OR: [{ to_day: null }, { to_day: { gte: day } }] });

router.get('/shifts', can('attendance'), handle(async (req, res) => {
  const day = dayOf(Date.now());
  const [items, counts] = await Promise.all([
    crm.hrShift.findMany({ orderBy: [{ active: 'desc' }, { start_time: 'asc' }] }),
    crm.hrShiftAssignment.groupBy({ by: ['shift_id'], where: { ...onDay(day), employee: { ...staffWhere(req.crmUser), status: ACTIVE } }, _count: { _all: true } }),
  ]);
  const byShift = new Map(counts.map((c) => [c.shift_id, c._count._all]));
  return res.json({ items: items.map((shift) => ({ ...shift, employee_count: byShift.get(shift.id) || 0 })) });
}));
router.post('/shifts', can('attendance', 'canCreate'), handle(async (req, res) => {
  const item = await crm.hrShift.create({ data: await readShift(req) });
  await audit(req, 'CREATE', 'HrShift', item.id, `Added the shift ${item.name}`);
  return res.status(201).json({ item });
}));
router.put('/shifts/:id', can('attendance', 'canEdit'), handle(async (req, res) => {
  const shift = await findShift(req.params.id);
  const input = await readShift(req, { partial: true });
  if ((input.start_time ?? shift.start_time) === (input.end_time ?? shift.end_time)) throw badRequest('A shift cannot end when it starts.');
  const item = await crm.hrShift.update({ where: { id: shift.id }, data: input });
  await audit(req, 'UPDATE', 'HrShift', item.id, `Changed the shift ${item.name}`);
  return res.json({ item });
}));
router.delete('/shifts/:id', can('attendance', 'canDelete'), handle(async (req, res) => {
  const shift = await findShift(req.params.id);
  if (await crm.hrShiftAssignment.count({ where: { shift_id: shift.id } })) throw conflict('People have worked in this shift, so it is kept for their salaries. Make it inactive instead.');
  await crm.hrShift.delete({ where: { id: shift.id } });
  await audit(req, 'DELETE', 'HrShift', shift.id, `Deleted the shift ${shift.name}`);
  return res.json({ success: true });
}));

/** Moves one person to a shift from a day on. Earlier days keep the shift they were worked in. */
async function assign(tx, employeeId, shiftId, from) {
  await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${employeeId} FOR UPDATE`;
  await tx.hrShiftAssignment.deleteMany({ where: { employee_id: employeeId, from_day: { gte: from } } });
  await tx.hrShiftAssignment.updateMany({ where: { employee_id: employeeId, OR: [{ to_day: null }, { to_day: { gte: from } }] }, data: { to_day: addDays(from, -1) } });
  return tx.hrShiftAssignment.create({ data: { employee_id: employeeId, shift_id: shiftId, from_day: from } });
}

router.get('/shifts/:id/employees', can('attendance'), handle(async (req, res) => {
  const shift = await findShift(req.params.id);
  const rows = await crm.hrShiftAssignment.findMany({ where: { shift_id: shift.id, ...onDay(dayOf(Date.now())), employee: { ...staffWhere(req.crmUser), status: ACTIVE } }, include: { employee: { select: PERSON } }, orderBy: { from_day: 'desc' } });
  return res.json({ items: rows.map((row) => ({ id: row.id, from_day: row.from_day, employee: toPerson(row.employee) })) });
}));
router.post('/shifts/:id/employees', can('attendance', 'canEdit'), handle(async (req, res) => {
  const shift = await findShift(req.params.id);
  if (!shift.active) throw badRequest('This shift is inactive.');
  const { employee_ids: ids, from_day: from } = parseFields(req.body, { employee_ids: f.list({ required: true, of: f.int({ min: 1 }), max: 500 }), from_day: dayField({ required: true }) });
  if (from < addDays(dayOf(Date.now()), -31)) throw badRequest('A shift can begin at most one month ago.');
  const people = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(req.crmUser), { id: { in: ids } }] }, select: { id: true } });
  if (people.length !== new Set(ids).size) throw badRequest('Some of the chosen employees were not found.');
  await crmTransaction(async (tx) => {
    for (const { id } of people.sort((a, b) => a.id - b.id)) {
      await assign(tx, id, shift.id, from);
      await notifyEmployee(tx, id, { title: 'New shift', body: `From ${from} you work in ${shift.name}, ${shift.start_time} to ${shift.end_time}.`, category: 'SHIFT', type: 'shift', id: shift.id });
    }
  });
  await audit(req, 'UPDATE', 'HrShift', shift.id, `Moved ${people.length} employees to ${shift.name} from ${from}`);
  return res.json({ success: true, count: people.length });
}));

router.get('/shift-requests', can('attendance'), handle(async (req, res) => res.json(await listRequests({ model: 'hrShiftRequest', user: req.crmUser, query: req.query, include: { shift: true } }))));
router.post('/shift-requests/:id/review', can('attendance', 'canEdit'), handle(async (req, res) => {
  const row = await review({ model: 'hrShiftRequest', id: req.params.id, user: req.crmUser, body: req.body, onApprove: (tx, request) => assign(tx, request.employee_id, request.shift_id, request.from_day) });
  await notifyEmployee(crm, row.employee_id, { ...decided(row, 'Shift change'), category: 'SHIFT', type: 'shift', id: row.shift_id });
  await audit(req, row.status, 'HrShiftRequest', row.id, `${row.status} the shift change of ${row.employee.name}`);
  return res.json({ item: row });
}));

module.exports = router;
