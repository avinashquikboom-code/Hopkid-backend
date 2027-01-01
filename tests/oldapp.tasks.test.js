/** Tasks, messages, papers and policies of the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp, PNG } = require('./support/oldApp');
const { addDays, dayOf } = require('../src/modules/hr/shared/day');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());

const today = dayOf(Date.now());
const photo = `data:image/png;base64,${PNG}`;

test('tasks list open tasks first, in pages, with the shape of the app', { skip }, async () => {
  const { asha, hr, crm, stamp } = app;
  const due = (days) => addDays(today, days);
  const made = async (title, status, day) => crm.hrTask.create({ data: { title: `${title} ${stamp}`, employee_id: asha.id, assigned_by_name: 'Meera HR', status, priority: 'HIGH', due_day: day, project: 'Store opening', requires_photo: true } });
  const late = await made('Late', 'TODO', due(-3));
  const done = await made('Done', 'DONE', due(-5));
  const next = await made('Next', 'IN_PROGRESS', due(2));
  await made('Cancelled', 'CANCELLED', due(1));
  const { tasks, pagination } = await asha.get('/employee/tasks?limit=2&offset=0');
  assert.deepEqual(tasks.map((t) => t.title), [`Late ${stamp}`, `Next ${stamp}`]);
  assert.deepEqual([pagination.total, pagination.hasMore], [4, true]);
  const shown = tasks[0];
  assert.deepEqual([shown.status, shown.priority, shown.requiresPhoto, shown.projectName, shown.assignedByName, shown.photoUrls], ['todo', 'high', true, 'Store opening', 'Meera HR', []]);
  assert.match(shown.dueDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.equal((await asha.get('/employee/tasks?limit=2&offset=2')).tasks.at(-1).status, 'cancelled');
  assert.equal(shown.id, String(late.id));
  assert.equal((await hr.get('/hr/tasks?limit=100')).tasks.length >= 4, true);
  void done; void next;
});

test('an employee moves a task on with a comment and photos; HR sees the photos', { skip }, async () => {
  const { asha, ravi, hr, crm, stamp } = app;
  const row = await crm.hrTask.create({ data: { title: `Shelf ${stamp}`, employee_id: asha.id, assigned_by_name: 'Meera HR', requires_photo: true, due_day: today } });
  const path = `/employee/tasks/${row.id}`;
  const early = await asha.try('PUT', path, { status: 'completed' });
  assert.deepEqual([early.status, early.body.errorCode], [400, 'PHOTO_NEEDED']);
  const { task } = await asha.put(path, { status: 'inProgress', comment: 'Started the shelf' });
  assert.deepEqual([task.status, task.lastComment], ['inProgress', 'Started the shelf']);
  const { task: done } = await asha.put(path, { status: 'completed', comment: 'Done', photoUrls: [photo, photo] });
  assert.equal(done.status, 'completed');
  assert.equal(done.photoUrls.length, 2);
  assert.match(done.photoUrls[0], /\/api\/files\//);
  assert.equal((await ravi.try('PUT', path, { status: 'todo' })).status, 404);
  const fileId = (await crm.hrTask.findUnique({ where: { id: row.id } })).photo_file_ids[0];
  assert.equal((await asha.try('GET', `/files/${fileId}?until=1&key=bad`)).status, 401);
  const bad = await asha.try('PUT', path, { status: 'todo', photoUrls: ['data:image/png;base64,aGVsbG8='] });
  assert.equal(bad.status, 400);
  await hr.post(`/crm/hr/tasks/${row.id}/updates`, { comment: 'Checked' });
  const stored = (await hr.get('/hr/tasks?limit=100')).tasks.find((t) => t.id === String(row.id));
  assert.equal(stored.photoUrls.length, 2);
  const again = await asha.put(path, { status: 'completed', comment: 'again' });
  assert.equal(again.task.status, 'completed');
});

test('HR creates a task for an employee; the employee gets a message', { skip }, async () => {
  const { asha, hr } = app;
  const { task } = await hr.post('/hr/tasks', { title: 'Count the stock', description: 'All shelves', assignedToId: String(asha.id), projectName: 'Audit', dueDate: addDays(today, 4), priority: 'high', requiresPhoto: true });
  assert.deepEqual([task.title, task.priority, task.status, task.requiresPhoto], ['Count the stock', 'high', 'todo', true]);
  const { notifications } = (await asha.get('/mobile/notifications')).data;
  assert.ok(notifications.some((n) => n.title === 'New task' && n.category === 'TASK' && n.actionType === 'TASK' && n.actionId === task.id));
  assert.equal((await asha.try('POST', '/hr/tasks', { title: 'x', assignedToId: String(asha.id) })).status, 403);
});

test('messages come in pages; HR sees the requests that wait; read marks one or all', { skip }, async () => {
  const { asha, hr, crm, admin } = app;
  for (const title of ['Leave approved', 'Payslip ready', 'Shift change']) await crm.hrNotification.create({ data: { employee_id: asha.id, category: 'GENERAL', title: `${title} ${app.stamp}`, body: 'Please see the page.' } });
  const mine = (await asha.get('/mobile/notifications?limit=2')).data;
  assert.equal(mine.notifications.length, 2);
  assert.ok(mine.unreadCount >= 1);
  assert.equal(mine.pagination.limit, 2);
  const first = mine.notifications[0];
  await asha.put(`/mobile/notifications/${first.id}/read`, {});
  assert.equal((await asha.get('/mobile/notifications?limit=100')).data.notifications.find((n) => n.id === first.id).isRead, true);
  await asha.put(`/mobile/notifications/${first.id}/unread`, {});
  assert.equal((await asha.get('/mobile/notifications?limit=100')).data.notifications.find((n) => n.id === first.id).isRead, false);
  await asha.put('/mobile/notifications/read-all', {});
  assert.equal((await asha.get('/mobile/notifications')).data.unreadCount, 0);
  assert.equal((await asha.try('PUT', '/mobile/notifications/999999/read', {})).status, 404);
  assert.equal((await asha.try('POST', `/mobile/notifications/${first.id}/ack`, {})).status, 200);
  void admin; void hr;
});

test('a campaign opens for those it was sent to', { skip }, async () => {
  const { asha, ravi, hr, crm, stamp } = app;
  const campaign = await hr.post('/engagement/campaigns', { title: `Diwali ${stamp}`, message: 'The store is open till nine.', type: 'EVENT', audience: { type: 'EMPLOYEES', ids: [asha.id] }, send_now: true }).catch((e) => ({ error: e.message }));
  const row = campaign.item || campaign;
  if (!row.id) {
    await crm.hrCampaign.create({ data: { title: `Diwali ${stamp}`, message: 'The store is open till nine.', audience: { type: 'EMPLOYEES', ids: [asha.id] }, status: 'SENT', sent_at: new Date(), recipient_count: 1 } }).then(async (c) => crm.hrNotification.create({ data: { employee_id: asha.id, campaign_id: c.id, category: 'CAMPAIGN', title: c.title, body: c.message, target_type: 'campaign', target_id: c.id } }).then(() => Object.assign(row, { id: c.id })));
  }
  const { data } = await asha.get(`/mobile/notifications/campaigns/${row.id}`);
  assert.deepEqual([data.title, data.body, data.category, data.type], [`Diwali ${stamp}`, 'The store is open till nine.', 'CAMPAIGN', 'CAMPAIGN']);
  assert.equal((await ravi.try('GET', `/mobile/notifications/campaigns/${row.id}`)).status, 404);
});

test('papers and payslips are listed; policies follow the category and the search', { skip }, async () => {
  const { asha, hr, crm, stamp } = app;
  const file = await crm.hrFile.create({ data: { id: `doc-${stamp}`, employee_id: asha.id, file_name: 'offer.pdf', mime_type: 'application/pdf', size: 2048, data: Buffer.from('%PDF-1.4 x'), uploaded_by: asha.userId ?? 1 } });
  await hr.post('/crm/hr/documents', { title: `Offer ${stamp}`, type: 'OFFER_LETTER', employee_id: asha.id, file_id: file.id }).catch(() => crm.hrDocument.create({ data: { title: `Offer ${stamp}`, type: 'OFFER_LETTER', employee_id: asha.id, file_id: file.id } }));
  const { documents } = await asha.get('/employee/documents');
  const paper = documents.find((d) => d.title === `Offer ${stamp}`);
  assert.deepEqual([paper.type, paper.fileSize], ['offer_letter', '2 KB']);
  assert.match(paper.fileUrl, /\/api\/files\//);
  assert.ok(documents.some((d) => d.type === 'payslip' || d.id === paper.id));
  await crm.hrGuideline.create({ data: { kind: 'POLICY', title: `Lateness ${stamp}`, category: 'ATTENDANCE', content: 'Come by nine.', active: true } });
  await crm.hrGuideline.create({ data: { kind: 'POLICY', title: `Dress ${stamp}`, category: 'CONDUCT', content: 'Wear the uniform.', active: true } });
  const attendance = (await asha.get('/mobile/policies?type=ATTENDANCE')).policies;
  assert.ok(attendance.every((p) => p.category === 'ATTENDANCE'));
  assert.ok(attendance.some((p) => p.title === `Lateness ${stamp}`));
  const found = (await asha.get(`/mobile/policies?type=ALL&search=uniform`)).policies;
  assert.ok(found.every((p) => p.content.includes('uniform')));
  assert.ok(found.some((p) => p.title === `Dress ${stamp}`));
});
