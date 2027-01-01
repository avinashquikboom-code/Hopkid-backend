/**
 * For tests that need the databases. They only run when TEST_DATABASE_URL and TEST_CRM_DATABASE_URL
 * name two empty databases, so that they can never touch real data by accident.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { TEST_DATABASE_URL, TEST_CRM_DATABASE_URL } = process.env;
const skip = TEST_DATABASE_URL && TEST_CRM_DATABASE_URL ? false : 'TEST_DATABASE_URL and TEST_CRM_DATABASE_URL are not set';

const ADMINS = { CRM_ADMIN_EMAIL: 'crm@test.local', CRM_ADMIN_PASSWORD: 'crm-pass-123', ECOM_ADMIN_EMAIL: 'shop@test.local', ECOM_ADMIN_PASSWORD: 'shop-pass-123' };

if (!skip) {
  Object.assign(process.env, { DATABASE_URL: TEST_DATABASE_URL, CRM_DATABASE_URL: TEST_CRM_DATABASE_URL, NODE_ENV: 'test' }, ADMINS);
  execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'db', 'migrate.js')], { env: process.env });
}

/** Starts the API and returns { call, tokens, stop }. */
async function startApi() {
  const app = require('../../src/app');
  const { closeDatabases } = require('../../src/database');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  /** Paths start at /api/v1, or anywhere else with "//": "//api/mobile/auth/login". */
  async function call(method, url, { token, body } = {}) {
    const res = await fetch(url.startsWith('//') ? new URL(url.slice(1), base) : base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    }).catch((err) => {
      throw new Error(`${method} ${url} did not answer: ${err.message}`);
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // CSV and PDF answers
    }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  /** Fails with the answer of the API, which says what went wrong. */
  async function must(method, url, options) {
    const res = await call(method, url, options);
    if (res.status >= 400) throw new Error(`${method} ${url} answered ${res.status}: ${res.text.slice(0, 500)}`);
    return res.body;
  }

  const crm = (await must('POST', '/crm/auth/login', { body: { username: ADMINS.CRM_ADMIN_EMAIL, password: ADMINS.CRM_ADMIN_PASSWORD } })).token;
  const admin = (await must('POST', '/auth/admin/login', { body: { email: ADMINS.ECOM_ADMIN_EMAIL, password: ADMINS.ECOM_ADMIN_PASSWORD } })).data.accessToken;

  return {
    port: server.address().port,
    call,
    must,
    tokens: { crm, admin },
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await closeDatabases();
    },
  };
}

const routes = () =>
  fs.readFileSync(path.join(__dirname, 'routes.txt'), 'utf8').split('\n').filter((l) => /^[A-Z]+ \//.test(l)).map((l) => l.split(' '));

module.exports = { skip, startApi, routes, ADMINS };
