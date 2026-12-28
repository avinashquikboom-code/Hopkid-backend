/** The rules of attendance and pay, without a database. */
const test = require('node:test');
const assert = require('node:assert/strict');
const attendance = require('../src/modules/hr/attendance/attendance.calc');
const { calculatePayslip, rupeesInWords, instalmentOf } = require('../src/modules/hr/payroll/payroll.calc');
const { eachDay, monthRange, weekdayOf, dayOf, momentOf } = require('../src/modules/hr/shared/day');

const SHIFT = { name: 'General', start_time: '10:00', end_time: '19:00', working_days: [1, 2, 3, 4, 5, 6], grace_minutes: 15 };
const AFTER = '2027-01-01';
/** A month in which somebody came on every working day, with changes for single days. */
const month = (year, number, changes = {}, extra = {}) => {
  const { from, to } = monthRange(year, number);
  const records = eachDay(from, to).filter((day) => (day in changes ? changes[day] : weekdayOf(day) !== 7)).map((day) => ({ day, status: 'PRESENT', check_in: momentOf(day, '10:00'), check_out: momentOf(day, '19:00'), ...changes[day] }));
  return attendance.classifyMonth({ year, month: number, today: AFTER, records, defaultShift: SHIFT, ...extra });
};
const pay = (totals, structure = {}, extras = {}) => calculatePayslip({ structure: { basic: 30000, ...structure }, attendance: totals, extras });

test('a full month pays exactly the gross, however long the month is', () => {
  for (const [year, number] of [[2026, 2], [2026, 4], [2026, 12], [2028, 2]]) {
    const { totals } = month(year, number);
    assert.equal(totals.absent, 0);
    assert.equal(pay(totals).net, 30000, `${number}/${year}`);
  }
});

test('one absent day costs a thirtieth and a half day costs a sixtieth', () => {
  const { totals } = month(2026, 2, { '2026-02-03': false, '2026-02-04': { status: 'HALF_DAY' } });
  assert.equal(totals.absent, 1);
  assert.equal(totals.half_days, 1);
  const slip = pay(totals);
  assert.equal(slip.net, 28500);
  assert.deepEqual(slip.deductions.map((d) => [d.code, d.amount]), [['half_days', 500], ['absence', 1000]]);
});

test('every day belongs to exactly one group', () => {
  const { days, totals } = month(2026, 12, { '2026-12-01': false, '2026-12-06': {}, '2026-12-25': false }, {
    holidays: [{ day: '2026-12-25', name: 'Christmas' }], leaves: [{ status: 'APPROVED', type: 'CASUAL', from_day: '2026-12-10', to_day: '2026-12-10' }],
  });
  assert.equal(days.length, 31);
  assert.equal(totals.weekly_offs_worked, 1);
  assert.equal(totals.holidays, 1);
  assert.equal(days[24].status, 'HOLIDAY');
  // Who came although on leave is present, and the leave is not counted as well.
  assert.equal(days[9].status, 'PRESENT');
  assert.equal(totals.present + totals.half_days + totals.absent + totals.paid_leave + totals.unpaid_leave, totals.working_days);
});

test('a worked weekly off pays one extra day', () => {
  const slip = pay(month(2026, 12, { '2026-12-06': {} }).totals);
  assert.equal(slip.extra_days.amount, 1000);
  assert.equal(slip.net, 31000);
});

test('HR decides how an extra day is paid', () => {
  const { totals } = month(2026, 12, { '2026-12-06': {} });
  const extra = (rules) => calculatePayslip({ structure: { basic: 30000 }, attendance: totals, rules }).extra_days.amount;
  assert.equal(extra({ extra_day_value: 1.5 }), 1500);
  assert.equal(extra({ extra_day_method: 'FIXED', extra_day_value: 700 }), 700);
  assert.equal(extra({ extra_day_min_present: 28 }), 0);
  assert.equal(extra({ extra_day_pay: false }), 0);
});

test('paid leave stops at the monthly limit', () => {
  const off = Object.fromEntries(eachDay('2026-12-07', '2026-12-12').map((day) => [day, false]));
  const { totals } = month(2026, 12, off, { leaves: [{ status: 'APPROVED', type: 'EARNED', from_day: '2026-12-07', to_day: '2026-12-12' }], paidLeaveCap: 4 });
  assert.equal(totals.paid_leave, 4);
  assert.equal(totals.unpaid_leave, 2);
  assert.equal(pay(totals).net, 28000);
});

test('days before joining and days that have not come yet are not paid', () => {
  const joined = month(2026, 4, Object.fromEntries(eachDay('2026-04-01', '2026-04-15').map((day) => [day, false])), { joiningDay: '2026-04-16' });
  assert.equal(pay(joined.totals).net, 15000);
  const open = month(2026, 4, Object.fromEntries(eachDay('2026-04-11', '2026-04-30').map((day) => [day, false])), { today: '2026-04-10' });
  assert.equal(open.totals.absent, 0);
  assert.ok(pay(open.totals).net < 30000);
});

