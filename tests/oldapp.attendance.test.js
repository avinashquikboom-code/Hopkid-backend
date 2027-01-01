/** Punches, overtime, corrections and attendance reports in the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp, STORE, PNG } = require('./support/oldApp');

let app;
let day;
let today;
test.before(async () => {
  if (skip) return;
  app = await startOldApp();
  day = require('../src/modules/hr/shared/day');
  today = day.dayOf(Date.now());
});
test.after(() => app?.stop());

const refused = async (promise, status, text) => {
  const res = await promise;
  assert.equal(res.status, status, res.text);
  if (text) assert.match(res.text, text);
};
const worked = (employee, date, from, to, more = {}) => app.crm.hrAttendance.create({ data: { employee_id: employee.id, day: date, check_in: day.momentOf(date, from), check_out: day.momentOf(date, to), status: 'PRESENT', ...more } });

test('a day at work: punch, break, punch out', { skip }, async () => {
  const { asha } = app;
  assert.equal((await asha.get('/mobile/attendance/today')).data.canPunchIn, true);
  // The phone had no position.
  await refused(asha.try('POST', '/mobile/attendance/punch-in', { latitude: 0, longitude: 0 }), 400, /LOCATION_NEEDED/);
  await refused(asha.try('POST', '/mobile/attendance/punch-in', { latitude: 20, longitude: 72 }), 400, /OUTSIDE_STORE/);
  const { data } = await asha.post('/mobile/attendance/punch-in', { ...STORE, notes: 'Punched in via mobile app', clientTimestamp: '2020-01-01T00:00:00Z' });
  // The clock of the server counts, and the date is a plain day.
  assert.match(data.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(data.date, today);
  assert.ok(Date.now() - new Date(data.checkIn) < 20000);

  assert.deepEqual((await asha.get('/breaks/today')).breaks, []);
  await asha.post('/breaks/start', { type: 'TEA' });
  await refused(asha.try('POST', '/breaks/start', { type: 'TEA' }), 409);
  const { activeBreak } = await asha.get('/breaks/today');
  assert.equal(activeBreak.type, 'TEA');
  const now = (await asha.get('/mobile/attendance/today')).data;
  assert.deepEqual([now.isOnBreak, now.canEndBreak, now.canPunchOut], [true, true, false]);
  assert.equal(now.breakStartTime, activeBreak.startAt);
  await asha.post('/breaks/end', {});
  assert.equal((await asha.get('/breaks/today')).activeBreak, null);
  const out = (await asha.post('/mobile/attendance/punch-out', STORE)).data;
  assert.ok(out.checkOut);
  assert.equal((await asha.get('/mobile/attendance/today')).data.canPunchOut, false);
  await refused(asha.try('POST', '/mobile/attendance/punch-out', STORE), 409);
});

test('the history shows every day of a month once', { skip }, async () => {
  const { ravi, crm } = app;
  const end = day.addDays(`${today.slice(0, 7)}-01`, -1);
  const [year, month] = [Number(end.slice(0, 4)), Number(end.slice(5, 7))];
  const days = day.eachDay(`${end.slice(0, 7)}-01`, end);
  const weekdays = days.filter((d) => day.weekdayOf(d) < 6);
  await worked(ravi, weekdays[0], '10:00', '19:00');
  await worked(ravi, weekdays[1], '11:30', '19:00', { is_late: true });
  await crm.hrAttendance.create({ data: { employee_id: ravi.id, day: weekdays[2], check_in: day.momentOf(weekdays[2], '10:00'), check_out: day.momentOf(weekdays[2], '14:00'), status: 'HALF_DAY', break_seconds: 600 } });
  const { data } = await ravi.get(`/mobile/attendance/history?limit=30&month=${month}&year=${year}`);
  assert.equal(data.attendances.length, days.length);
  const of = (d) => data.attendances.find((row) => row.date === d);
  assert.deepEqual([of(weekdays[0]).status, of(weekdays[1]).status, of(weekdays[2]).status, of(weekdays[3]).status], ['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT']);
  assert.equal(of(days.find((d) => day.weekdayOf(d) === 7)).status, 'WEEKLY_OFF');
  assert.equal(of(weekdays[2]).breakTime.minutes, 10);
  // Without a month it goes back page by page.
  const first = (await ravi.get('/mobile/attendance/history?limit=5')).data;
  const second = (await ravi.get('/mobile/attendance/history?limit=5&page=2')).data;
  assert.equal(first.attendances[0].date, today);
  assert.equal(second.attendances[0].date, day.addDays(today, -5));

  const { schedule } = (await ravi.get(`/mobile/attendance/schedule/monthly?month=${month}&year=${year}`)).data;
  assert.equal(schedule.length, days.length);
  assert.ok(schedule.every((row) => (row.dayOfWeek === 0) === row.isWeekend || row.holiday));
  assert.equal(schedule.find((row) => row.date === weekdays[0]).shift.startTime, '10:00');
});

test('HR sees everybody page by page, others only themselves', { skip }, async () => {
  const { hr, asha, ravi } = app;
  const from = day.addDays(today, -9);
  const own = await asha.get(`/mobile/attendance/all?from=${from}&to=${today}&limit=50&employeeId=${ravi.id}`);
  assert.equal(own.total, 10);
  assert.ok(own.records.every((row) => row.employee.id === asha.id));
  const url = `/mobile/attendance/all?from=${from}&to=${today}&officeId=${ravi.user.employee.officeId}`;
  const all = await hr.get(`${url}&limit=100`);
  assert.equal(all.total, all.records.length);
  // Pages that end in the middle of a person fit together.
  const parts = [];
  for (let page = 1; parts.length < all.total; page += 1) parts.push(...(await hr.get(`${url}&limit=3&page=${page}`)).records);
  assert.deepEqual(parts.map((row) => row.id), all.records.map((row) => row.id));
  const now = await hr.get(`/mobile/attendance/all?from=${today}&to=${today}&limit=100&employeeId=${asha.id}`);
  assert.equal(now.records[0].employee.firstName, 'Asha');
  assert.ok(now.records[0].checkIn);
  const { data } = await hr.get('/hr/attendance-trend');
  assert.equal(data.length, 7);
  assert.equal(data[6].date, today);
  await refused(asha.try('GET', '/hr/attendance-trend'), 403);
});

test('overtime comes from the punches', { skip }, async () => {
  const { ravi } = app;
  const date = day.addDays(today, -20);
  await refused(ravi.try('POST', '/mobile/overtime/request', { date, reason: 'Stock count', totalOvertimeMinutes: 300 }), 400, /no punch/);
  await worked(ravi, date, '10:00', '20:30').catch(() => app.crm.hrAttendance.update({ where: { employee_id_day: { employee_id: ravi.id, day: date } }, data: { check_in: day.momentOf(date, '10:00'), check_out: day.momentOf(date, '20:30') } }));
  const { data } = await ravi.post('/mobile/overtime/request', { date, reason: 'Stock count', totalOvertimeMinutes: 300 });
  assert.deepEqual([data.totalOvertimeMinutes, data.approvalStatus, data.remarks], [90, 'PENDING', 'Stock count']);
  const summary = (await ravi.get(`/mobile/overtime/summary?month=${date.slice(0, 7)}`)).data;
  assert.deepEqual([summary.month, summary.totalMinutes, summary.pendingHours, summary.count], [date.slice(0, 7), 90, 1.5, 1]);
  assert.equal((await ravi.get('/mobile/overtime/history?limit=30')).data.records[0].overtimeDate, date);
  assert.equal((await ravi.get('/mobile/overtime/today')).data.scheduledShift.startTime, '10:00');
});

test('a correction is asked for, rejected, sent again and approved', { skip }, async () => {
  const { asha, hr } = app;
  const date = day.addDays(today, -3);
  const body = { attendanceDate: date, currentStatus: 'ABSENT', requestedStatus: 'LATE', reason: 'GPS', supportingDoc: `data:image/jpeg;base64,${PNG}` };
  const { request } = await asha.post('/mobile/attendance/correction-request', body);
  assert.equal((await fetch(request.supportingDoc)).status, 200);
  await refused(asha.try('POST', '/mobile/attendance/correction-request', body), 409);
  await refused(asha.try('GET', '/hr/attendance/correction-requests'), 403);
  const row = (await hr.get(`/hr/attendance/correction-requests?status=PENDING&from=${date}&to=${date}`)).data.find((r) => r.id === request.id);
  assert.equal(row.employeeId, asha.code);
  await hr.patch(`/hr/attendance/correction-requests/${row.id}`, { status: 'REJECTED', reviewNote: '' });
  assert.equal((await asha.get('/mobile/attendance/my-corrections')).requests[0].reviewNote, 'Rejected by HR');
  const again = await asha.post(`/mobile/attendance/correction-request/resubmit/${row.id}`, { ...body, supportingDoc: null });
  const done = await hr.post('/hr/attendance/correction-requests/bulk-review', { ids: [again.requestId, '999999'], status: 'APPROVED', reviewNote: '' });
  assert.deepEqual([done.processedCount, done.failedCount], [1, 1]);
  const { data } = await asha.get(`/mobile/attendance/history?limit=30&month=${Number(date.slice(5, 7))}&year=${date.slice(0, 4)}`);
  assert.match(data.attendances.find((d) => d.date === date).status, /^PRESENT$|_WORKED$/);
});

test('reports open in the browser of the phone with the token in the address', { skip }, async () => {
  const { asha, ravi, hr, api } = app;
  const open = (path) => fetch(`http://127.0.0.1:${api.port}/api${path}`);
  const month = today.slice(0, 7);
  // The app writes the second question mark itself.
  for (const path of [`/mobile/attendance/my-report/download?month=${month}?token=${asha.token}`, `/mobile/attendance/my-report/download?token=${asha.token}`, `/mobile/attendance/report/download?month=${month}&token=${hr.token}`, `/mobile/attendance/report/download?employeeId=${ravi.id}&token=${hr.token}`]) {
    const res = await open(path);
    assert.equal(res.status, 200, path);
    assert.match(Buffer.from(await res.arrayBuffer()).toString('latin1'), /^%PDF-1\.4[\s\S]*%%EOF$/);
  }
  const csv = await open(`/hr/attendance/correction-requests/export?token=${hr.token}`);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal((await open(`/mobile/attendance/report/download?token=${asha.token}`)).status, 403);
  assert.equal((await open('/mobile/attendance/my-report/download')).status, 401);
  // No other page takes a token from the address.
  assert.equal((await open(`/mobile/attendance/today?token=${asha.token}`)).status, 401);
});
