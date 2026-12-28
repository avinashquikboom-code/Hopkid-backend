#!/usr/bin/env node
/**
 * Measures the API on the database that seed.js filled. Starts its own server with the heap of the
 * live container and one request at a time, so that two runs on the same machine can be compared.
 *
 * Usage:  node tests/perf/bench.js before.json            measure and keep the figures and the answers
 *         node tests/perf/bench.js after.json before.json  measure, and compare with an earlier run
 *         ONLY=/crm/pos node tests/perf/bench.js x.json    only the addresses that contain the text
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ quiet: true });
const { crmPool, mainPool, closeDatabases } = require('../../src/database');
const { REPORTS } = require('../../src/modules/crm/reports/reports.service');

const [output, earlier] = process.argv.slice(2);
if (!output) throw new Error('Usage: node tests/perf/bench.js <output.json> [earlier.json]');
const PORT = Number(process.env.PERF_PORT || 5099);
const RUNS = Number(process.env.RUNS || 5);
const BASE = `http://127.0.0.1:${PORT}`;
const API = `${BASE}/api/v1`;

const YEAR = 'fromDate=2026-04-01&toDate=2027-03-31';
const MONTH = 'fromDate=2026-11-01&toDate=2026-11-30';
/** Addresses with the filters that the front ends send, beside the plain ones of routes.txt. */
const EXTRA = [
  '/storefront/products?limit=24', '/storefront/products?search=product 12', '/storefront/products?categoryId=:category', '/storefront/products?sortBy=discount', '/storefront/products?minPrice=500&maxPrice=700&sortBy=price',
  '/admin/products?search=product 12', '/admin/inventory?search=PV12', '/admin/inventory?stockStatus=LOW_STOCK', '/admin/customers?search=customer 99', '/admin/ecommerce/orders?search=P12',
  '/crm/inventory/products?limit=50&page=1', '/crm/inventory/products?search=product 12', '/crm/inventory/variants?search=PV12', '/crm/inventory/variants/search?q=product 12', '/crm/inventory/lookup?barcode=:barcode',
  '/crm/contacts/customers?page=1&limit=50', '/crm/contacts/customers?search=customer 99', '/crm/pos/customers/search?q=9000', '/crm/pos/customers/search?q=Customer 123',
  `/crm/dashboard/overview?${MONTH}`, '/crm/dashboard/overview?branchId=:branch', `/crm/dashboard/analytics?${MONTH}`, '/crm/dashboard/recent-invoices?page=1&limit=20', '/crm/dashboard/recent-invoices?search=INV-P00012',
  '/crm/dashboard/customer-insight', '/crm/pos/orders?page=1&limit=20', '/crm/pos/orders?page=1&limit=20&branchId=:branch', '/crm/pos/orders?search=INV-P00012', '/crm/pos/invoices?page=1&limit=50', '/crm/pos/invoices?search=INV-P00012',
  '/crm/pos/exchanges/eligible-bills', '/crm/pos/exchanges/eligible-bills?q=INV-P00799', '/crm/pos/exchanges/eligible-bills?customer_id=:customer', '/crm/pos/exchanges/lookup', '/crm/pos/exchanges/invoices/:invoice', '/crm/pos/returns', '/crm/pos/returns/lookup', '/crm/pos/returns/lookup?q=INV-P0079',
  '/crm/pos/registers/:register/summary', '/crm/pos/registers/consolidated-summary', '/crm/pos/banks',
  `/crm/reports/sales/item-register?${YEAR}`, `/crm/reports/sales/item-register/summary?${YEAR}`, `/crm/reports/sales/item-register/export?${MONTH}`, `/crm/reports/sales/item-register/export?${YEAR}`, `/crm/reports/sales/return-item-register?${YEAR}`, `/crm/reports/sales/return-item-register/export?${YEAR}`,
  `/crm/reports/sales/brand-wise-summary?${YEAR}`, `/crm/reports/export?report=stock-report`,
  ...Object.keys(REPORTS).map((report) => `/crm/reports/run?report=${report}&${YEAR}`),
  `/crm/hr/dashboard`, '/crm/hr/attendance/register?month=11&year=2026', '/crm/hr/payroll?month=11&year=2026', `/crm/hr/commission?month=11&year=2026`,
  '/reports/sales/overview?range=LAST_90_DAYS', '/reports/customer-insights/segments/VIP/customers',
];
/** Answers that contain the present moment, or something that every request adds to. */
const CHANGES = /^\/(health|crm\/health|pos\/health|crm\/activity-logs|crm\/auth\/me|logs)/;

