/** Commission in the old HRM app, read from the bills of the tills. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp } = require('./support/oldApp');
const { addDays, dayOf, monthRange, weekdayOf } = require('../src/modules/hr/shared/day');

const today = dayOf(Date.now());
const lastDay = addDays(`${today.slice(0, 7)}-01`, -1);
const last = { year: Number(lastDay.slice(0, 4)), month: Number(lastDay.slice(5, 7)) };
let app;
let variant;
let bills;
const line = (qty, net) => ({ variant_id: variant.id, product_name: variant.product_name, qty, net_amount: net });

test.before(async () => {
  if (skip) return;
  app = await startOldApp();
  const { crm, stamp, stores, asha, ravi } = app;
  const group = await crm.crmMasterRecord.create({ data: { collection: 'sub-categories', name: `Shoes ${stamp}`, data: { commission: 2 } } });
  const product = await crm.crmProduct.create({ data: { name: `Shoe ${stamp}`, sku: `C-${stamp}`, sub_category_id: group.id, sub_category_name: group.name, variants: { create: { product_name: `Shoe ${stamp}`, item_code: `C-${stamp}`, barcode: `C-${stamp}` } } }, include: { variants: true } });
  [variant] = product.variants;
  const sell = (key, day, net, who = asha) => crm.crmInvoice.create({ data: { invoice_no: `${key}-${stamp}`, invoice_date: day, items: [line(2, net)], salesman_id: who.id, branch_id: stores[0].id, branch_name: stores[0].name, total_amount: net, payment_mode: 'UPI' } });
  bills = { now: await sell('INV', today, 1000), before: await sell('OLD', lastDay, 4000), ravi: await sell('RAV', today, 9000, ravi) };
  await crm.crmMasterRecord.create({ data: { collection: 'sale_returns', code: `RT-${stamp}`, name: 'Return', data: { invoice_id: bills.now.id, status: 'COMPLETED', return_date: today, returned_items: [{ ...line(1, 500), accepted_qty: 1 }] } } });
});
test.after(() => app?.stop());

test('the wallet adds up today, the week, the month and everything', { skip }, async () => {
  const { data } = await app.asha.get('/employee/commission/wallet');
  const week = weekdayOf(today) > Number(today.slice(8)) ? 90 : 10;
  assert.deepEqual([data.today.totalSales, data.today.totalCommission, data.today.billCount], [500, 10, 1]);
  assert.deepEqual([data.thisWeek.totalCommission, data.currentMonthCommission, data.lastMonthCommission, data.lifetimeCommission], [week, 10, 80, 90]);
  assert.deepEqual([data.totalCommissionBalance, data.paidCommission, data.statistics.totalBillsGenerated, data.statistics.averageCommissionPerBill], [90, 0, 2, 45]);
  assert.equal(data.monthlySummary.year, today.slice(0, 4));
  const recent = Object.fromEntries(data.recentTransactions.map((row) => [`${row.eventType} ${row.billNumber}`, [row.billAmount, row.commissionEarned, row.commissionPercentage]]));
  assert.deepEqual(recent, { [`CREDIT_NOTE_CREATED ${bills.now.id}`]: [-500, -10, 2], [`INVOICE_CREATED ${bills.now.id}`]: [1000, 20, 2], [`INVOICE_CREATED ${bills.before.id}`]: [4000, 80, 2] });
  const widget = (await app.asha.get('/employee/commission/dashboard-widget')).data;
  assert.deepEqual(widget, { todayCommission: 10, currentMonthCommission: 10, pendingCommission: 90, lifetimeCommission: 90 });
});

test('the history, the list of a period and the activity come in pages', { skip }, async () => {
  const { asha } = app;
  const pages = [];
  for (const page of [1, 2]) pages.push((await asha.get(`/employee/commission/history?limit=2&page=${page}`)).data);
  assert.deepEqual(pages.map((p) => [p.transactions.length, p.totalCount, p.currentPage, p.totalPages]), [[2, 3, 1, 2], [1, 3, 2, 2]]);
  assert.equal(new Set(pages.flatMap((p) => p.transactions.map((row) => row.id))).size, 3);
  assert.equal(pages[1].transactions[0].customerName, 'Walk-in Customer');
  const range = (from, to) => asha.get(`/mobile/commission/transactions?limit=100&offset=0&startDate=${from}T00:00:00.000&endDate=${to}T23:59:59.999`).then((r) => r.data.transactions);
  assert.deepEqual((await range(lastDay, lastDay)).map((row) => row.billId), [bills.before.id]);
  assert.equal((await range(today, today)).length, 2);
  assert.deepEqual((await range(today, today)).map((row) => dayOf(row.createdAt)), [today, today]);
  assert.equal(dayOf((await range(lastDay, lastDay))[0].createdAt), lastDay, 'a bill that was entered later counts on its own day');
  const log = await asha.get('/mobile/commission/webhook-logs?limit=10');
  assert.equal(log.data.length, 3);
  assert.ok(log.data.every((row) => row.status === 'SUCCESS' && row.commissionState === 'COMPLETE'));
});

test('a bill opens by its number or its invoice number, for its seller only', { skip }, async () => {
  const { asha, ravi } = app;
  for (const key of [bills.now.id, bills.now.invoice_no, `HWM-${bills.now.invoice_no}`]) {
    const { data } = await asha.get(`/mobile/commission/bill/${key}`);
    assert.deepEqual([data.billNumber, data.saleAmount, data.grossSale, data.commissionEarned, data.commissionRate, data.paymentMode, data.status], [bills.now.id, 500, 1000, 10, 2, 'UPI', 'PENDING']);
    assert.deepEqual(data.products.map((p) => [p.quantity, p.price]), [[2, 500]]);
    assert.deepEqual(data.productCommissionBreakdown.map((p) => p.commissionAmount).sort((a, b) => a - b), [-10, 20]);
    assert.equal(data.employee.code, asha.code);
  }
  for (const key of [bills.now.id, bills.now.invoice_no, 'nothing']) assert.equal((await ravi.try('GET', `/mobile/commission/bill/${key}`)).status, 404);
});

test('the report groups by day, week and month; HR reads it for others', { skip }, async () => {
  const { asha, ravi, hr } = app;
  const query = `from=${monthRange(last.year, last.month).from}&to=${today}`;
  const months = (await asha.get(`/commission/report?${query}&groupBy=month`)).data;
  assert.deepEqual(months.map((row) => [row.periodStart, row.netSales, row.commissionAmount, row.commissionRate]), [[`${today.slice(0, 7)}-01`, 500, 10, 2], [`${lastDay.slice(0, 7)}-01`, 4000, 80, 2]]);
  const [week] = (await asha.get(`/commission/report?${query}&groupBy=week`)).data;
  assert.deepEqual([weekdayOf(week.periodStart), weekdayOf(week.periodEnd)], [1, 7]);
  assert.equal((await hr.get(`/commission/report?employeeId=${asha.id}&${query}&groupBy=day`)).data.length, 2);
  assert.equal((await ravi.try('GET', `/commission/report?employeeId=${asha.id}&${query}`)).status, 403);
});

test('commission is paid with the salary of its month', { skip }, async () => {
  const { asha, admin } = app;
  await admin.put(`/crm/hr/salary-structures/${asha.id}`, { basic: 20000 });
  const { approved } = await admin.post('/crm/hr/payroll/approve', { ...last, employee_ids: [asha.id] });
  const statusOf = async () => (await asha.get('/employee/commission/history')).data.transactions.find((row) => row.billId === bills.before.id).status;
  assert.equal(await statusOf(), 'Approved');
  await admin.post('/crm/hr/payroll/pay', { ids: [approved[0].id] });
  assert.equal(await statusOf(), 'Paid');
  const { data } = await asha.get('/employee/commission/wallet');
  assert.deepEqual([data.paidCommission, data.pendingCommission, data.lifetimeCommission], [80, 10, 90]);
  const details = (await asha.get('/employee/commission/details')).data;
  assert.deepEqual(details.monthlyBreakdown.map((row) => [row.commissionEarned, row.billCount]), [[10, 1], [80, 1]]);
  assert.equal(details.topPerformingBills[0].billId, bills.before.id);
});

test('commission needs a sign-in', { skip }, async () => {
  const { guest } = app;
  for (const path of ['employee/commission/wallet', 'mobile/commission/transactions', 'commission/report']) assert.equal((await guest.try('GET', `/${path}`)).status, 401);
});
