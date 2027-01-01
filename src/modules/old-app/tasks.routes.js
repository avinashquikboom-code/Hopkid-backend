/** Tasks, messages, papers and policies. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, notFound } = require('../../common/http/errors');
const { idOf } = require('../../common/validators/fields');
const { searchIn } = require('../crm/shared/records');
const { PERSON, audit, can, nameOf, staffWhere } = require('../hr/shared/access');
const { forBranch } = require('../hr/engagement/engagement.routes');
const { dayOf, momentOf } = require('../hr/shared/day');
const tasks = require('../hr/tasks/tasks.service');
const { MONTHS } = require('./payroll.service');
const { changes, dayFrom, fileUrl, isHr, iso, keepFile, listOf, mine, moment, pageOf, pagination, requestsOf, signedIn } = require('./shared');

const router = express.Router();

// Tasks -----------------------------------------------------------------------------------------

const SHOWN = { TODO: 'todo', IN_PROGRESS: 'inProgress', IN_REVIEW: 'inProgress', DONE: 'completed', CANCELLED: 'cancelled' };
const ASKED = { todo: 'TODO', pending: 'TODO', inprogress: 'IN_PROGRESS', in_progress: 'IN_PROGRESS', completed: 'DONE', done: 'DONE', cancelled: 'CANCELLED' };
const OPEN_FIRST = {
  waitsWhen: { status: { notIn: ['DONE', 'CANCELLED'] } }, orderBy: [{ due_day: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
  include: { employee: { select: { ...PERSON, userId: true } }, updates: { where: { comment: { not: null }, NOT: { old_status: null, new_status: 'TODO' } }, orderBy: { id: 'desc' }, take: 10, select: { actor_id: true, comment: true } } },
};
/** The app calls a task overdue from the moment of its due date, so that is the end of the day. */
const endOf = (day) => iso(momentOf(day || dayOf(Date.now()), '23:59'));

function presentTask(req, { employee, updates, ...row }) {
  const photos = (row.photo_file_ids.length ? row.photo_file_ids : [row.photo_file_id].filter(Boolean)).map((id) => fileUrl(req, id));
  return {
    id: String(row.id), title: row.title, description: row.description || '', assignedToId: String(row.employee_id), assignedToName: nameOf(employee), assignedById: String(row.assigned_by_id ?? ''), assignedByName: row.assigned_by_name || 'Manager', projectName: row.project || 'General', dueDate: endOf(row.due_day),
    createdAt: iso(row.createdAt), completedAt: iso(row.completed_at), status: SHOWN[row.status], priority: row.priority === 'URGENT' ? 'high' : row.priority.toLowerCase(), requiresPhoto: row.requires_photo, photoUrl: photos[0] ?? null, photoUrls: photos,
    hrRemark: updates.find((update) => update.actor_id !== employee.userId)?.comment ?? null, lastComment: updates[0]?.comment ?? null,
  };
}
const taskOf = async (req, id) => presentTask(req, await crm.hrTask.findUnique({ where: { id }, include: OPEN_FIRST.include }));
async function sendTasks(req, res, where) {
  const { rows, pagination: page } = await requestsOf('hrTask', { limit: req.query.limit, offset: req.query.offset, page: req.query.page }, { ...OPEN_FIRST, where });
  return res.json({ success: true, tasks: rows.map((row) => presentTask(req, row)), pagination: page });
}

router.get('/employee/tasks', ...mine('tasks'), handle((req, res) => sendTasks(req, res, { employee_id: req.employee.id })));
router.put('/employee/tasks/:id', ...mine('tasks'), changes, handle(async (req, res) => {
  const { employee, crmUser } = req;
  const { status, comment, photoUrl, photoUrls } = req.body || {};
  const where = tasks.mine(employee, req.params.id);
  await tasks.find(where);
  const sent = (Array.isArray(photoUrls) && photoUrls.length ? photoUrls : [photoUrl]).filter((photo) => typeof photo === 'string' && photo.startsWith('data:'));
  if (sent.length > 10) throw badRequest('A task can have at most 10 photos.');
  const files = [];
  for (const photo of sent) files.push(await keepFile(photo, { employee, userId: crmUser.id, name: 'task', imagesOnly: true }));
  const text = typeof comment === 'string' ? comment.trim() : '';
  try {
    const { id } = await tasks.addUpdate({ id: crmUser.id, name: nameOf(employee) }, where, { ...(status ? { status: ASKED[String(status).toLowerCase()] ?? status } : {}), ...(text ? { comment: text } : {}), ...(files.length ? { photo_file_ids: files } : {}) }, { employee });
    return res.json({ success: true, message: 'Task updated successfully', task: await taskOf(req, id) });
  } catch (err) {
    await crm.hrFile.deleteMany({ where: { id: { in: files } } });
    throw err;
  }
}));