const one = async (pool, sql) => Object.values((await pool.query(sql)).rows[0] || { x: 1 })[0];
async function readIds() {
  const latest = (table) => one(crmPool, `SELECT id FROM "${table}" ORDER BY id DESC OFFSET 100 LIMIT 1`);
  const master = (collection) => one(crmPool, `SELECT id FROM "CrmMasterRecord" WHERE collection = '${collection}' ORDER BY id LIMIT 1`);
  const [product, variant, customer, invoice, order, register, purchase, supplier, branch, employee] = await Promise.all([
    latest('CrmProduct'), latest('CrmVariant'), one(crmPool, `SELECT customer_id FROM "CrmInvoice" WHERE customer_id IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 1`), one(crmPool, `SELECT id FROM "CrmInvoice" WHERE status = 'COMPLETED' ORDER BY id DESC OFFSET 100 LIMIT 1`), latest('OnlineOrder'),
    one(crmPool, `SELECT id FROM "CrmPosRegister" WHERE status = 'OPEN' ORDER BY id LIMIT 1`), latest('CrmPurchase'), latest('CrmSupplier'), one(crmPool, `SELECT id FROM "CrmBranch" WHERE code = 'PF-1'`), one(crmPool, `SELECT id FROM "CrmEmployee" ORDER BY id LIMIT 1`),
  ]);
  const barcode = await one(crmPool, `SELECT barcode FROM "CrmVariant" WHERE id = ${variant}`);
  const mobile = await one(crmPool, `SELECT mobile FROM "CrmCustomer" WHERE id = ${customer}`);
  return { product, variant, customer, invoice, order, register, purchase, supplier, branch, employee, barcode, mobile, category: await master('categories'), hold: await one(crmPool, `SELECT id FROM "CrmInvoice" WHERE status = 'HOLD' LIMIT 1`), audit: await latest('CrmAuditLog'), adminAudit: await one(mainPool, 'SELECT id FROM "EcomAuditLog" LIMIT 1'), history: 1 };
}
const ID_OF = [
  [/by-mobile\/:id/, 'mobile'], [/:barcode|variants\/barcode\/:id/, 'barcode'], [/online-orders\/:id|^\/orders\/:id|ecommerce\/orders\/:id/, 'order'], [/holds\/:id/, 'hold'], [/invoices\/:id|bills\//, 'invoice'], [/customers\/:id/, 'customer'], [/products\/:id/, 'product'], [/suppliers\/:id/, 'supplier'],
  [/purchases\/:id/, 'purchase'], [/branches\/:id/, 'branch'], [/employees\/:id|locations\/:id/, 'employee'], [/crm\/activity-logs\/:id/, 'audit'], [/admin\/audit-logs\/:id/, 'adminAudit'],
];
function fill(url, ids) {
  if (url.includes('?') || /:(invoice|register|customer|branch|category)\b/.test(url)) return url.replace(/:(\w+)/g, (all, name) => ids[name] ?? all);
  const kind = ID_OF.find(([pattern]) => pattern.test(url))?.[1];
  return url.replace(/:\w+/g, kind ? ids[kind] : 1);
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const headers = (token) => (token ? { Authorization: `Bearer ${token}` } : {});
async function send(method, url, token, body) {
  const start = process.hrtime.bigint();
  const res = await fetch(API + url, { method, headers: { ...headers(token), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  return { ms: Number(process.hrtime.bigint() - start) / 1e6, status: res.status, queries: Number(res.headers.get('x-queries')), text };
}

async function startServer() {
  const server = spawn(process.execPath, ['--max-old-space-size=192', '--expose-gc', '-r', path.join(__dirname, 'count.js'), 'src/server.js'], {
    cwd: path.join(__dirname, '..', '..'), stdio: ['ignore', 'ignore', fs.openSync(`${output}.log`, 'a')],
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', JWT_SECRET: 'perf', CRM_JWT_SECRET: 'perf-crm', LOG_LEVEL: 'error' },
  });
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${API}/health`).then((r) => r.ok, () => false)) return server;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The server did not start.');
}

/** A bill and an online order with several lines. They change the data, so they run last and are taken out of nothing. */
async function measureWrites(tokens, ids) {
  const { rows: [staff] } = await crmPool.query(`SELECT id, "branchId" AS branch FROM "CrmEmployee" WHERE "branchId" IS NOT NULL ORDER BY id LIMIT 1`);
  const { rows: variants } = await crmPool.query(
    `SELECT v.id, v.selling_price, v.mrp FROM "CrmVariant" v JOIN "CrmInventoryLevel" l ON l.variant_id = v.id AND l.branch_id = $1 WHERE l.on_hand - l.reserved > $2 ORDER BY v.id LIMIT 5`, [staff.branch, RUNS + 1]);
  const writes = {
    'POST /crm/pos/checkout (5 lines)': () => ['/crm/pos/checkout', tokens.crm, { branch_id: staff.branch, salesman_id: staff.id, customer_id: ids.customer, payment_mode: 'CASH', idempotency_key: crypto.randomUUID(), items: variants.map((v) => ({ variant_id: v.id, qty: 1, unit_cost: v.selling_price, mrp: v.mrp, tax_rate: 5 })) }],
    'POST /ecommerce/orders (3 lines)': () => ['/ecommerce/orders', tokens.crm, { customer_name: 'Perf', customer_mobile: '9999999999', idempotency_key: crypto.randomUUID(), delivery_address: { city: 'Pune' }, items: variants.slice(0, 3).map((v) => ({ variant_id: v.id, qty: 1 })) }],
  };
  const results = {};
  for (const [name, make] of Object.entries(writes)) {
    const answers = [];
    for (let i = 0; i < RUNS + 1; i += 1) answers.push(await send('POST', ...make()));
    const bad = answers.find((a) => a.status >= 300);
    results[name] = { ms: median(answers.slice(1).map((a) => a.ms)), queries: answers.at(-1).queries, bytes: answers.at(-1).text.length, status: bad?.status || 201, ...(bad ? { error: bad.text.slice(0, 200) } : {}) };
  }
  return results;
}

const DATES = /"(timestamp|generatedAt|requestId|lastActivityAt|serverTime|now)":"[^"]*"/g;

async function main() {
  const ids = await readIds();
  const routes = fs.readFileSync(path.join(__dirname, '..', 'support', 'routes.txt'), 'utf8').split('\n').filter((l) => l.startsWith('GET ')).map((l) => l.slice(4).trim());
  const urls = [...new Set([...routes.filter((r) => r !== '/crm/reports/run'), ...EXTRA])].filter((u) => !process.env.ONLY || u.includes(process.env.ONLY));
  let server = await startServer();
  const results = {};
  try {
    const crm = JSON.parse((await send('POST', '/crm/auth/login', null, { username: process.env.CRM_ADMIN_EMAIL, password: process.env.CRM_ADMIN_PASSWORD })).text).token;
    const admin = JSON.parse((await send('POST', '/auth/admin/login', null, { email: process.env.ECOM_ADMIN_EMAIL, password: process.env.ECOM_ADMIN_PASSWORD })).text).data.accessToken;
    const customer = JSON.parse((await send('POST', '/auth/register', null, { fullName: 'Perf', email: `perf-${Date.now()}@test.local`, password: 'secret-123' })).text).data.accessToken;
    const tokenOf = (url) => (/^\/(crm|pos|delivery-agent)/.test(url) ? crm : /^\/(admin|ecommerce|reports)/.test(url) ? admin : /^\/(storefront|marketing|brands|health)/.test(url) ? null : customer);
    for (const url of urls) {
      if (url.startsWith('/crm/hr/me')) continue;
      if (process.env.VERBOSE) console.error(url);
      const answers = [];
      // Slow addresses get fewer runs: their differences are far larger than the noise.
      try {
        for (let i = 0; i < RUNS + 1 && (i < 2 || answers[1].ms * i < 2000); i += 1) answers.push(await send('GET', fill(url, ids), tokenOf(url)));
      } catch (err) {
        // Out of memory, or no answer within 20 seconds.
        results[url] = { ms: Infinity, queries: 0, bytes: 0, status: err.name === 'TimeoutError' ? 'NO ANSWER IN 20 S' : 'SERVER CRASHED' };
        console.error(results[url].status, url);
        server.kill('SIGKILL');
        server = await startServer();
        continue;
      }
      const last = answers.at(-1);
      results[url] = { ms: median(answers.slice(1).map((a) => a.ms)), queries: last.queries, bytes: last.text.length, status: last.status, hash: CHANGES.test(url) ? null : crypto.createHash('sha1').update(last.text.replace(DATES, '')).digest('hex') };
      if (process.env.KEEP) fs.mkdirSync(process.env.KEEP, { recursive: true }), fs.writeFileSync(path.join(process.env.KEEP, `${url.replace(/\W+/g, '_')}.json`), last.text);
    }
    const memory = await (await fetch(`${BASE}/__memory`)).json();
    if (process.env.WRITES || (!process.env.ONLY && !process.env.READ_ONLY)) Object.assign(results, await measureWrites({ crm }, ids));
    fs.writeFileSync(output, JSON.stringify({ at: new Date().toISOString(), node: process.version, memory, results }, null, 1));
    print(results, memory);
  } finally {
    server.kill();
  }
}

function print(results, memory) {
  const old = earlier ? JSON.parse(fs.readFileSync(earlier, 'utf8')) : null;
  const rows = Object.entries(results).sort(([, a], [, b]) => (b.ms ?? Infinity) - (a.ms ?? Infinity));
  for (const [url, r] of rows) {
    const was = old?.results[url];
    const figures = (x) => `${(x.ms ?? Infinity).toFixed(1).padStart(8)} ms ${String(x.queries).padStart(4)} q ${(x.bytes / 1024).toFixed(0).padStart(6)} KB`;
    if (was) console.log(`${figures(was)}  ->${figures(r)}  ${r.status}${was.hash && was.hash !== r.hash ? ' ANSWER CHANGED' : ''} ${url}`);
    else console.log(`${figures(r)}  ${r.status} ${url}`);
  }
  console.log('Memory', memory, old ? `was ${JSON.stringify(old.memory)}` : '');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDatabases);