test('worked hours leave out breaks and decide the status', () => {
  const day = '2026-12-07';
  const at = (time, next) => momentOf(day, time, next);
  const breaks = [{ start_at: at('13:00'), end_at: at('14:00') }, { start_at: at('16:00'), end_at: at('16:30') }];
  assert.equal(attendance.workedSeconds({ checkIn: at('10:00'), checkOut: at('19:00'), breaks }), 7.5 * 3600);
  const settings = { full_day_hours: 8, half_day_hours: 4 };
  assert.equal(attendance.statusAfter(8 * 3600, settings), 'PRESENT');
  assert.equal(attendance.statusAfter(8 * 3600 - 1, settings), 'HALF_DAY');
  assert.equal(attendance.statusAfter(4 * 3600 - 1, settings), 'ABSENT');
  assert.equal(attendance.isLate(at('10:15'), day, SHIFT), false);
  assert.equal(attendance.isLate(at('10:16'), day, SHIFT), true);
});

test('overtime counts only what is outside the shift, also at night', () => {
  const day = '2026-12-07';
  assert.equal(attendance.overtimeOf({ day, checkIn: momentOf(day, '09:00'), checkOut: momentOf(day, '20:30'), breaks: [], shift: SHIFT }).total, 150);
  const night = { ...SHIFT, start_time: '22:00', end_time: '06:00' };
  assert.equal(attendance.overtimeOf({ day, checkIn: momentOf(day, '22:00'), checkOut: momentOf(day, '07:00', 1), breaks: [], shift: night }).total, 60);
});

test('days are days in India', () => {
  assert.equal(dayOf('2026-12-31T18:29:59Z'), '2026-12-31');
  assert.equal(dayOf('2026-12-31T18:30:00Z'), '2027-01-01');
});

test('the distance to the store is right within a metre', () => {
  assert.equal(attendance.distanceMetres({ lat: 19, lng: 72 }, { lat: 19, lng: 72 }), 0);
  assert.ok(Math.abs(attendance.distanceMetres({ lat: 19, lng: 72 }, { lat: 19.001, lng: 72 }) - 111) <= 1);
});

test('statutory deductions, policies, overtime and additions', () => {
  const { totals } = month(2026, 4);
  const slip = pay({ ...totals, late: 5 }, { basic: 20000, hra: 10000, pf_enabled: true, pf_rate: 12, esic_enabled: true, esic_rate: 0.75, professional_tax: 200, tds: 100 }, {
    overtimeMinutes: 120, commission: 1500, claims: 700, rkd: 300, targetBonus: 1000, commissionAdjustment: -100, policies: [{ name: 'Late', type: 'LATE_MARK', deduction_type: 'FIXED', value: 50, free_count: 3 }],
  });
  assert.equal(slip.overtime.amount, 250);
  assert.equal(slip.total_deductions, 2400 + 225 + 200 + 100 + 100);
  assert.equal(slip.net, 30250 - 3025);
  assert.equal(slip.take_home, 27225 + 1500 + 700 + 300 + 1000 - 100);
});

test('deductions never exceed the earnings and an advance stays owed', () => {
  const nobody = month(2026, 4, Object.fromEntries(eachDay('2026-04-01', '2026-04-30').map((day) => [day, false])));
  const slip = pay(nobody.totals, { professional_tax: 100000 }, { advances: [{ id: 1, amount: 5000, monthly_emi: 1000, paid_amount: 0 }] });
  assert.equal(slip.net, 0);
  assert.deepEqual(slip.advances, []);
  assert.equal(instalmentOf({ amount: 5000, monthly_emi: 1666.67, paid_amount: 3333.34 }), 1666.66);
});

test('amounts in words', () => {
  assert.equal(rupeesInWords(125000.5), 'One Lakh Twenty Five Thousand Rupees and Fifty Paise Only');
  assert.equal(rupeesInWords(0), 'Zero Rupees Only');
  assert.equal(rupeesInWords(10000019), 'One Crore Nineteen Rupees Only');
});

test('maternity leave is paid on every day and leaves the monthly limit to the other types', () => {
  const leaves = [{ status: 'APPROVED', type: 'MATERNITY', from_day: '2026-12-01', to_day: '2026-12-19' }, { status: 'APPROVED', type: 'CASUAL', from_day: '2026-12-21', to_day: '2026-12-26' }];
  const off = Object.fromEntries(eachDay('2026-12-01', '2026-12-26').map((day) => [day, false]));
  const { totals } = month(2026, 12, off, { leaves, paidLeaveCap: 4 });
  assert.equal(totals.paid_leave, 17 + 4);
  assert.equal(totals.unpaid_leave, 2);
});

test('people who share one address do not use up the requests of each other', () => {
  const { rateLimit } = require('../src/common/middleware/rateLimit');
  const ask = (limit, id) => { let refused; limit({ ip: '10.0.0.1', employee: { id } }, null, (err) => { refused = err?.statusCode ?? null; }); return refused; };
  const byPerson = rateLimit({ max: 2, by: (req) => req.employee.id });
  assert.deepEqual([1, 1, 2, 2, 1, 3].map((id) => ask(byPerson, id)), [null, null, null, null, 429, null]);
  const byAddress = rateLimit({ max: 2 });
  assert.deepEqual([1, 2, 3].map((id) => ask(byAddress, id)), [null, null, 429]);
});
