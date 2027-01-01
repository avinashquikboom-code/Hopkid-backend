/** People for the tests of the old app's routes. */
const { startApi } = require('./api');

const PASSWORD = 'staff-pass-1';
const STORE = { latitude: 19.06, longitude: 72.83 };
// A picture of one pixel.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Starts the API with two stores, an employee in each, and an HR person who sees every store. */
async function startOldApp() {
  const api = await startApi();
  const { crm } = require('../../src/database');
  const stamp = `${Date.now().toString(36)}${process.pid}`;
  let count = 0;
  const phone = () => `9${String(Date.now()).slice(-7)}${String(10 + (count += 1)).slice(-2)}`;
  const person = (token) => {
    const at = (path) => (path.startsWith('/crm') ? path : `//api${path}`);
    const send = (method) => (path, body) => api.must(method, at(path), { token, body });
    return { token, get: send('GET'), post: send('POST'), put: send('PUT'), patch: send('PATCH'), del: send('DELETE'), try: (method, path, body) => api.call(method, at(path), { token, body }) };
  };
  const admin = person(api.tokens.crm);
  const guest = person();
  const stores = [];
  for (const city of ['Mumbai', 'Pune']) {
    stores.push(await crm.crmBranch.create({ data: { code: `${city}-${stamp}`, name: `${city} ${stamp}`, city, state: 'Maharashtra', latitude: String(STORE.latitude), longitude: String(STORE.longitude) } }));
  }
  const employ = async (firstName, branchId, more = {}) =>
    (await admin.post('/crm/hr/employees', { firstName, lastName: stamp, phone: phone(), designation: 'Sales Executive', branchId, joiningDate: '2026-01-01', email: `${firstName}-${stamp}@test.local`.toLowerCase(), ...more })).item;
  async function hire(firstName, branchId, more) {
    const item = await employ(firstName, branchId, more);
    await admin.post(`/crm/hr/employees/${item.id}/account`, { username: `${firstName}-${stamp}`, password: PASSWORD });
    const { mobileNumber } = await crm.crmEmployee.findUnique({ where: { id: item.id } });
    const { token, user } = await guest.post('/mobile/auth/login', { mobileNo: mobileNumber, password: PASSWORD });
    return { ...person(token), id: item.id, userId: user.id, mobile: mobileNumber, code: user.employee.employeeCode, user };
  }
  const asha = await hire('Asha', stores[0].id);
  const ravi = await hire('Ravi', stores[1].id);
  const role = await crm.crmRole.findUnique({ where: { name: 'HR Manager' } });
  await admin.post('/crm/users', { username: `hr-${stamp}`, password: PASSWORD, name: 'Meera HR', email: `hr-${stamp}@test.local`, roleId: role.id });
  const hr = person((await guest.post('/auth/hr/login', { email: `hr-${stamp}@test.local`, password: PASSWORD })).token);
  return { api, crm, stamp, stores, admin, guest, asha, ravi, hr, person, employ, hire, phone, stop: api.stop };
}

module.exports = { startOldApp, PASSWORD, STORE, PNG };
