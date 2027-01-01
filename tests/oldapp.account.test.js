/** Sign-in, profile, permissions and phones in the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp, PASSWORD, PNG } = require('./support/oldApp');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());

const refused = async (promise, status, code) => {
  const res = await promise;
  assert.equal(res.status, status, res.text);
  if (code) assert.equal(res.body.errorCode, code, res.text);
  return res.body;
};

test('people sign in with their phone, code or email, and the token refreshes', { skip }, async () => {
  const { guest, asha, person, stores, stamp } = app;
  for (const body of [{ mobileNo: `+91 ${asha.mobile}` }, { identifier: asha.code.toLowerCase() }, { email: `asha-${stamp}@test.local` }]) {
    const res = await guest.post('/mobile/auth/login', { ...body, password: PASSWORD });
    assert.equal(res.success, true);
    assert.equal(res.user.employee.id, asha.id);
  }
  const res = await guest.post('/mobile/auth/login', { mobileNo: asha.mobile, password: PASSWORD, fcmToken: `phone-${stamp}` });
  assert.equal(res.user.role, 'SALESMAN');
  assert.equal(res.user.profile.fullName, `Asha ${stamp}`);
  assert.equal(res.user.employee.office.id, stores[0].id);
  assert.equal(res.user.employee.office.maxRadius, 50);
  assert.ok(['MORNING', 'EVENING', 'NIGHT'].includes(res.user.employee.shiftTypeId));
  assert.equal(res.permissions.canPunchInOut, true);
  const next = await guest.post('/mobile/auth/refresh', { refreshToken: res.refreshToken });
  const again = person(next.token);
  assert.equal((await again.get('/mobile/auth/profile')).user.id, asha.userId);
  await again.post('/mobile/auth/logout', {});
  await refused(again.try('GET', '/mobile/auth/profile'), 401);

  await refused(guest.try('POST', '/mobile/auth/login', { mobileNo: asha.mobile, password: 'wrong-pass' }), 401, 'INVALID_CREDENTIALS');
  await refused(guest.try('POST', '/mobile/auth/login', { mobileNo: asha.mobile }), 400, 'MISSING_CREDENTIALS');
  await refused(guest.try('POST', '/auth/hr/login', { email: `asha-${stamp}@test.local`, password: PASSWORD }), 403, 'ROLE_MISMATCH');
  // Other addresses still answer as before.
  await refused(guest.try('GET', '/nothing-here'), 404);
});

test('a phone number and a code alone do not open an account', { skip }, async () => {
  const { guest, admin, employ, crm, stores, asha } = app;
  const { id } = await employ('Newman', stores[0].id);
  const { mobileNumber, employeeCode } = await crm.crmEmployee.findUnique({ where: { id } });
  const found = await guest.post('/mobile/auth/verify-mobile', { mobileNo: mobileNumber });
  assert.deepEqual([found.employeeName, found.employeeCode], ['Newman', '']);
  await refused(guest.try('POST', '/mobile/auth/register', { mobileNo: mobileNumber, employeeCode: 'NOPE-1', password: PASSWORD }), 400, 'CODE_MISMATCH');
  const made = await guest.post('/mobile/auth/register', { mobileNo: mobileNumber, employeeCode, password: PASSWORD });
  assert.equal(made.token, null);
  await refused(guest.try('POST', '/mobile/auth/login', { mobileNo: mobileNumber, password: PASSWORD }), 403, 'ACCOUNT_PENDING');
  const { userId } = await crm.crmEmployee.findUnique({ where: { id } });
  await crm.crmUser.update({ where: { id: userId }, data: { active: 1 } });
  assert.equal((await guest.post('/mobile/auth/login', { mobileNo: mobileNumber, password: PASSWORD })).user.employee.id, id);
  await refused(guest.try('POST', '/mobile/auth/register', { mobileNo: mobileNumber, employeeCode, password: PASSWORD }), 400, 'ALREADY_REGISTERED');

  // A forgotten password goes to HR and changes nothing by itself.
  await guest.post('/mobile/auth/forgot-password', { identifier: asha.mobile, newPassword: 'stolen-pass-1' });
  await refused(guest.try('POST', '/mobile/auth/login', { mobileNo: asha.mobile, password: 'stolen-pass-1' }), 401);
  assert.equal((await guest.post('/mobile/auth/verify-identifier', { identifier: 'nobody' })).employeeName, 'Employee');
  assert.ok(admin);
});

test('the profile keeps what HR decides, and shows the photo without a sign-in header', { skip }, async () => {
  const { ravi, api, stamp } = app;
  const { profile } = await ravi.put('/mobile/auth/profile', { fullName: `Ravi ${stamp}`, phone: ravi.mobile, bio: 'Hello', departmentId: 1, shiftTypeId: 'NIGHT', workModeId: 'REMOTE' });
  assert.equal(profile.bio, 'Hello');
  assert.equal((await ravi.get('/mobile/auth/profile')).user.employee.workModeId, 'OFFICE');
  await refused(ravi.try('PUT', '/mobile/auth/profile', { fullName: 'Somebody Else' }), 403);

  const { profile: { avatarUrl } } = await ravi.post('/mobile/auth/profile/avatar', { imageBase64: `data:image/png;base64,${PNG}` });
  const photo = await fetch(avatarUrl);
  assert.equal(photo.status, 200);
  assert.match(photo.headers.get('content-type'), /image\/png/);
  assert.equal((await fetch(avatarUrl.replace(/key=\w{4}/, 'key=0000'))).status, 401);
  assert.equal((await fetch(avatarUrl.replace(/until=\d/, 'until=9'))).status, 401);
  await refused(ravi.try('POST', '/mobile/auth/profile/avatar', { imageBase64: 'aGVsbG8=' }), 400);
  assert.equal((await ravi.del('/mobile/auth/profile/avatar')).profile.avatarUrl, null);
  assert.equal((await fetch(avatarUrl)).status, 404);
  assert.ok(Array.isArray((await ravi.get('/mobile/auth/departments')).departments));
  assert.ok(api);
});

test('a new password signs out the other phones only', { skip }, async () => {
  const { guest, hire, stores, person } = app;
  const kiran = await hire('Kiran', stores[0].id);
  const other = person((await guest.post('/mobile/auth/login', { mobileNo: kiran.mobile, password: PASSWORD })).token);
  await refused(kiran.try('POST', '/mobile/auth/change-password', { currentPassword: 'wrong', newPassword: 'fresh-pass-1' }), 400);
  await kiran.post('/mobile/auth/change-password', { currentPassword: PASSWORD, newPassword: 'fresh-pass-1' });
  await kiran.get('/mobile/auth/profile');
  await refused(other.try('GET', '/mobile/auth/profile'), 401);
});

test('HR opens a closed part of the app on request', { skip }, async () => {
  const { asha, admin, hr } = app;
  await admin.put(`/crm/hr/employees/${asha.id}/features`, { leave: false }).catch(async () => app.crm.hrFeatureAccess.create({ data: { employee_id: asha.id, feature: 'leave', enabled: false } }));
  assert.equal((await asha.get('/permissions/my-permissions')).canApplyLeave, false);
  const { features } = await asha.get('/mobile/features/access');
  assert.equal(features.find((row) => row.name === 'leave').active, false);

  const asked = await asha.post('/permissions/request', { featureName: 'Leave', permissionKey: 'canApplyLeave', reason: 'sick' });
  assert.equal((await asha.post('/permissions/request', { featureName: 'Leave', permissionKey: 'canApplyLeave' })).requestId, asked.requestId);
  await refused(asha.try('GET', '/access-requests'), 403);
  const list = await hr.get('/access-requests?status=PENDING');
  const row = list.data.find((item) => item.id === asked.requestId);
  assert.equal(row.employee.firstName, 'Asha');
  assert.equal((await hr.post(`/access-requests/${row.id}/approve`, {})).request.status, 'APPROVED');
  assert.equal((await asha.get('/permissions/my-permissions')).permissions.canApplyLeave, true);
});

test('the staff list hides pay and phones of colleagues', { skip }, async () => {
  const { asha, ravi, hr } = app;
  const { data } = await asha.get('/Employee/GetEmployeeList');
  assert.ok(data.every((row) => row.branchId === asha.user.employee.officeId));
  assert.equal(data.find((row) => row.employeeID === asha.id).mobileNo, asha.mobile);
  assert.ok(data.filter((row) => row.employeeID !== asha.id).every((row) => row.mobileNo === '' && row.salary === 0));
  const all = await hr.get('/Employee/GetEmployeeList?limit=500');
  assert.ok(all.data.some((row) => row.employeeID === ravi.id && row.mobileNo === ravi.mobile));
  assert.equal((await hr.get('/Employee/GetEmployeeList?limit=1')).data.length, 1);
});

test('a phone belongs to who signed in last on it', { skip }, async () => {
  const { asha, ravi, crm, stamp } = app;
  const token = `device-${stamp}`;
  await asha.post('/devices/register', { token, platform: 'android' });
  assert.equal((await ravi.post('/devices/register', { token, platform: 'android' })).device.userId, ravi.userId);
  await asha.post('/devices/unregister', { token });
  assert.ok(await crm.hrDevice.findUnique({ where: { token } }));
  await ravi.post('/devices/unregister', { token });
  assert.equal(await crm.hrDevice.findUnique({ where: { token } }), null);
});
