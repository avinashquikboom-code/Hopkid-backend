const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listMigrations, stripPsqlMeta } = require('../db/migrate');

test('stripPsqlMeta drops only the pg_dump \\restrict and \\unrestrict lines', () => {
  const sql = '\\restrict abc123\nSET x = 1;\nSELECT \'\\restrict\';\n\\unrestrict abc123\n';
  assert.equal(stripPsqlMeta(sql), "\nSET x = 1;\nSELECT '\\restrict';\n\n");
});

test('listMigrations returns numbered .sql files in order and ignores the rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-migrations-'));
  for (const f of ['0002_b.sql', '0001_a.sql', 'notes.md', '10_bad.sql', '0003_c.sql.bak']) {
    fs.writeFileSync(path.join(dir, f), '');
  }
  assert.deepEqual(
    listMigrations(dir).map((m) => m.version),
    ['0001_a', '0002_b']
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listMigrations returns nothing for a missing folder', () => {
  assert.deepEqual(listMigrations(path.join(os.tmpdir(), 'hk-no-such-dir')), []);
});

test('the shipped CRM baseline is migration 0001', () => {
  const crm = listMigrations(path.join(__dirname, '..', 'db', 'migrations', 'crm'));
  assert.equal(crm[0].version, '0001_crm_baseline');
});
