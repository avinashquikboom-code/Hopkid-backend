/** Leave, holidays, shifts, remote work and the home page of the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp } = require('./support/oldApp');
const { addDays, dayOf, weekdayOf } = require('../src/modules/hr/shared/day');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());

const today = dayOf(Date.now());
/** A working day some weeks from now. Each test uses its own. */
const weekday = (weeks, wanted = 2) => addDays(today, weeks * 7 + wanted - weekdayOf(today));
// The phone writes its own clock, without a zone.
const asked = (from, to = from, more = {}) => ({ type: 'CASUAL', fromDate: `${from}T00:00:00.000`, toDate: `${to}T00:00:00.000`, reason: 'Trip', leaveCategory: 'PLANNED', ...more });

test('an employee asks for leave, HR approves it, and the balance goes down', { skip }, async () => {
  const { asha, ravi, hr } = app;
  const day = weekday(3);
  const { data } = await asha.post('/employee/leaves', asked(day, addDays(day, 1)));
  assert.deepEqual([data.status, data.fromDate, data.toDate, data.days], ['PENDING', day, addDays(day, 1), 2]);
  assert.equal((await asha.try('POST', '/employee/leaves', asked(day))).status, 409);
  const { leaveRequests, summary } = (await hr.get('/mobile/leave/hr/requests')).data;
  const row = leaveRequests.find((r) => r.id === data.id);
  assert.deepEqual([row.employee.id, row.employee.firstName, row.status], [String(asha.id), 'Asha', 'PENDING']);
  assert.ok(summary.pending >= 1);
  assert.equal((await asha.try('GET', '/mobile/leave/hr/requests')).status, 403);
  assert.equal((await asha.try('POST', `/mobile/leave/hr/${data.id}/approve`, {})).status, 403);
  const approve = () => hr.post(`/mobile/leave/hr/${data.id}/approve`, { reviewerName: 'Somebody', reviewNote: 'Approved' });
  const done = (await approve()).data;
  // The name is the one of the account, not the one that was sent.
  assert.deepEqual([done.status, done.reviewedBy], ['APPROVED', 'Meera HR']);
  assert.equal((await approve()).data.status, 'APPROVED');
  assert.equal((await hr.try('POST', `/mobile/leave/hr/${data.id}/reject`, {})).status, 409);
  const mine = (await asha.get('/mobile/leave/my-leaves')).data;
  if (day.slice(0, 4) === today.slice(0, 4)) assert.deepEqual(mine.leaveBalances.casual, { total: 12, used: 2, remaining: 10 });
  assert.deepEqual([mine.leaveRequests[0].id, mine.leaveRequests[0].status], [data.id, 'APPROVED']);
  assert.equal((await ravi.get('/mobile/leave/my-leaves')).data.leaveRequests.length, 0);
  assert.equal((await ravi.try('POST', `/employee/leaves/${data.id}/cancel`, {})).status, 404);
  assert.equal((await asha.post(`/employee/leaves/${data.id}/cancel`, { reason: 'Changed' })).data.status, 'CANCELLED');
  assert.equal((await asha.get('/mobile/leave/my-leaves')).data.leaveBalances.casual.used, 0);
});

test('half days never break the balance, which the app reads as whole numbers', { skip }, async () => {
  const { ravi, hr, crm } = app;
  await crm.hrLeaveBalance.create({ data: { employee_id: ravi.id, year: Number(today.slice(0, 4)), type: 'SICK', total: 10, used: 2.5 } });
  assert.deepEqual((await ravi.get('/mobile/leave/my-leaves')).data.leaveBalances.sick, { total: 10, used: 3, remaining: 7 });
  const { data } = await ravi.post('/employee/leaves', asked(weekday(4), undefined, { type: 'UNPAID', leaveCategory: 'UNPLANNED' }));
  assert.match(data.reason, /^Unplanned\. /);
  const rejected = (await hr.post(`/mobile/leave/hr/${data.id}/reject`, { reviewNote: 'Too busy' })).data;
  assert.deepEqual([rejected.status, rejected.reviewNote], ['REJECTED', 'Too busy']);
});

