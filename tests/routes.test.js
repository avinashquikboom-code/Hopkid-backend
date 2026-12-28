const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startApi, routes } = require('./support/api');

/** An id that exists nowhere, so that nothing is changed. */
const MISSING_ID = '987654321';

let api;
test.before(async () => {
  if (!skip) api = await startApi();
});
test.after(() => api?.stop());

test('every route the front ends call exists and never fails with a server error', { skip }, async () => {
  const { call, tokens, must } = api;
  const { data } = await must('POST', '/auth/register', { body: { fullName: 'Route Check', email: `routes-${Date.now()}@test.local`, password: 'secret-123' } });
  // The pages of an employee need an account that belongs to one.
  const { item: person } = await must('POST', '/crm/hr/employees', { token: tokens.crm, body: { firstName: 'Route', lastName: 'Check', phone: '9876500001', designation: 'Sales Executive', email: `staff-${Date.now()}@test.local` } });
  const { item: account } = await must('POST', `/crm/hr/employees/${person.id}/account`, { token: tokens.crm, body: { username: `routes-${Date.now()}`, password: 'secret-123' } });
  const employee = (await must('POST', '/crm/auth/login', { body: { username: account.username, password: 'secret-123' } })).token;

  const tokenOf = (path) => (path.startsWith('/crm/hr/me') ? employee : /^\/(crm|pos|delivery-agent)/.test(path) ? tokens.crm : /^\/(admin|ecommerce|reports)/.test(path) ? tokens.admin : data.accessToken);

  const problems = [];
  for (const [method, path] of routes()) {
    if (/logout/.test(path)) continue;
    const url = path.replace(/:\w+/g, MISSING_ID) + (path === '/crm/reports/run' ? '?report=stock-summary' : '');
    const res = await call(method, url, { token: tokenOf(path), body: ['GET', 'DELETE'].includes(method) ? undefined : {} });
    if (res.status >= 500 || res.body?.code === 'ROUTE_NOT_FOUND' || res.status === 401 && !/login|refresh/.test(path)) problems.push(`${method} ${url}: ${res.status} ${res.text.slice(0, 200)}`);
    // Lists and overviews work on an empty database too.
    else if (method === 'GET' && !path.includes(':') && !/lookup|variants\/barcode/.test(path) && res.status !== 200) problems.push(`${method} ${url}: ${res.status} ${res.text.slice(0, 200)}`);
  }
  assert.deepEqual(problems, []);
});

test('every CRM report runs', { skip }, async () => {
  const { REPORTS } = require('../src/modules/crm/reports/reports.service');
  const { must, tokens } = api;
  for (const report of Object.keys(REPORTS)) {
    const { rows } = await must('GET', `/crm/reports/run?report=${report}&fromDate=2026-04-01&toDate=2027-03-31&branchId=1`, { token: tokens.crm });
    assert.ok(Array.isArray(rows), report);
  }
});
