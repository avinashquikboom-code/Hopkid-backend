/** The HR dashboard and the stores as people and attendance, in the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp } = require('./support/oldApp');
const { dayOf } = require('../src/modules/hr/shared/day');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());

const today = dayOf(Date.now());

test('the employee home page counts tasks and leave, and lists the announcements', { skip }, async () => {
  const { asha } = app;
  const { stats, announcements } = await asha.get('/employee/dashboard/stats');
  assert.equal(stats.tasks.total, stats.tasks.completed + stats.tasks.pending);
  assert.ok(stats.leaves.pendingRequests >= 0);
  for (const key of ['casualRemaining', 'sickRemaining', 'earnedRemaining']) assert.ok(Number.isInteger(stats.leaves.balances[key]) && stats.leaves.balances[key] >= 0);
  assert.ok(Array.isArray(announcements) && announcements.length <= 3);
});

test('a store manager sees only their own store', { skip }, async () => {
  const { ravi, stores } = app;
  assert.equal((await ravi.try('GET', '/mobile/store/all')).status, 200);
  const codes = [];
  for (const store of stores.slice(0, 5)) codes.push((await ravi.try('GET', `/mobile/store/dashboard?storeId=${store.id}`)).status);
  assert.ok(codes.includes(403), 'other stores are refused');
  assert.ok(codes.includes(200), 'their own store is served');
});

test('the HR dashboard counts the staff and the week, and only HR sees it', { skip }, async () => {
  const { hr, asha } = app;
  const { data } = await hr.get('/hr/stats');
  assert.ok(data.totalEmployees >= 2 && data.activeEmployees >= 2);
  assert.equal(data.attendanceRate, data.activeEmployees ? Math.round((data.presentToday / data.activeEmployees) * 100) : 0);
  assert.equal(data.hiringGrowth.length, 6);
  assert.ok(data.hiringGrowth.every((row) => typeof row.name === 'string' && typeof row.hires === 'number'));
  assert.match(data.onboardingRate, /%$/);
  assert.equal((await asha.try('GET', '/hr/stats')).status, 403);
});

test('the staff list carries each person with their shift, in pages', { skip }, async () => {
  const { hr, asha, ravi, stores } = app;
  const { employees, pagination } = await hr.get(`/hr/employees?limit=500&branch_id=${stores[0].id}`);
  const mine = employees.find((e) => e.id === String(asha.id));
  assert.ok(mine);
  assert.match(mine.fullName, /^Asha /);
  assert.deepEqual([typeof mine.shift.startTime, mine.shift.workingDays.length > 0], ['string', true]);
  assert.ok(!employees.some((e) => e.id === String(ravi.id)), 'Ravi works in the other store');
  assert.ok(pagination.total >= 1);
  assert.equal((await hr.get('/hr/employees?limit=1&offset=0')).employees.length, 1);
  assert.equal((await asha.try('GET', '/hr/employees')).status, 403);
});

test('a store dashboard counts its people, attendance and pending requests', { skip }, async () => {
  const { hr, stores } = app;
  const store = stores[0];
  const { storeId, storeName, presentEmployees, absentEmployees, lateEmployees, totalEmployees, pendingLeaves, pendingExpenses, attendanceSummary } = (await hr.get(`/mobile/store/dashboard?storeId=${store.id}`)).data;
  assert.equal(storeId, String(store.id));
  assert.equal(storeName, store.name);
  assert.equal(presentEmployees + absentEmployees, totalEmployees);
  assert.ok(lateEmployees <= presentEmployees && pendingLeaves >= 0 && pendingExpenses >= 0);
  assert.equal(attendanceSummary.length, 7);
  assert.equal(attendanceSummary.at(-1).date, today);
  assert.ok(totalEmployees >= 1);
});

test('the store list and the store people come in the shape of the app', { skip }, async () => {
  const { hr, asha, stores } = app;
  const { stores: all } = await hr.get('/mobile/store/all');
  assert.ok(all.some((s) => s.id === String(stores[0].id) && s.status === 'active' && typeof s.storeCode === 'string'));
  const { employees, totalCount, currentPage, totalPages } = await hr.get(`/mobile/store/employees?storeId=${stores[0].id}&limit=5&search=Asha`);
  assert.equal(currentPage, 1);
  assert.ok(totalPages >= 1 && totalCount >= 1);
  assert.ok(employees.some((e) => e.id === String(asha.id) && ['present', 'late', 'not_punched'].includes(e.attendanceStatus)));
});

test('a store manager sees only their own store', { skip }, async () => {
  const { asha, stores } = app;
  const other = stores[1];
  assert.equal((await asha.try('GET', `/mobile/store/dashboard?storeId=${other.id}`)).status, 403);
  const { stores: own } = await asha.get('/mobile/store/all');
  assert.ok(own.length >= 1 && own.every((s) => s.id === String(stores[0].id)));
});