router.get('/hr/tasks', signedIn, can('tasks'), handle((req, res) => sendTasks(req, res, { employee: staffWhere(req.crmUser) })));
router.post('/hr/tasks', signedIn, can('tasks', 'canCreate'), changes, handle(async (req, res) => {
  const { title, description, assignedToId, projectName, dueDate, priority, requiresPhoto } = req.body || {};
  const item = await tasks.create(req.crmUser, { title, employee_id: assignedToId, description: description || null, project: projectName || null, due_day: dayFrom(dueDate) ?? null, priority: String(priority || 'medium').toUpperCase(), requires_photo: requiresPhoto === true });
  await audit(req, 'CREATE', 'HrTask', item.id, `Gave ${item.employee.name} the task ${item.title}`);
  return res.status(201).json({ success: true, message: 'Task created successfully', task: await taskOf(req, item.id) });
}));

// Messages --------------------------------------------------------------------------------------

/** HR gets messages about requests in the bell of the panel. The app shows them in the same list, and opens the page of the request. */
const ABOUT = [
  [/^leave/i, 'LEAVE'], [/correction/i, 'ATTENDANCE_CORRECTION'], [/^remote work/i, 'REMOTE_WORK'], [/^(overtime|attendance)/i, 'ATTENDANCE'], [/^shift/i, 'SHIFT'], [/^expense/i, 'EXPENSE'], [/^rkd/i, 'RKD'], [/^salary advance/i, 'ADVANCE'], [/^bank/i, 'BANK'], [/^access/i, 'ACCESS'], [/^task/i, 'TASK'],
];
const presentForHr = (row) => {
  const about = ABOUT.find(([title]) => title.test(row.title))?.[1] || 'GENERAL';
  return { id: `hr-${row.id}`, title: row.title, body: row.message, message: row.message, category: about, type: about, createdAt: iso(row.createdAt), isRead: row.is_read === 1, actionType: about, actionId: null, imageUrl: null, actionUrl: null, campaignId: null };
};
const WITH_CAMPAIGN = { campaign: { select: { image_file_id: true, link: true } } };
const presentNotice = (req, row) => ({
  id: String(row.id), title: row.title, body: row.body, message: row.body, category: row.category, type: (row.target_type || row.category).toUpperCase(), createdAt: iso(row.createdAt), isRead: Boolean(row.read_at), actionType: (row.target_type || 'GENERAL').toUpperCase(), actionId: row.target_id === null ? null : String(row.target_id),
  imageUrl: fileUrl(req, row.campaign?.image_file_id), actionUrl: row.campaign?.link ?? null, campaignId: row.campaign_id === null ? null : String(row.campaign_id),
});
/** Who reads: an employee, somebody of HR, or both. */
const reader = handle(async (req, _res, next) => {
  req.employee = await crm.crmEmployee.findFirst({ where: { userId: req.crmUser.id }, select: { id: true } });
  req.boxes = { own: req.employee && { employee_id: req.employee.id }, hr: isHr(req.crmUser) && { userId: req.crmUser.id, type: 'HR' } };
  next();
});

