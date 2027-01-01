/** Two months in HR: people come and go, ask, sell, and are paid once. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startApi, routes } = require('./support/api');

const stamp = Date.now().toString(36);
const phone = (n) => `9${String(Date.now()).slice(-8)}${n}`;
const PASSWORD = 'staff-pass-1';
const STORE = { lat: 19.06, lng: 72.83 };

let api;
let admin;
let crm;
let day;
let branches;
let asha;
let ravi;
let hr;

const as = (token) => {
  const send = (method) => (path, body) => api.must(method, `/crm/hr${path}`, { token, body });
  return { token, get: send('GET'), post: send('POST'), put: send('PUT'), patch: send('PATCH'), del: send('DELETE'), try: (method, path, body) => api.call(method, `/crm/hr${path}`, { token, body }) };
};
const refused = async (promise, status, text) => {
  const res = await promise;
  assert.equal(res.status, status, res.text);
  if (text) assert.match(res.text, text);
  return res.body;
};
async function hire(firstName, branchId, more = {}) {
  const { item } = await admin.post('/employees', { firstName, lastName: stamp, phone: phone(firstName.length), designation: 'Sales Executive', branchId, joiningDate: '2026-01-01', email: `${firstName}-${stamp}@test.local`.toLowerCase(), ...more });
  const { item: account } = await admin.post(`/employees/${item.id}/account`, { username: `${firstName}-${stamp}`, password: PASSWORD });
  const { token } = await api.must('POST', '/crm/auth/login', { body: { username: account.username, password: PASSWORD } });
  return { id: item.id, userId: account.id, username: account.username, ...as(token) };
}

let last;
let days;
test.before(async () => {
  if (skip) return;
  api = await startApi();
  ({ crm } = require('../src/database'));
  day = require('../src/modules/hr/shared/day');
  admin = as(api.tokens.crm);
  branches = [];
  for (const [i, city] of ['Mumbai', 'Pune'].entries()) {
    branches.push(await crm.crmBranch.create({ data: { code: `HR${i}-${stamp}`, name: `${city} ${stamp}`, city, state: 'Maharashtra', ...(i ? {} : { latitude: String(STORE.lat), longitude: String(STORE.lng) }) } }));
  }
  asha = await hire('Asha', branches[0].id);
  ravi = await hire('Ravi', branches[1].id);
  const role = await crm.crmRole.findUnique({ where: { name: 'HR Manager' } });
  const login = { username: `hr-${stamp}`, password: PASSWORD };
  await api.must('POST', '/crm/users', { token: api.tokens.crm, body: { ...login, name: 'Store HR', email: `hr-${stamp}@test.local`, roleId: role.id, branchId: branches[0].id } });
  hr = as((await api.must('POST', '/crm/auth/login', { body: login })).token);

  const today = day.dayOf(Date.now());
  const end = day.addDays(`${today.slice(0, 7)}-01`, -1);
  last = { year: Number(end.slice(0, 4)), month: Number(end.slice(5, 7)) };
  days = day.eachDay(`${end.slice(0, 7)}-01`, end);
});
test.after(() => api?.stop());

test('an employee reaches only the own pages', { skip }, async () => {
  const open = [];
  for (const [method, path] of routes()) {
    if (method !== 'GET' || !/^\/(crm|pos|delivery-agent)/.test(path) || /^\/crm\/(hr\/me|hr\/public|auth|health)|health$/.test(path)) continue;
    const res = await api.call('GET', path.replace(/:\w+/g, '1'), { token: asha.token });
    if (res.status !== 403 && !(path.startsWith('/crm/hr/files') && res.status === 404)) open.push(`${path} ${res.status}`);
  }
  assert.deepEqual(open, []);
  await refused(asha.try('POST', '/tasks', {}), 403);
  // Notes to all CRM staff are not for the shop floor.
  await crm.crmNotification.create({ data: { userId: null, title: `Secret ${stamp}`, message: 'x', type: 'INFO' } });
  const { items } = await api.must('GET', '/crm/auth/notifications', { token: asha.token });
  assert.ok(!items.some((n) => n.title === `Secret ${stamp}`));
});

test('a store HR sees the own store only', { skip }, async () => {
  const { items } = await hr.get(`/employees?search=${stamp}`);
  assert.deepEqual(items.map((e) => e.id), [asha.id]);
  await refused(hr.try('GET', `/employees/${ravi.id}`), 404);
  await refused(hr.try('GET', `/payroll/employees/${ravi.id}`), 404);
  await refused(hr.try('GET', `/employees?branch_id=${branches[1].id}`), 403);
  await refused(hr.try('POST', '/employees', { firstName: 'X', phone: phone(9), branchId: branches[1].id }), 403);
  await refused(hr.try('POST', `/employees/${ravi.id}/account/password`, { password: 'another-1' }), 404);
});

test('a punch needs the store, counts once, and ends the day', { skip }, async () => {
  assert.equal((await asha.get('/me/attendance/today')).item.fence.radius, 50);
  await refused(asha.try('POST', '/me/attendance/punch-in', {}), 400, /LOCATION_NEEDED/);
  await refused(asha.try('POST', '/me/attendance/punch-in', { lat: 19.07, lng: 72.83 }), 400, /OUTSIDE_STORE/);
  await refused(asha.try('POST', '/me/attendance/break/start', {}), 409);
  const results = await Promise.all(Array.from({ length: 5 }, () => asha.try('POST', '/me/attendance/punch-in', STORE)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);

  await asha.post('/me/attendance/break/start', { type: 'TEA' });
  await refused(asha.try('POST', '/me/attendance/break/start', { type: 'TEA' }), 409);
  await asha.post('/me/attendance/break/end', {});
  assert.equal((await asha.post('/me/location', STORE)).item.tracking, true);
  assert.equal((await admin.get(`/locations?employee_id=${asha.id}`)).items.length, 1);
  assert.equal((await admin.get(`/locations/${asha.id}/way?day=${new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)}`)).item.points.length > 0, true);
  const { item } = await asha.post('/me/attendance/punch-out', STORE);
  assert.equal(item.status, 'ABSENT');
  await refused(asha.try('POST', '/me/attendance/punch-in', STORE), 409);
  // The other store has no position, so nobody is measured there.
  assert.equal((await ravi.post('/me/attendance/punch-in', {})).item.check_out, null);
  const { counts } = await admin.get(`/attendance?search=${stamp}`);
  assert.equal(counts.total, 2);
  assert.equal(counts.working, 1);
});

test('a forgotten punch is closed as a half day without overtime', { skip }, async () => {
  const yesterday = day.addDays(day.dayOf(Date.now()), -2);
  await crm.hrAttendance.create({ data: { employee_id: ravi.id, day: yesterday, check_in: day.momentOf(yesterday, '10:00'), status: 'PRESENT' } });
  const { closeForgotten } = require('../src/modules/hr/attendance/attendance.service');
  await closeForgotten();
  const row = await crm.hrAttendance.findFirst({ where: { employee_id: ravi.id, day: yesterday }, include: { overtime: true } });
  assert.equal(row.status, 'HALF_DAY');
  assert.equal(row.auto_closed, true);
  assert.equal(row.overtime, null);
});

test('leave uses the balance once and gives it back', { skip }, async () => {
  let from = day.addDays(day.dayOf(Date.now()), 10);
  while (day.weekdayOf(from) !== 1) from = day.addDays(from, 1);
  const to = day.addDays(from, 7);
  const { item } = await asha.post('/me/leave', { type: 'CASUAL', from_day: from, to_day: to, reason: 'Family visit' });
  assert.equal(item.days, 7, 'the Sunday is not counted');
  await refused(asha.try('POST', '/me/leave', { type: 'SICK', from_day: to, reason: 'Overlapping' }), 409);
  await refused(ravi.try('POST', `/me/leave/${item.id}/cancel`), 404);
  const both = await Promise.all([1, 2].map(() => hr.try('POST', `/leave/${item.id}/review`, { decision: 'APPROVED' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const balance = async () => (await asha.get(`/me/leave-balance?year=${from.slice(0, 4)}`)).items.find((b) => b.type === 'CASUAL');
  const inOneYear = from.slice(0, 4) === to.slice(0, 4);
  if (inOneYear) assert.equal((await balance()).used, 7);
  await asha.post(`/me/leave/${item.id}/cancel`);
  assert.equal((await balance()).used, 0);
  await refused(asha.try('POST', '/me/leave', { type: 'CASUAL', from_day: from, to_day: day.addDays(from, 40), reason: 'Too long for the balance' }), 400, /left/);
  await refused(hr.try('POST', `/leave/${item.id}/review`, { decision: 'REJECTED' }), 400);
});

test('nobody decides on the own request', { skip }, async () => {
  const user = await crm.crmUser.findFirst({ where: { username: `hr-${stamp}` } });
  const boss = await crm.crmEmployee.create({ data: { employeeCode: `BOSS-${stamp}`, firstName: 'Boss', lastName: stamp, branchId: branches[0].id, userId: user.id, salary: 1000 } });
  await crm.hrSalaryStructure.create({ data: { employee_id: boss.id, basic: 1000, advance_limit: 500 } });
  const { item } = await hr.post('/me/advances', { amount: 500, reason: 'A new phone' });
  await refused(hr.try('POST', `/advances/${item.id}/review`, { decision: 'APPROVED' }), 403);
  await refused(hr.try('PUT', `/salary-structures/${boss.id}`, { basic: 99999 }), 403);
  await crm.hrAdvance.deleteMany({ where: { employee_id: boss.id } });
  await crm.hrSalaryStructure.delete({ where: { employee_id: boss.id } });
  await crm.crmEmployee.delete({ where: { id: boss.id } });
});

let variant;
let bill;
const line = (qty, net) => ({ variant_id: variant.id, product_name: variant.product_name, qty, net_amount: net });
const sell = (invoiceDay, status, items, more = {}) => {
  sell.count = (sell.count || 0) + 1;
  return crm.crmInvoice.create({ data: { invoice_no: `T-${stamp}-${sell.count}`, invoice_date: invoiceDay, status, items, salesman_id: asha.id, branch_id: branches[0].id, branch_name: branches[0].name, total_amount: items.reduce((s, l) => s + l.net_amount, 0), ...more } });
};
const earned = async () => (await admin.get(`/commission?employee_id=${asha.id}&from=${days[0]}&to=${days.at(-1)}`)).totals;

test('commission follows the bills as they are now', { skip }, async () => {
  const category = await crm.crmMasterRecord.create({ data: { collection: 'sub-categories', name: `Shoes ${stamp}`, data: { commission: 2 } } });
  const product = await crm.crmProduct.create({ data: { name: `Shoe ${stamp}`, sku: `S-${stamp}`, sub_category_id: category.id, sub_category_name: category.name, variants: { create: { product_name: `Shoe ${stamp}`, item_code: `I-${stamp}`, barcode: `B-${stamp}` } } }, include: { variants: true } });
  [variant] = product.variants;
  bill = await sell(days[4], 'COMPLETED', [line(2, 2000)]);
  await sell(days[4], 'HOLD', [line(5, 5000)]);
  await sell(days[4], 'CANCELLED', [line(5, 5000)]);
  await sell(days[4], 'COMPLETED', [line(1, 700)], { salesman_id: ravi.id });
  assert.deepEqual(await earned(), { sales: 2000, commission: 40, quantity: 2, bills: 1, returned: 0 }, 'the rate of the sub category in the CRM');

  await refused(hr.try('POST', '/commission/rates', { sub_category_id: category.id, rate: 5, from_day: days[0] }), 400, /store/);
  await hr.post('/commission/rates', { sub_category_id: category.id, branch_id: branches[0].id, rate: 5, from_day: days[0] });
  await admin.post('/commission/rates', { sub_category_id: category.id, rate: 9, from_day: days[0] });
  await admin.post('/commission/rates', { sub_category_id: category.id, branch_id: branches[0].id, rate: 50, from_day: days[10] });
  assert.equal((await earned()).commission, 100, 'the rate of the store on the day of the sale');

  // An exchange: one shoe comes back, a dearer one goes out. A returned shoe is taken back at the old rate.
  await crm.crmMasterRecord.create({ data: { collection: 'exchanges', code: `EX-${stamp}`, name: 'Exchange', data: { invoice_id: bill.id, exchange_date: days[6], returned_items: [{ ...line(1, 1000), return_qty: 1 }], exchange_items: [line(1, 1200)] } } });
  assert.deepEqual(await earned(), { sales: 2200, commission: 110, quantity: 2, bills: 1, returned: 50 });
  for (const status of ['PENDING_APPROVAL', 'COMPLETED']) {
    await crm.crmMasterRecord.create({ data: { collection: 'sale_returns', code: `RT-${status}-${stamp}`, name: 'Return', data: { invoice_id: bill.id, status, return_date: days[12], returned_items: [{ ...line(1, 1000), accepted_qty: 1 }] } } });
  }
  assert.deepEqual(await earned(), { sales: 1200, commission: 60, quantity: 1, bills: 1, returned: 100 });

  // The bill is edited, then given to somebody else.
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { items: [line(2, 1800)] } });
  assert.equal((await earned()).commission, 50);
  assert.equal((await asha.get(`/me/commission/bills/${bill.id}`)).item.lines.length, 4);
  await refused(ravi.try('GET', `/me/commission/bills/${bill.id}`), 404);
  assert.equal((await hr.get(`/commission/employees/${asha.id}/bills/${bill.id}`)).item.lines.length, 4);
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { salesman_id: ravi.id } });
  assert.equal((await earned()).commission, 0);
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { salesman_id: asha.id, items: [line(2, 2000)] } });
});

test('the sales reports show the commission of the commission page', { skip }, async () => {
  const [from, to] = [days[0], days.at(-1)];
  const run = (report, more = '', token = admin.token) => api.must('GET', `/crm/reports/run?report=${report}&fromDate=${from}&toDate=${to}&branchId=${branches[0].id}${more}`, { token });
  const { items } = await admin.get(`/commission?branch_id=${branches[0].id}&from=${from}&to=${to}`);
  const ashas = items.find((r) => r.employee.id === asha.id);
  const { rows, totals } = await run('employee-sales-summary');
  const mine = rows.find((r) => r.salesman === `Asha ${stamp}`);
  assert.deepEqual([mine.net_sales, mine.commission, mine.total_bills], [ashas.sales, ashas.commission, ashas.bills]);
  assert.equal(mine.commission, 60);
  assert.equal(mine.return_amount, 2000);

  const register = await run('sales-item-register', `&search=${bill.invoice_no}`);
  assert.deepEqual(register.rows.map((r) => [r.salesman, r.net_amount, r.commission]), [[`Asha ${stamp}`, 2000, 100]]);
  assert.equal(register.rows[0].net_profit, register.rows[0].profit - 100);
  // Every report that has the returns ends with the same sums.
  for (const report of ['sales-return-item-register', 'sales-return-item-register-brand', 'sales-summary-brand']) assert.equal((await run(report)).totals.commission, totals.commission, report);
  assert.equal((await run('sales-return-item-register')).totals.amount, totals.net_sales);
  for (const report of ['sales-item-register', 'sales-item-register-brand']) assert.equal((await run(report)).totals.commission, (await run('daily-sales-summary')).totals.commission, report);
  // The total counts every page, and the search looks at every row.
  const page = await run('sales-return-item-register', '&page=1&limit=1');
  assert.equal(page.rows.length, 1);
  assert.equal(page.totals.commission, totals.commission);
  const file = await api.call('GET', `/crm/reports/export?report=sales-item-register&fromDate=${from}&toDate=${to}&branchId=${branches[0].id}`, { token: admin.token });
  assert.match(file.text.split('\r\n')[0], /COMMISSION/);

  // Somebody with the reports but without the right to see commission does not see what others earn.
  const role = await crm.crmRole.create({ data: { name: `Books ${stamp}`, permissions: { reports: { canView: true } } } });
  const login = { username: `books-${stamp}`, password: PASSWORD };
  await api.must('POST', '/crm/users', { token: api.tokens.crm, body: { ...login, name: 'Books', email: `books-${stamp}@test.local`, roleId: role.id } });
  const { token } = await api.must('POST', '/crm/auth/login', { body: login });
  const seen = await run('sales-item-register', '', token);
  assert.ok(seen.rows.length && !('commission' in seen.rows[0]) && !('net_profit' in seen.rows[0]) && !('commission' in seen.totals));
  assert.ok(!(await api.must('GET', '/crm/reports/catalog', { token })).reports.includes('employee-sales-summary'));
  await refused(api.call('GET', '/crm/reports/run?report=employee-sales-summary', { token }), 403);
});

test('a rate can count on the price without GST', { skip }, async () => {
  const [from, to] = [days[0], days.at(-1)];
  const old = (await admin.get('/commission/rates')).items.find((r) => r.sub_category === `Shoes ${stamp}` && r.branch_id && r.from_day === from);
  assert.equal(old.before_tax, false, 'rates count with GST unless somebody says otherwise');
  const withTax = { ...line(2, 2360), tax_rate: 18 };
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { items: [withTax] } });
  const back = await crm.crmMasterRecord.findFirst({ where: { collection: 'sale_returns', code: `RT-COMPLETED-${stamp}` } });
  const giveBack = (item) => crm.crmMasterRecord.update({ where: { id: back.id }, data: { data: { ...back.data, returned_items: [{ ...item, accepted_qty: 1 }] } } });
  await giveBack({ ...line(1, 1180), tax_rate: 18 });
  const before = await earned();
  assert.deepEqual([before.commission, before.returned], [69, 109]);

  const swap = async (id, more) => {
    await admin.del(`/commission/rates/${id}`);
    return (await admin.post('/commission/rates', { sub_category_id: old.sub_category_id, branch_id: branches[0].id, from_day: from, ...more })).item;
  };
  const rate = await swap(old.id, { rate: 5, before_tax: true });
  // 2,360 and 1,180 hold 18% GST, so 2,000 and 1,000 count. The exchange has no GST on it and stays.
  const after = await earned();
  assert.deepEqual([after.sales, after.commission, after.returned], [before.sales, 60, 100]);
  const lines = (await admin.get(`/commission/employees/${asha.id}/bills/${bill.id}`)).item.lines;
  assert.ok(lines.every((l) => l.before_tax === true));
  const { rows } = await api.must('GET', `/crm/reports/run?report=employee-sales-summary&fromDate=${from}&toDate=${to}&branchId=${branches[0].id}`, { token: admin.token });
  assert.equal(rows.find((r) => r.salesman === `Asha ${stamp}`).commission, 60, 'the reports count the same way');

  const fixed = await swap(rate.id, { type: 'FIXED', rate: 30, before_tax: true });
  assert.equal(fixed.before_tax, false, 'rupees per piece have no GST in them');
  await swap(fixed.id, { rate: 5 });
  await giveBack(line(1, 1000));
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { items: [line(2, 2000)] } });
  assert.equal((await earned()).commission, 60);
});

test('a sale at the till earns commission at once', { skip }, async () => {
  const today = day.dayOf(Date.now());
  const total = async () => (await asha.get(`/me/commission?from=${today}&to=${today}`)).item.total;
  assert.equal((await total()).sales, 0);
  await crm.crmInventoryLevel.create({ data: { variant_id: variant.id, branch_id: branches[0].id, on_hand: 5 } });
  await crm.crmVariant.update({ where: { id: variant.id }, data: { stock_qty: 5 } });
  await api.must('POST', '/crm/pos/checkout', { token: api.tokens.crm, body: { branch_id: branches[0].id, salesman_id: asha.id, payment_mode: 'CASH', items: [{ variant_id: variant.id, qty: 1, unit_cost: 500 }] } });
  assert.deepEqual([(await total()).sales, (await total()).commission], [500, 250]);
});

test('claims and advances are asked for once and never above the limit', { skip }, async () => {
  const claim = { category: 'TRAVEL', amount: 300, day: days[2], description: 'Taxi to the other store', submission_key: `claim-${stamp}` };
  const made = await Promise.all([1, 2, 3].map(() => asha.post('/me/expenses', claim)));
  assert.equal(new Set(made.map((r) => r.item.id)).size, 1);
  await refused(ravi.try('POST', '/me/expenses', claim), 409);
  await refused(asha.try('POST', '/me/expenses', { ...claim, submission_key: undefined, amount: -5 }), 400);
  await admin.post(`/expenses/${made[0].item.id}/review`, { decision: 'APPROVED' });

  await refused(asha.try('POST', '/me/advances', { amount: 100, reason: 'School fees' }), 400, /limit/);
  await admin.put(`/salary-structures/${asha.id}`, { basic: 20000, hra: 10000, advance_limit: 5000, professional_tax: 200 });
  const asked = await Promise.all([1, 2].map(() => asha.try('POST', '/me/advances', { amount: 3000, months: 3, reason: 'School fees' })));
  assert.deepEqual(asked.map((r) => r.status).sort(), [201, 400]);
  const { item } = asked.find((r) => r.status === 201).body;
  await admin.post(`/advances/${item.id}/review`, { decision: 'APPROVED' });
  // As if it had been approved in the month that is paid below.
  await crm.hrAdvance.update({ where: { id: item.id }, data: { reviewed_at: day.momentOf(days[3], '12:00') } });
  assert.equal((await asha.get('/me/wallet')).item.advance.owed, 3000);

  await asha.post('/me/rkd', { product_name: 'Old stock', quantity: 1, commission_amount: 150, sale_reference: 'inv-1', particulars: 'Sold old stock', salary_month: last.month, salary_year: last.year });
  await refused(asha.try('POST', '/me/rkd', { product_name: 'Old stock', quantity: 1, commission_amount: 150, sale_reference: 'INV-1', particulars: 'Again', salary_month: last.month, salary_year: last.year }), 409);
  const { items } = await admin.get(`/rkd?employee_id=${asha.id}`);
  await admin.post(`/rkd/${items[0].id}/review`, { decision: 'APPROVED' });
});

test('a month is calculated, approved once, reopened and paid', { skip }, async () => {
  const absent = days.filter((d) => day.weekdayOf(d) !== 7)[7];
  await crm.hrAttendance.createMany({ data: days.filter((d) => day.weekdayOf(d) !== 7 && d !== absent).map((d) => ({ employee_id: asha.id, day: d, check_in: day.momentOf(d, '10:00'), check_out: day.momentOf(d, '19:00'), status: 'PRESENT' })) });
  // Two hours longer on one day, which HR writes down and approves.
  await admin.put('/attendance', { employee_id: asha.id, day: days[14], check_in: '10:00', check_out: '21:00', note: 'Stock count' });
  const overtime = (await admin.get(`/overtime?employee_id=${asha.id}&from=${days[0]}&to=${days.at(-1)}`)).items;
  const weekend = day.weekdayOf(days[14]) === 7 ? 1000 : 0;
  assert.equal(overtime.length, 1);
  const before = (await admin.get(`/payroll/employees/${asha.id}?year=${last.year}&month=${last.month}`)).item;
  assert.equal(before.status, 'OPEN');
  assert.equal(before.overtime.amount, 0, 'overtime counts when it is approved');
  await admin.post(`/overtime/${overtime[0].id}/review`, { decision: 'APPROVED' });
  assert.equal((await admin.get(`/overtime?employee_id=${asha.id}&from=${days[0]}&to=${days.at(-1)}`)).minutes.APPROVED, overtime[0].total_minutes);

  const { item: slip } = await admin.get(`/payroll/employees/${asha.id}?year=${last.year}&month=${last.month}`);
  const pay = Object.fromEntries([...slip.earnings, ...slip.deductions, ...slip.additions].map((l) => [l.code, l.amount]));
  assert.equal(pay.absence, 1000);
  assert.equal(pay.overtime, (overtime[0].total_minutes / 60) * 125);
  assert.equal(pay.advance, 1000);
  assert.equal(pay.claims, 300);
  assert.equal(pay.rkd, 150);
  assert.equal(pay.commission, 60);
  assert.equal(slip.net, 30000 - 1000 - 200 - 1000 + pay.overtime + weekend);
  assert.equal(slip.take_home, slip.net + 300 + 150 + 60);
  assert.equal(slip.date_wise.total, Math.round((slip.date_wise.days.reduce((s, d) => s + d.amount, 0) + slip.date_wise.adjustment) * 100) / 100);

  const body = { ...last, employee_ids: [asha.id] };
  await refused(admin.try('POST', '/payroll/approve', { year: Number(day.dayOf(Date.now()).slice(0, 4)), month: Number(day.dayOf(Date.now()).slice(5, 7)), employee_ids: [asha.id] }), 400);
  const twice = await Promise.all([1, 2].map(() => admin.post('/payroll/approve', body)));
  assert.equal(twice.flatMap((r) => r.approved).length, 1);
  const [{ id }] = twice.flatMap((r) => r.approved);
  assert.equal((await crm.hrAdvance.findFirst({ where: { employee_id: asha.id } })).paid_amount, 1000);

  // The closed month does not change any more.
  await refused(admin.try('PUT', '/attendance', { employee_id: asha.id, day: days[1], status: 'ABSENT', note: 'Too late' }), 409);
  await refused(asha.try('POST', '/me/corrections', { day: days[1], status: 'PRESENT', reason: 'Forgot to punch' }), 409);
  assert.equal((await asha.get('/me/payslips')).items[0].take_home, slip.take_home);
  assert.equal((await ravi.get('/me/payslips')).items.length, 0);

  // Opened again, everything that was booked is free once more, and the second slip is the same.
  await admin.post(`/payroll/${id}/reopen`);
  assert.equal((await crm.hrAdvance.findFirst({ where: { employee_id: asha.id } })).paid_amount, 0);
  const [again] = (await admin.post('/payroll/approve', body)).approved;
  assert.equal(again.take_home, slip.take_home);
  assert.deepEqual((await admin.post('/payroll/pay', { ids: [again.id], payment_ref: 'NEFT 1' })).paid, [again.id]);
  assert.deepEqual((await admin.post('/payroll/pay', { ids: [again.id] })).paid, []);
  await refused(admin.try('POST', `/payroll/${again.id}/reopen`), 409);
});

test('a bill that is cancelled after the pay day is settled in the next month', { skip }, async () => {
  await crm.crmInvoice.update({ where: { id: bill.id }, data: { status: 'CANCELLED' } });
  const { item } = await asha.get('/me/payslips/current');
  assert.equal(item.additions.find((l) => l.code === 'commission_adjustment').amount, -60);
  assert.ok(!item.additions.some((l) => l.code === 'claims'), 'a claim is paid once');
});

test('the payslip, the home page and the holidays carry the fields the app reads', { skip }, async () => {
  const { item } = await asha.get('/me/payslips/current');
  const slipKeys = ['take_home', 'net_in_words', 'status', 'payable_days', 'salary_days', 'daily_salary', 'earnings', 'deductions', 'total_earnings', 'total_deductions', 'net', 'additions', 'overtime', 'extra_days', 'attendance', 'sales', 'employee', 'bank', 'date_wise', 'has_salary', 'month', 'year'];
  const missingSlip = slipKeys.filter((key) => !(key in item));
  assert.deepEqual(missingSlip, [], 'payslip keys the app reads');
  const { holidays } = (await asha.get('/me/home')).item;
  assert.ok(holidays.every((h) => typeof h.name === 'string' && typeof h.day === 'string'), 'a holiday has a name and a day');
  const attendance = await asha.get('/me/attendance/today');
  assert.ok(attendance.item.holiday === null || typeof attendance.item.holiday.name === 'string', 'today\'s holiday is an object with a name');
  assert.ok('is_remote' in attendance.item);
});

test('tasks, files and closed parts of the app', { skip }, async () => {
  const { item: task } = await admin.post('/tasks', { title: 'Clean the window', employee_id: asha.id, requires_photo: true, due_day: days[0] });
  assert.equal(task.is_overdue, true);
  await refused(ravi.try('GET', `/me/tasks/${task.id}`), 404);
  await refused(asha.try('POST', `/me/tasks/${task.id}/updates`, { status: 'DONE' }), 400, /PHOTO_NEEDED/);
  const upload = async (bytes, token) => {
    const form = new FormData();
    form.append('file', new Blob([bytes]), 'photo.png');
    const base = `http://127.0.0.1:${api.port}/api/v1`;
    const res = await fetch(`${base}/crm/hr/me/files`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await upload(Buffer.from('<script>alert(1)</script>'), asha.token)).status, 400);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const { item: file } = (await upload(png, asha.token)).body;
  await refused(asha.try('GET', `/files/${file.id}`), 200);
  await refused(ravi.try('GET', `/files/${file.id}`), 404);
  await refused(ravi.try('POST', '/me/expenses', { category: 'FOOD', amount: 10, day: days[1], description: 'x', receipt_file_id: file.id }), 400);
  assert.equal((await asha.post(`/me/tasks/${task.id}/updates`, { status: 'DONE', photo_file_id: file.id })).item.status, 'DONE');

  // A paper with a correction opens for who decides on attendance, and other papers do not.
  const { item: proof } = (await upload(png, asha.token)).body;
  const now = day.dayOf(Date.now());
  const { item: asked } = await asha.post('/me/corrections', { day: day.addDays(now, -1) >= `${now.slice(0, 7)}-01` ? day.addDays(now, -1) : now, status: 'PRESENT', reason: 'The phone was empty', proof_file_id: proof.id });
  assert.equal(asked.proof_file_id, proof.id);
  const role = await crm.crmRole.create({ data: { name: `Attendance ${stamp}`, permissions: { hr_attendance: { canView: true, canEdit: true } } } });
  const login = { username: `att-${stamp}`, password: PASSWORD };
  await api.must('POST', '/crm/users', { token: api.tokens.crm, body: { ...login, name: 'Attendance', email: `att-${stamp}@test.local`, roleId: role.id, branchId: branches[0].id } });
  const reviewer = as((await api.must('POST', '/crm/auth/login', { body: login })).token);
  assert.equal((await reviewer.try('GET', `/files/${proof.id}`)).status, 200);
  assert.equal((await reviewer.try('GET', `/files/${file.id}`)).status, 404);
  await refused(ravi.try('POST', '/me/corrections', { day: days[2], status: 'PRESENT', reason: 'Not my paper', proof_file_id: proof.id }), 400);

  await admin.put(`/employees/${asha.id}/features`, { features: { tasks: false } });
  await refused(asha.try('GET', '/me/tasks'), 403, /FEATURE_CLOSED/);
  const today = day.dayOf(Date.now());
  const { item: ask } = await asha.post('/me/access-requests', { feature: 'tasks', reason: 'I need my tasks', from_day: today, to_day: today });
  await admin.post(`/access-requests/${ask.id}/review`, { decision: 'APPROVED' });
  await asha.get('/me/tasks');
});

test('bank details are kept encrypted and shown masked', { skip }, async () => {
  const { item } = await asha.post('/me/bank-requests', { account_holder: 'Asha', account_number: '123456789012', ifsc: 'hdfc0001234' });
  assert.equal(item.details.account_number, '•••• 9012');
  const row = await crm.hrBankChangeRequest.findUnique({ where: { id: item.id } });
  assert.ok(!row.details_box.includes('123456789012'));
  await admin.post(`/bank-requests/${item.id}/review`, { decision: 'APPROVED' });
  assert.equal((await asha.get('/me')).item.bank.account_number, '•••• 9012');
  assert.equal((await admin.get(`/employees/${asha.id}`)).item.private.account_number, '123456789012');
});

test('a campaign reaches its audience once and a partner form is saved once', { skip }, async () => {
  const { item } = await hr.post('/campaigns', { title: `Party ${stamp}`, message: 'On Friday', link: 'https://example.com/party', audience: { type: 'ALL' }, send_now: true });
  assert.equal((await asha.get('/me/notifications')).items.find((n) => n.target_id === item.id && n.target_type === 'campaign').link, 'https://example.com/party');
  await refused(hr.try('POST', '/campaigns', { title: 'Bad', message: 'Link', link: 'javascript:alert(1)', audience: { type: 'ALL' } }), 400, /https/);
  assert.equal(item.recipient_count, 1, 'a store HR reaches the own store');
  await refused(hr.try('POST', `/campaigns/${item.id}/send`), 409);
  assert.ok((await asha.get('/me/notifications')).items.some((n) => n.title === `Party ${stamp}`));
  assert.ok(!(await ravi.get('/me/notifications')).items.some((n) => n.title === `Party ${stamp}`));

  const { item: survey } = await admin.post('/surveys', { title: 'Partners', published: true });
  const answers = { organization: 'City School', organization_type: 'School', address: '1 Main Road', city: 'Pune', contact_name: 'Meera', designation: 'Head', mobile: '9876543210', email: 'school@test.local', interests: ['Event Collaboration'], authorized_person: 'Meera', signature: 'Meera', confirmed: true, submission_key: `form-${stamp}` };
  const visitor = as(undefined);
  const first = await visitor.post(`/public/surveys/${survey.token}`, answers);
  assert.equal((await visitor.post(`/public/surveys/${survey.token}`, answers)).item.code, first.item.code);
  await refused(visitor.try('POST', `/public/surveys/${survey.token}`, { ...answers, website_hp: 'x' }), 400);
  await admin.put(`/surveys/${survey.id}`, { published: false });
  await refused(visitor.try('GET', `/public/surveys/${survey.token}`), 404);
});

test('greetings are sent once a year and a phone belongs to one person', { skip }, async () => {
  const { sendGreetings } = require('../src/modules/hr/engagement/greetings');
  const today = day.dayOf(Date.now());
  await admin.put(`/employees/${asha.id}`, { dateOfBirth: `1998-${today.slice(5)}` });
  assert.equal(await sendGreetings(day.momentOf(today, '08:59').getTime()), 0, 'nobody is woken up');
  await sendGreetings(day.momentOf(today, '09:30').getTime());
  await sendGreetings(day.momentOf(today, '10:00').getTime());
  const wishes = (await asha.get('/me/notifications?limit=100')).items.filter((n) => n.title.startsWith('Happy birthday, Asha'));
  assert.equal(wishes.length, 1);
  assert.equal((await admin.get('/campaigns/birthdays')).items.find((b) => b.employee.id === asha.id).wished, true);
  for (const who of [asha, ravi]) await who.post('/me/devices', { token: `phone-${stamp}`, platform: 'android' });
  assert.deepEqual((await crm.hrDevice.findMany({ where: { token: `phone-${stamp}` } })).map((d) => d.user_id), [ravi.userId]);
});

test('a holiday on a fixed date is entered for five years', { skip }, async () => {
  const name = `Fixed ${stamp}`;
  await admin.post('/holidays', { name, day: '2031-08-15', every_year: true });
  const years = await Promise.all([2031, 2032, 2035, 2036].map(async (year) => (await admin.get(`/holidays?year=${year}`)).items.filter((h) => h.name === name).length));
  assert.deepEqual(years, [1, 1, 1, 0]);
});

test('HR enters leave, and a forgotten password only tells HR', { skip }, async () => {
  let from = day.addDays(day.dayOf(Date.now()), 40);
  while (day.weekdayOf(from) !== 2) from = day.addDays(from, 1);
  const { item } = await hr.post('/leave', { employee_id: asha.id, type: 'SICK', from_day: from, reason: 'Called in the morning' });
  assert.equal(item.status, 'APPROVED');
  assert.equal((await asha.get(`/me/leave-balance?year=${from.slice(0, 4)}`)).items.find((b) => b.type === 'SICK').used, 1);
  const overview = await hr.get(`/leave/overview?year=${from.slice(0, 4)}`);
  assert.equal(overview.months[Number(from.slice(5, 7)) - 1].days >= 1, true);
  assert.equal(overview.types.find((t) => t.type === 'SICK').days, 1);
  assert.equal((await ravi.try('GET', '/leave/overview')).status, 403);
  await refused(hr.try('POST', '/leave', { employee_id: ravi.id, type: 'SICK', from_day: from, reason: 'Other store' }), 404);

  const visitor = as(undefined);
  assert.deepEqual(await visitor.post('/public/password-help', { identifier: asha.username }), await visitor.post('/public/password-help', { identifier: 'nobody-here' }));
  await visitor.post('/public/password-help', { identifier: asha.username });
  const notes = await crm.crmNotification.findMany({ where: { title: { startsWith: `Asha ${stamp}` } } });
  assert.equal(new Set(notes.map((n) => n.userId)).size, notes.length, 'asking twice writes one message');
  await asha.get('/me');
});

test('two people can sell on one bill, and each earns on their own lines', { skip }, async () => {
  const today = day.dayOf(Date.now());
  const meera = await hire('Meera', branches[0].id);
  const salesOf = async (person) => (await admin.get(`/commission?employee_id=${person.id}&from=${today}&to=${today}`)).totals.sales;
  const before = await salesOf(asha);
  const sell = (items) => api.call('POST', '/crm/pos/checkout', { token: api.tokens.crm, body: { branch_id: branches[0].id, salesman_id: asha.id, payment_mode: 'CASH', items } });
  // The second line has no product behind it, as for something without a code.
  const { status, body } = await sell([{ variant_id: variant.id, qty: 1, unit_cost: 500 }, { product_name: 'Gift wrapping', item_code: 'OPEN-1', qty: 2, unit_cost: 100, sold_by_id: meera.id }]);
  assert.equal(status, 201);
  assert.deepEqual([await salesOf(asha) - before, await salesOf(meera)], [500, 200]);
  assert.equal(body.invoice.items[1].salesman_name.includes('Meera'), true);
  // Correcting the salesperson of the bill leaves a line alone that names its own.
  await api.must('PATCH', `/crm/pos/invoices/${body.invoice.id}`, { token: api.tokens.crm, body: { salesman_id: meera.id } });
  assert.deepEqual([await salesOf(asha) - before, await salesOf(meera)], [0, 700]);
  await api.must('PATCH', `/crm/pos/invoices/${body.invoice.id}`, { token: api.tokens.crm, body: { salesman_id: asha.id } });
  assert.equal(await salesOf(meera), 200);
  assert.equal((await sell([{ variant_id: variant.id, qty: 1, unit_cost: 500, sold_by_id: ravi.id }])).status, 400, 'somebody of another store');
});

test('who leaves is signed out at once', { skip }, async () => {
  await admin.put(`/employees/${ravi.id}`, { status: 'inactive' });
  await refused(ravi.try('GET', '/me'), 401);
});