test('requests that wait come first and lists are cut into pages', { skip }, async () => {
  const { asha, hr, crm } = app;
  const first = await crm.hrLeaveRequest.create({ data: { employee_id: asha.id, type: 'CASUAL', from_day: weekday(20), to_day: weekday(20), days: 1, reason: 'Waiting' } });
  await crm.hrLeaveRequest.createMany({ data: Array.from({ length: 5 }, () => ({ employee_id: asha.id, type: 'CASUAL', from_day: weekday(21), to_day: weekday(21), days: 1, reason: 'Done', status: 'REJECTED' })) });
  const seen = [];
  for (let offset = 0, more = true; more; offset += 2) {
    const { leaveRequests, pagination } = (await hr.get(`/mobile/leave/hr/requests?employeeId=${asha.id}&limit=2&offset=${offset}`)).data;
    seen.push(...leaveRequests);
    more = pagination.hasMore;
  }
  assert.equal(seen[0].id, String(first.id));
  assert.equal(new Set(seen.map((row) => row.id)).size, await crm.hrLeaveRequest.count({ where: { employee_id: asha.id } }));
  assert.equal((await asha.get('/mobile/leave/my-leaves?limit=3')).data.leaveRequests.length, 3);
});

test('leave reports are PDFs, and the one of HR opens with a token in the address', { skip }, async () => {
  const { guest, asha, hr } = app;
  const own = await asha.try('GET', '/mobile/leave/my-report/download');
  assert.deepEqual([own.status, own.headers.get('content-type')], [200, 'application/pdf']);
  const all = await guest.try('GET', `/mobile/leave/report/download?token=${hr.token}`);
  assert.equal(all.status, 200);
  assert.match(all.text, /^%PDF/);
  assert.equal((await guest.try('GET', `/mobile/leave/report/download?token=${asha.token}`)).status, 403);
});
  const own = await open('/mobile/leave/my-report/download', { authorization: `Bearer ${asha.token}` });
  assert.deepEqual([own.status, own.headers.get('content-type')], [200, 'application/pdf']);
  const all = await open(`/mobile/leave/report/download?token=${hr.token}`);
  assert.equal(all.status, 200);
  assert.match(Buffer.from(await all.arrayBuffer()).toString('latin1'), /^%PDF/);
  assert.equal((await open(`/mobile/leave/report/download?token=${asha.token}`)).status, 403);
});

test('shifts, guidelines and a change of shift', { skip }, async () => {
  const { asha, ravi, admin, stores, stamp } = app;
  const general = (await asha.get('/employee/shifts')).assignment;
  assert.deepEqual([general.shift.name, general.shift.workingDays[0], general.shift.workingDays.length], ['General', 'Mon', 6]);
  const make = async (name, more) => (await admin.post('/crm/hr/shifts', { name, start_time: '12:00', end_time: '21:00', working_days: [7, 1, 2, 3, 4, 5], ...more })).item;
  const late = await make(`Late ${stamp}`);
  await make(`Pune only ${stamp}`, { branch_id: stores[1].id });
  const names = async (who) => (await who.get('/shifts')).data.map((row) => row.name).filter((name) => name.includes(stamp));
  assert.deepEqual(await names(asha), [late.name]);
  assert.equal((await names(ravi)).length, 2);
  assert.equal((await asha.try('POST', '/shift-requests', { requestedShift: `Pune only ${stamp}`, reason: 'Study' })).status, 400);
  const { data } = await asha.post('/shift-requests', { requestedShift: late.name, reason: 'Study' });
  assert.deepEqual([data.currentShift, data.requestedShift, data.status, data.effectiveFrom], ['General', late.name, 'PENDING', addDays(today, 1)]);
  await admin.post(`/crm/hr/shift-requests/${data.id}/review`, { decision: 'APPROVED' });
  const [mine] = (await asha.get('/shift-requests/my')).data;
  assert.equal(mine.status, 'APPROVED');
  assert.ok(mine.decidedAt && mine.decidedBy);
  await admin.post('/crm/hr/guidelines', { kind: 'SHIFT_RULE', title: `Rule ${stamp}`, content: 'Be on time', branch_id: stores[1].id });
  const rules = async (who) => (await who.get('/mobile/shift-rules')).data.find((row) => row.title === `Rule ${stamp}`);
  assert.equal((await rules(ravi)).isNew, true);
  assert.equal(await rules(asha), undefined);
});