router.get('/mobile/notifications', signedIn, reader, handle(async (req, res) => {
  const { own, hr } = req.boxes;
  const paging = pageOf(req.query, { limit: 100 });
  // Both lists run from new to old, so the page is somewhere in the first rows of each.
  const first = { orderBy: { id: 'desc' }, take: paging.offset + paging.limit };
  const [notices, forHr, ...counts] = await Promise.all([
    own ? crm.hrNotification.findMany({ where: own, include: WITH_CAMPAIGN, ...first }) : [], hr ? crm.crmNotification.findMany({ where: hr, ...first }) : [],
    own ? crm.hrNotification.count({ where: own }) : 0, hr ? crm.crmNotification.count({ where: hr }) : 0, own ? crm.hrNotification.count({ where: { ...own, read_at: null } }) : 0, hr ? crm.crmNotification.count({ where: { ...hr, is_read: 0 } }) : 0,
  ]);
  const notifications = [...notices.map((row) => presentNotice(req, row)), ...forHr.map(presentForHr)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(paging.offset, paging.offset + paging.limit);
  return res.json({ success: true, data: { notifications, unreadCount: counts[2] + counts[3], pagination: pagination(paging, counts[0] + counts[1]) } });
}));

/** The message of a campaign that this person got. */
router.get('/mobile/notifications/campaigns/:id', ...mine(), handle(async (req, res) => {
  const row = await crm.hrNotification.findFirst({ where: { employee_id: req.employee.id, campaign_id: idOf(req.params.id) }, include: WITH_CAMPAIGN });
  if (!row) throw notFound('Campaign not found');
  return res.json({ success: true, data: presentNotice(req, row) });
}));

const markRead = async ({ own, hr }, isRead, id) => {
  const ofHr = /^hr-(\d+)$/.exec(id || '')?.[1];
  const changed = await Promise.all([
    own && !ofHr && crm.hrNotification.updateMany({ where: { ...own, ...(id ? { id: idOf(id) } : { read_at: null }) }, data: { read_at: isRead ? new Date() : null } }),
    hr && (ofHr || !id) && crm.crmNotification.updateMany({ where: { ...hr, ...(id ? { id: idOf(ofHr) } : { is_read: 0 }) }, data: { is_read: isRead ? 1 : 0 } }),
  ]);
  const count = changed.reduce((sum, result) => sum + (result?.count || 0), 0);
  if (id && !count) throw notFound('Notification not found');
  return count;
};
router.put('/mobile/notifications/read-all', signedIn, reader, handle(async (req, res) => res.json({ success: true, message: 'All notifications marked as read', count: await markRead(req.boxes, true) })));
for (const [path, isRead] of [['read', true], ['unread', false]]) {
  router.put(`/mobile/notifications/:id/${path}`, signedIn, reader, handle(async (req, res) => {
    await markRead(req.boxes, isRead, req.params.id);
    return res.json({ success: true, message: `Notification marked as ${path}` });
  }));
}
/** The phone reports that a message arrived. Nobody reads that here, and the app does not wait for it. */
router.all('/mobile/notifications/:id/ack', signedIn, (_req, res) => res.json({ success: true }));

// Papers and policies ---------------------------------------------------------------------------

const sizeOf = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
router.get('/employee/documents', ...mine('documents'), handle(async (req, res) => {
  const { rows, pagination: page } = await listOf('hrDocument', req.query, { where: { OR: [{ employee_id: null }, { employee_id: req.employee.id }] }, orderBy: { id: 'desc' }, limit: 100 });
  const [files, slips] = await Promise.all([
    crm.hrFile.findMany({ where: { id: { in: rows.map((row) => row.file_id) } }, select: { id: true, size: true } }),
    page.offset ? [] : crm.hrPayslip.findMany({ where: { employee_id: req.employee.id }, select: { id: true, month: true, year: true, approved_at: true, createdAt: true }, orderBy: [{ year: 'desc' }, { month: 'desc' }], take: 24 }),
  ]);
  const sizes = new Map(files.map((file) => [file.id, file.size]));
  return res.json({
    success: true,
    documents: [
      // The app can only open payslips. It sends the id to the payslip download.
      ...slips.map((slip) => ({ id: String(slip.id), title: `Payslip ${MONTHS[slip.month - 1]} ${slip.year}`, type: 'payslip', date: iso(slip.approved_at || slip.createdAt), fileSize: 'PDF', period: `${MONTHS[slip.month - 1]} ${slip.year}` })),
      ...rows.map((row) => ({ id: `document-${row.id}`, title: row.title, type: row.type.toLowerCase(), date: iso(row.createdAt), fileSize: sizeOf(sizes.get(row.file_id) || 0), period: '', fileUrl: fileUrl(req, row.file_id) })),
    ],
    pagination: page,
  });
}));

router.get('/mobile/policies', ...mine(), handle(async (req, res) => {
  const category = String(req.query.type || req.query.category || 'ALL').toUpperCase();
  const search = String(req.query.search || '').trim().slice(0, 100);
  const { rows, pagination: page } = await listOf('hrGuideline', req.query, {
    where: { AND: [{ kind: 'POLICY', active: true }, forBranch(req.employee.branchId), category === 'ALL' ? {} : { category: { equals: category, mode: 'insensitive' } }, search ? searchIn(search, 'title', 'content') : {}] }, orderBy: [{ priority: 'desc' }, { id: 'desc' }], limit: 100,
  });
  return res.json({
    success: true, pagination: page,
    policies: rows.map((row) => ({ id: row.id, title: row.title, category: row.category.toUpperCase(), description: '', content: row.content, effectiveDate: moment(row.effective_day), documentUrl: null, status: 'ACTIVE', createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) })),
  });
}));

module.exports = router;
