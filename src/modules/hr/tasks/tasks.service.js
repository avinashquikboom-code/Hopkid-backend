const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { searchIn } = require('../../crm/shared/records');
const { PERSON, staffWhere, withPerson, findStaff } = require('../shared/access');
const { dayField, dayOf } = require('../shared/day');
const { assertOwnFile } = require('../shared/files.service');
const { notifyEmployee } = require('../shared/notify');

const STATUSES = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE', 'CANCELLED'];
const CLOSED = ['DONE', 'CANCELLED'];
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const FIELDS = {
  title: f.string({ required: true, max: 200 }), description: f.string({ max: 3000, nullable: true }), project: f.string({ max: 120, nullable: true }), employee_id: f.int({ required: true, min: 1, message: 'Choose who does the task.' }),
  priority: f.oneOf(PRIORITIES), due_day: dayField({ nullable: true }), requires_photo: f.bool(),
};
const WITH_ALL = { employee: { select: PERSON }, updates: { orderBy: { id: 'desc' }, take: 100 } };
const present = (row) => ({ ...withPerson(row), is_overdue: !CLOSED.includes(row.status) && Boolean(row.due_day) && row.due_day < dayOf(Date.now()) });

function whereOf({ status, priority, search, due, project }) {
  const today = dayOf(Date.now());
  return {
    ...(STATUSES.includes(String(status).toUpperCase()) ? { status: String(status).toUpperCase() } : {}), ...(PRIORITIES.includes(String(priority).toUpperCase()) ? { priority: String(priority).toUpperCase() } : {}),
    ...(project ? { project: String(project) } : {}), ...(due === 'overdue' ? { due_day: { lt: today }, status: { notIn: CLOSED } } : due === 'today' ? { due_day: today } : {}), ...(search ? searchIn(String(search).slice(0, 100), 'title', 'project') : {}),
  };
}
async function list(scope, query, { own = false } = {}) {
  // The words of the search box look for tasks here and not for people.
  const { search, ...people } = query;
  const base = own ? { employee_id: scope.id } : { employee: staffWhere(scope, people) };
  const [{ rows, meta }, counts, overdue] = await Promise.all([
    findPage(crm.hrTask, query, { where: { AND: [base, whereOf(query)] }, include: { employee: { select: PERSON }, _count: { select: { updates: true } } }, orderBy: [{ due_day: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }], defaultLimit: 20, maxLimit: 200 }),
    crm.hrTask.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    crm.hrTask.count({ where: { AND: [base, whereOf({ due: 'overdue' })] } }),
  ]);
  return { items: rows.map(present), ...meta, counts: { ...Object.fromEntries(STATUSES.map((s) => [s, 0])), ...Object.fromEntries(counts.map((c) => [c.status, c._count._all])), OVERDUE: overdue } };
}
async function find(where, tx = crm) {
  const row = await tx.hrTask.findFirst({ where, include: WITH_ALL });
  if (!row) throw notFound('Task not found');
  return row;
}
const mine = (employee, id) => ({ id: idOf(id), employee_id: employee.id });
const ofStaff = (user, id) => ({ id: idOf(id), employee: staffWhere(user) });

async function create(user, body) {
  const input = parseFields(body, FIELDS);
  const employee = await findStaff(user, input.employee_id);
  const row = await crm.hrTask.create({ data: { ...input, assigned_by_id: user.id, assigned_by_name: user.name, updates: { create: { actor_id: user.id, actor_name: user.name, new_status: 'TODO', comment: 'Task created' } } }, include: WITH_ALL });
  await notifyEmployee(crm, employee.id, { title: 'New task', body: row.title, category: 'TASK', type: 'task', id: row.id });
  return present(row);
}
async function update(user, id, body) {
  const row = await find(ofStaff(user, id));
  const input = parseFields(body, FIELDS, { partial: true });
  if (input.employee_id && input.employee_id !== row.employee_id) await findStaff(user, input.employee_id);
  const saved = await crm.hrTask.update({ where: { id: row.id }, data: input, include: WITH_ALL });
  if (saved.employee_id !== row.employee_id) await notifyEmployee(crm, saved.employee_id, { title: 'New task', body: saved.title, category: 'TASK', type: 'task', id: saved.id });
  return present(saved);
}
async function remove(user, id) {
  const row = await find(ofStaff(user, id));
  await crm.hrTask.delete({ where: { id: row.id } });
  return row;
}

/** A new status, a comment, or both. HR can also close a task that was sent for review. */
async function addUpdate(actor, where, body, { employee } = {}) {
  const input = parseFields(body, { status: f.oneOf(STATUSES), comment: f.string({ max: 1000 }), photo_file_id: f.string({ max: 40 }), photo_file_ids: f.list({ of: f.string({ max: 40 }), max: 10 }) });
  const sent = input.photo_file_ids?.length ? input.photo_file_ids : [input.photo_file_id].filter(Boolean);
  if (!input.status && !input.comment && !sent.length) throw badRequest('Choose a status or write a comment.');
  const saved = await crmTransaction(async (tx) => {
    const row = await find(where, tx);
    const status = input.status && input.status !== row.status ? input.status : null;
    const photos = [];
    if (employee) for (const file of sent) photos.push(await assertOwnFile(file, employee.id, tx));
    if (employee && CLOSED.includes(row.status) && status) throw conflict('This task is already closed.');
    if (employee && status === 'CANCELLED') throw badRequest('Only HR can cancel a task.');
    if (status === 'DONE' && row.requires_photo && !row.photo_file_id && !photos.length) throw badRequest('Add a photo before you finish this task.', { code: 'PHOTO_NEEDED' });
    await tx.hrTask.update({ where: { id: row.id }, data: { ...(status ? { status, completed_at: status === 'DONE' ? new Date() : null } : {}), ...(photos.length ? { photo_file_id: photos[0], photo_file_ids: photos } : {}) } });
    await tx.hrTaskUpdate.create({ data: { task_id: row.id, actor_id: actor.id, actor_name: actor.name, old_status: status ? row.status : null, new_status: status, comment: input.comment ?? null } });
    return find({ id: row.id }, tx);
  });
  if (!employee) await notifyEmployee(crm, saved.employee_id, { title: 'Task updated', body: `${saved.title}${input.comment ? `: ${input.comment.slice(0, 200)}` : ''}`, category: 'TASK', type: 'task', id: saved.id });
  else if (saved.assigned_by_id && ['IN_REVIEW', 'DONE'].includes(input.status)) {
    await crm.crmNotification.create({ data: { userId: saved.assigned_by_id, type: 'HR', title: input.status === 'DONE' ? 'Task done' : 'Task to review', message: `${actor.name}: ${saved.title}` } });
  }
  return present(saved);
}

module.exports = { STATUSES, PRIORITIES, list, find, present, mine, ofStaff, create, update, remove, addUpdate };