test('remote work is asked for, sent again, approved and taken back', { skip }, async () => {
  const { asha, ravi, hr } = app;
  const day = addDays(today, 40);
  const apply = (body) => ({ fromDate: day, toDate: addDays(day, 1), reason: 'Home', ...body });
  const first = (await asha.post('/mobile/remote-work/apply', apply())).data;
  assert.deepEqual([first.status, first.fromDate], ['PENDING', `${day}T00:00:00.000Z`]);
  assert.equal((await hr.patch(`/hr/remote-work/${first.id}`, { status: 'REJECTED' })).data.reviewNote, 'Rejected by HR');
  assert.equal((await ravi.try('POST', '/mobile/remote-work/apply', apply({ requestId: first.id }))).status, 404);
  const second = (await asha.post('/mobile/remote-work/apply', apply({ requestId: first.id, reason: 'The plumber comes' }))).data;
  const third = (await asha.post('/mobile/remote-work/apply', apply({ requestId: second.id, toDate: day }))).data;
  const listed = (await hr.get('/hr/remote-work/requests')).data.find((row) => row.id === third.id);
  assert.deepEqual([listed.employee.firstName, listed.status], ['Asha', 'PENDING']);
  for (let i = 0; i < 2; i += 1) assert.equal((await hr.patch(`/hr/remote-work/${third.id}`, { status: 'APPROVED' })).data.status, 'APPROVED');
  assert.equal((await asha.try('POST', '/mobile/remote-work/apply', apply({ requestId: third.id }))).status, 409);
  await hr.patch(`/hr/remote-work/${third.id}`, { status: 'REVOKED' });
  assert.deepEqual((await asha.get('/mobile/remote-work/my-requests')).data.map((row) => row.status), ['REJECTED', 'CANCELLED', 'REJECTED']);
  assert.equal((await asha.try('GET', '/hr/remote-work/requests')).status, 403);
});

test('the home page shows the next shift, holiday, leave and news', { skip }, async () => {
  const { ravi, admin, crm, stamp } = app;
  const day = addDays(today, 1);
  const holiday = await crm.hrHoliday.create({ data: { day: today, name: `Fair ${stamp}` } });
  const { holidays } = await ravi.get('/holidays');
  assert.ok(holidays.some((row) => row.date === today && row.name === holiday.name));
  assert.ok((await ravi.get('/employee/holidays')).holidays.some((row) => row.id === String(holiday.id)));
  await admin.post('/crm/hr/campaigns', { title: 'New season', message: 'Come and see', type: 'EVENT', audience: { type: 'EMPLOYEES', ids: [ravi.id] }, send_now: true });
  const { data } = await ravi.get('/mobile/dashboard/upcoming');
  assert.equal(data.upcomingHoliday.date, today);
  assert.ok(data.upcomingShift.nextDate >= day && weekdayOf(data.upcomingShift.nextDate) !== 7);
  assert.deepEqual([data.latestAnnouncement.title, data.latestAnnouncement.category], ['New season', 'EVENT']);
  assert.equal(data.upcomingLeave, null);
  await crm.hrHoliday.delete({ where: { id: holiday.id } });
});
