/** Payslips, the wallet, expenses, RKD and bank details of the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { skip } = require('./support/api');
const { startOldApp, PNG } = require('./support/oldApp');
const { addDays, dayOf, eachDay, momentOf, monthRange } = require('../src/modules/hr/shared/day');
const { pdfImage } = require('../src/modules/old-app/pdfImage');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());

const today = dayOf(Date.now());
const lastDay = addDays(`${today.slice(0, 7)}-01`, -1);
const last = { year: Number(lastDay.slice(0, 4)), month: Number(lastDay.slice(5, 7)) };
const photo = `data:image/png;base64,${PNG}`;
const key = () => `form-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.02, `${a} is not ${b}`);

test('an advance is asked for in the app, approved by HR and shown in the wallet', { skip }, async () => {
  const { asha, hr, admin } = app;
  const ask = (amount) => asha.try('POST', '/employee/wallet/advance', { amount, months: 2, reason: 'Fees' });
  const early = await ask(1000);
  assert.deepEqual([early.status, early.body.success], [400, false]);
  await admin.put(`/crm/hr/salary-structures/${asha.id}`, { basic: 20000, hra: 7000, medical: 1000, travel: 2000, advance_limit: 5000, professional_tax: 200, pf_enabled: true, pf_rate: 12 });
  assert.equal((await ask(6000)).status, 400);
  const { advance } = (await ask(3000)).body;
  assert.deepEqual([advance.monthlyEmi, advance.status, typeof advance.id], [1500, 'PENDING', 'number']);
  const { advances } = await hr.get('/payroll/admin/advances?status=PENDING');
  assert.deepEqual([advances[0].employeeCode, advances[0].advanceLimit], [asha.code, 5000]);
  assert.equal((await asha.try('GET', '/payroll/admin/advances')).status, 403);
  const review = (body) => hr.put(`/payroll/admin/advances/${advance.id}/review`, body);
  assert.equal((await review({ action: 'APPROVE', months: 3 })).advance.monthlyEmi, 1000);
  assert.equal((await review({ action: 'APPROVE', months: 3 })).advance.status, 'APPROVED');
  const { wallet } = await asha.get('/employee/wallet');
  assert.deepEqual([wallet.advanceLimit, wallet.usedAmount, wallet.remainingAmount, wallet.activeAdvance.remainingAmount, wallet.activeAdvance.pendingEmis], [5000, 3000, 2000, 3000, 3]);
  assert.equal(wallet.advances.length, 1);
});

test('an expense with a photo is filed once, and its receipt opens as a PDF', { skip }, async () => {
  const { asha, ravi, hr, crm } = app;
  const form = { requestId: key(), category: 'accommodation', amount: 450.5, description: 'Hotel in Pune', date: `${lastDay}T00:00:00.000`, imageBase64: photo };
  const { expense } = await asha.post('/employee/expenses', form);
  assert.deepEqual([expense.category, expense.status, expense.amount, expense.hasReceipt, expense.date], ['accommodation', 'pending', 450.5, true, `${lastDay}T00:00:00.000Z`]);
  assert.equal((await asha.post('/employee/expenses', form)).expense.id, expense.id);
  assert.equal(await crm.hrFile.count({ where: { employee_id: asha.id } }), 1);
  assert.equal((await asha.try('POST', '/employee/expenses', { ...form, requestId: key(), amount: -1 })).status, 400);
  assert.equal(await crm.hrFile.count({ where: { employee_id: asha.id } }), 1);
  const path = expense.receiptPdfUrl.replace('/api', '');
  const receipt = await asha.try('GET', path);
  assert.match(receipt.text, /^%PDF/);
  assert.match(receipt.text, /\/Subtype \/Image \/Width 1 /);
  assert.equal((await ravi.try('GET', path)).status, 404);
  assert.equal((await asha.get('/employee/wallet')).wallet.pendingClaims, 450.5);
  const listed = (await hr.get('/hr/expenses?status=PENDING')).expenses.find((row) => row.id === expense.id);
  assert.equal(listed.employeeId, asha.code);
  assert.equal((await hr.post(`/hr/expenses/${expense.id}/approve`, { reviewNote: 'Approved' })).expense.status, 'approved');
  assert.equal((await asha.try('GET', '/hr/expenses')).status, 403);
  const { expenses } = await asha.get('/employee/expenses');
  assert.deepEqual([expenses[0].status, expenses[0].reviewedBy], ['approved', 'Meera HR']);
});

test('RKD for one sale can be asked for once', { skip }, async () => {
  const { asha, ravi, hr } = app;
  const proposal = await asha.post('/employee/rkd/calculate', { productName: 'Cap', quantity: 2, saleAmount: 1000 });
  assert.equal(typeof proposal.commissionAmount, 'number');
  const form = { productName: 'Cap', quantity: 2, commissionAmount: 300, saleReference: 'inv-77', particulars: 'Sold with the set', requestId: key() };
  const { rkd } = await asha.post('/employee/rkd', form);
  assert.deepEqual([rkd.saleReference, rkd.status], ['INV-77', 'PENDING']);
  assert.equal((await asha.post('/employee/rkd', form)).rkd.id, rkd.id);
  const again = await asha.try('POST', '/employee/rkd', { ...form, requestId: key() });
  assert.deepEqual([again.status, again.body.errorCode, again.body.existingRequestId], [400, 'rkd/duplicate-sale-reference', String(rkd.id)]);
  assert.equal((await asha.get(`/employee/rkd/${rkd.id}`)).rkd.productName, 'Cap');
  assert.equal((await ravi.try('GET', `/employee/rkd/${rkd.id}`)).status, 404);
  await hr.post(`/crm/hr/rkd/${rkd.id}/review`, { decision: 'APPROVED', salary_year: last.year, salary_month: last.month });
  assert.equal((await asha.get('/employee/rkd')).requests[0].adjustmentStatus, 'APPROVED');
});

test('the slip adds up before and after HR approves the month', { skip }, async () => {
  const { asha, ravi, hr, admin, crm } = app;
  const { from, to } = monthRange(last.year, last.month);
  const days = eachDay(from, to);
  // One day is missing, one is half.
  await crm.hrAttendance.createMany({ data: days.slice(1).map((day, i) => ({ employee_id: asha.id, day, check_in: momentOf(day, '10:00'), check_out: momentOf(day, i ? '19:00' : '14:00'), status: i ? 'PRESENT' : 'HALF_DAY', source: 'APP' })) });
  const query = `month=${last.month}&year=${last.year}`;
  const check = (slip) => {
    close(slip.basicSalary + slip.hra + slip.travelAllowance + slip.medicalAllowance + slip.specialAllowance + slip.bonus + slip.incentive, slip.fixedGrossSalary);
    close(slip.fixedGrossSalary + slip.holidayWeeklyOffPay + slip.overtimeAmount, slip.totalEarnings);
    close(slip.extraHolidayPayout + slip.extraWeeklyOffPayout, slip.holidayWeeklyOffPay);
    close(slip.absentDeduction + slip.halfDayDeduction + slip.leaveDeduction + slip.pf + slip.esic + slip.otherDeductions + slip.advanceDeduction, slip.totalDeductions);
    close(slip.totalEarnings - slip.totalDeductions, slip.netSalary);
    close(slip.netSalary + slip.expenseReimbursement + slip.rkdIncentive + slip.commissionEarned, slip.totalTakeHomePay);
  };
  const { salarySlip: open } = await asha.get(`/salary/slip?${query}`);
  check(open);
  assert.deepEqual([open.fixedGrossSalary, open.pf, open.expenseReimbursement, open.rkdIncentive, open.paymentStatus, typeof open.month], [30000, 2400, 450.5, 300, 'PENDING', 'string']);
  assert.deepEqual([open.reimbursements.expenses[0].category, open.rkdRequests[0].reference], ['Accommodation', 'INV-77']);
  assert.equal((await asha.try('GET', `/salary/slip?${query}&employeeId=${ravi.id}`)).status, 403);
  const { summary, dates } = (await asha.get(`/mobile/payroll/date-wise?${query}`)).data;
  assert.equal(dates.length, days.length);
  assert.deepEqual([summary.netSalary, summary.isFinalized, summary.halfDays], [open.netSalary, false, open.halfDays]);
  close(dates.reduce((sum, d) => sum + d.earnedAmount, 0) + summary.calendarAdjustment, summary.totalEarnedFromDates + summary.extraAttendancePayout);
  assert.deepEqual((await asha.get('/mobile/payroll/slips')).data, []);
  const draft = await asha.try('GET', `/mobile/payroll/slips/download?${query}`);
  assert.match(draft.text, /^%PDF/);
  assert.match(draft.text, /not final yet/);

  const { approved, failed } = await admin.post('/crm/hr/payroll/approve', { ...last, employee_ids: [asha.id] });
  assert.deepEqual(failed, []);
  const [slip] = (await asha.get('/mobile/payroll/slips')).data;
  check(slip);
  assert.deepEqual([slip.id, slip.month, slip.year, slip.netSalary, slip.deductions, slip.status], [approved[0].id, last.month, last.year, open.netSalary, open.totalDeductions, 'APPROVED']);
  assert.deepEqual([slip.expenseReimbursement, slip.rkdRequests.length], [450.5, 1]);
  assert.equal((await asha.get('/employee/rkd')).requests[0].isSalaryCredited, true);
  assert.equal((await asha.get('/mobile/payroll/date-wise?' + query)).data.summary.isFinalized, true);
  const path = `/mobile/payroll/slips/${slip.id}/download`;
  for (const who of [asha, hr]) assert.match((await app.guest.try('GET', `${path}?token=${who.token}`)).text, /^%PDF/);
  assert.equal((await ravi.try('GET', path)).status, 404);

  await admin.post('/crm/hr/payroll/pay', { ids: [slip.id] });
  assert.equal((await asha.get('/employee/expenses')).expenses[0].status, 'reimbursed');
  assert.equal((await asha.get('/mobile/payroll/slips')).data[0].paymentStatus, 'PAID');
  const { payrollRuns } = await hr.get('/hr/payroll/runs');
  const run = payrollRuns.find((row) => row.id === app.stores[0].id);
  assert.deepEqual([run.status, run.totalAmount, run.employeeCount], ['completed', slip.totalTakeHomePay, 1]);
  const stats = (await hr.get('/hr/payroll/stats')).data;
  assert.ok(stats.totalMonthlyPayroll >= 30000 && stats.activeEmployees >= 2);
  assert.equal((await asha.try('GET', '/hr/payroll/stats')).status, 403);
});

test('new bank details wait for HR and are never shown in full', { skip }, async () => {
  const { ravi, hr } = app;
  const first = await ravi.get('/employee/wallet/bank-details');
  assert.deepEqual([first.canEditDirectly, first.latestRequest, first.bankDetails.accountNumber], [true, null, null]);
  const form = { bankName: 'HDFC Bank', accountNumber: '50100 1234 5678', ifscCode: 'hdfc0001234', accountType: 'savings account', branchName: 'Camp' };
  assert.equal((await ravi.try('POST', '/employee/wallet/bank-details/request', { reason: 'New bank' })).status, 400);
  await ravi.post('/employee/wallet/bank-details', form);
  const waiting = await ravi.get('/employee/wallet/bank-details');
  assert.deepEqual([waiting.canEditDirectly, waiting.latestRequest.status, waiting.bankDetails.accountNumber], [false, 'PENDING', null]);
  const { requests } = await hr.get('/admin/bank-edit-requests');
  const row = requests.find((r) => r.employeeCode === ravi.code);
  assert.match(row.requestedBank.accountNumber, /^\D+5678$/);
  assert.equal((await ravi.try('POST', `/admin/bank-edit-requests/${row.id}/action`, { action: 'APPROVED' })).status, 403);
  await hr.post(`/admin/bank-edit-requests/${row.id}/action`, { action: 'APPROVED' });
  const { bankDetails } = await ravi.get('/employee/wallet/bank-details');
  assert.deepEqual([bankDetails.bankName, bankDetails.ifscCode, bankDetails.accountType], ['HDFC Bank', 'HDFC0001234', 'Savings']);
  assert.match(bankDetails.accountNumber, /5678$/);
});

test('transparent PNGs turn white in a PDF, and broken files give no photo', () => {
  const chunk = (type, data) => Buffer.concat([Buffer.from([0, 0, data.length >> 8, data.length & 255]), Buffer.from(type), data, Buffer.alloc(4)]);
  const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
  // A red and an empty pixel, then a line that only says how it differs from the one above.
  const lines = Buffer.from([0, 255, 0, 0, 255, 9, 9, 9, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(lines)), chunk('IEND', Buffer.alloc(0))]);
  const image = pdfImage({ mime_type: 'image/png', data: png });
  assert.deepEqual([...zlib.inflateSync(image.data)], [255, 0, 0, 255, 255, 255, 255, 0, 0, 255, 255, 255]);
  assert.equal(pdfImage({ mime_type: 'image/png', data: png.subarray(0, 50) }), null);
  assert.equal(pdfImage({ mime_type: 'image/webp', data: png }), null);
});
