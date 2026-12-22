const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listMigrations, PRISMA_DIR } = require('../db/migrate');
const { bootstrapEcommerceAdmin } = require('../db/bootstrap');

test('listMigrations returns numbered folders in order and ignores the rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-migrations-'));
  for (const name of ['0002_b', '0001_a', '10_bad', 'notes']) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'migration.sql'), '');
  }
  fs.mkdirSync(path.join(dir, '0003_empty'));
  assert.deepEqual(listMigrations(dir).map((m) => m.version), ['0001_a', '0002_b']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listMigrations returns nothing for a missing folder', () => {
  assert.deepEqual(listMigrations(path.join(os.tmpdir(), 'hk-no-such-dir')), []);
});

test('the shipped CRM baseline is migration 0001', () => {
  const crm = listMigrations(path.join(PRISMA_DIR, 'crm', 'migrations'));
  assert.equal(crm[0].version, '0001_crm_baseline');
});

test('a first admin password that is too short warns, creates nothing and does not stop the deploy', async (t) => {
  const saved = { ...process.env };
  t.after(() => Object.assign(process.env, { ECOM_ADMIN_EMAIL: saved.ECOM_ADMIN_EMAIL ?? '', ECOM_ADMIN_PASSWORD: saved.ECOM_ADMIN_PASSWORD ?? '' }));
  Object.assign(process.env, { ECOM_ADMIN_EMAIL: 'a@b.test', ECOM_ADMIN_PASSWORD: 'short' });
  const queries = [];
  const messages = [];
  const client = { query: async (sql) => (queries.push(sql), { rows: [{ n: 0 }] }) };
  await bootstrapEcommerceAdmin(client, (m) => messages.push(m));
  assert.equal(queries.length, 1);
  assert.match(messages[0], /WARNING.*at least 8 characters/);
  assert.equal(messages[0].includes('short'), false);
});
