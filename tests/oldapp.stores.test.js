/** The HR dashboard, the stores and their performance in the old HRM app. */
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

test('a store dashboard adds up the bills of the day and the week', { skip }, async () => {
  const { hr, crm, stores, stamp, asha } = app;
  const store = stores[0];
  await crm.crmInvoice.create({ data: { invoice_no: `ST-${stamp}`, invoice_date: today, status: 'COMPLETED', items: [], total_amount: 700, paid_amount: 500, branch_id: store.id, branch_name: store.name, salesman_id: asha.id } });
  const { storeId, storeName, todaySales, todayRevenue, dailySalesSummary, attendanceSummary, totalEmployees } = (await hr.get(`/mobile/store/dashboard?storeId=${store.id}`)).data;
  assert.equal(storeId, String(store.id));
  assert.equal(storeName, store.name);
  assert.ok(todaySales >= 700 && todayRevenue >= 500);
  assert.equal(dailySalesSummary.length, 7);
  assert.equal(dailySalesSummary.at(-1).date, today);
  assert.equal(attendanceSummary.length, 7);
  assert.ok(totalEmployees >= 1);
});

test('the store list, the store people and the performance come in the shape of the app', { skip }, async () => {
  const { hr, asha, stores } = app;
  const { stores: all } = await hr.get('/mobile/store/all');
  assert.ok(all.some((s) => s.id === String(stores[0].id) && s.status === 'active' && typeof s.storeCode === 'string'));
  const { employees, totalCount, currentPage, totalPages } = await hr.get(`/mobile/store/employees?storeId=${stores[0].id}&limit=5&search=Asha`);
  assert.equal(currentPage, 1);
  assert.ok(totalPages >= 1 && totalCount >= 1);
  assert.ok(employees.some((e) => e.id === String(asha.id) && ['present', 'late', 'not_punched'].includes(e.attendanceStatus)));
  const { data } = await hr.get(`/store/performance?storeId=${stores[0].id}&month=${today.slice(5, 7)}&year=${today.slice(0, 4)}`);
  const mine = data.find((row) => row.storeId === String(stores[0].id));
  assert.equal(mine.monthlyPerformance.length, 6);
  assert.match(mine.ranking, /^[ABCD]$/);
  assert.ok(mine.monthlySales >= 700);
});

test('a store manager sees only their own store', { skip }, async () => {
  const { asha, stores } = app;
  const other = stores[1];
  assert.equal((await asha.try('GET', `/mobile/store/dashboard?storeId=${other.id}`)).status, 403);
  const { stores: own } = await asha.get('/mobile/store/all');
  assert.ok(own.length >= 1 && own.every((s) => s.id === String(stores[0].id)));
});
