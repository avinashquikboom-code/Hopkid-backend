#!/usr/bin/env node
/**
 * Database migration runner.
 *
 * Every backend deploy runs it (deploy/aws/migrate.sh, called by backend.sh) in a
 * one-off container from the new image, before the live container is replaced.
 * If a migration fails, the deploy stops and the running API is left alone.
 *
 *   db/migrations/crm/NNNN_name.sql   -> CRM_DATABASE_URL
 *   db/migrations/main/NNNN_name.sql  -> DATABASE_URL
 *
 * Each file runs once, in name order, inside one transaction, and is recorded in
 * public.schema_migrations of its database. Never edit a file that has shipped:
 * add a new, higher-numbered one. Raw pg_dump output is fine: its psql-only
 * \restrict and \unrestrict lines are dropped before the file is sent.
 *
 * After the CRM migrations, if the CRM has no users at all and CRM_ADMIN_EMAIL
 * and CRM_ADMIN_PASSWORD are set, it creates the first Super Admin. It never
 * changes an existing user, so a password changed in the app stays changed.
 *
 * Usage:  node db/migrate.js            apply pending migrations
 *         node db/migrate.js --status   list applied and pending, change nothing
 * Local:  npm run migrate               (reads .env)
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
// Held for the whole run so two deploys can never migrate the same database at once.
const LOCK_KEY = 7211001;

const TARGETS = [
  { name: 'main', urlVar: 'DATABASE_URL' },
  {
    name: 'crm',
    urlVar: 'CRM_DATABASE_URL',
    // Databases created before this runner existed (developer machines) already have
    // the baseline tables. If this table exists, 0001 is recorded as applied, not run.
    baseline: { version: '0001_crm_baseline', table: 'public."CrmUser"' },
    after: bootstrapCrmAdmin,
  },
];

const log = (msg) => console.log(`[migrate] ${msg}`);

function listMigrations(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f))
    .sort()
    .map((file) => ({ version: file.slice(0, -4), file: path.join(dir, file) }));
}

function stripPsqlMeta(sql) {
  return sql.replace(/^\\(?:restrict|unrestrict)\b.*$/gm, '');
}

async function acquireLock(client, waitMs = 60000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (rows[0].ok) return;
    if (Date.now() > deadline) throw new Error('another migration run holds the lock; try again later');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function appliedVersions(client) {
  const { rows } = await client.query(`SELECT to_regclass('public.schema_migrations') AS t`);
  if (!rows[0].t) return new Set();
  const res = await client.query('SELECT version FROM public.schema_migrations');
  return new Set(res.rows.map((r) => r.version));
}

async function migrateTarget(target, statusOnly) {
  const migrations = listMigrations(path.join(MIGRATIONS_DIR, target.name));
  if (!migrations.length) return;

  const url = process.env[target.urlVar];
  if (!url) throw new Error(`${target.urlVar} is not set`);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (statusOnly) {
      const applied = await appliedVersions(client);
      for (const m of migrations) {
        let state = applied.has(m.version) ? 'applied' : 'PENDING';
        if (state === 'PENDING' && target.baseline && target.baseline.version === m.version) {
          const { rows } = await client.query('SELECT to_regclass($1) AS t', [target.baseline.table]);
          if (rows[0].t) state = 'PENDING (schema present: will be adopted, not run)';
        }
        log(`${target.name}: ${state} ${m.version}`);
      }
      return;
    }

    await acquireLock(client);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now(),
        note text
      )`);
    const applied = await appliedVersions(client);
    let ran = 0;

    for (const m of migrations) {
      if (applied.has(m.version)) continue;

      if (target.baseline && target.baseline.version === m.version) {
        const { rows } = await client.query('SELECT to_regclass($1) AS t', [target.baseline.table]);
        if (rows[0].t) {
          await client.query('INSERT INTO public.schema_migrations (version, note) VALUES ($1, $2)', [
            m.version,
            'adopted: schema already present',
          ]);
          log(`${target.name}: ${m.version} adopted (schema already present, not re-run)`);
          ran += 1;
          continue;
        }
      }

      log(`${target.name}: applying ${m.version}`);
      await client.query('BEGIN');
      try {
        await client.query(stripPsqlMeta(fs.readFileSync(m.file, 'utf8')));
        await client.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [m.version]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`${target.name}/${m.version}: ${err.code || ''} ${err.message}`.replace(/\s+/g, ' '));
      }
      // pg_dump files clear search_path for the session; put it back for what follows.
      await client.query('RESET search_path');
      ran += 1;
    }

    log(`${target.name}: ${ran ? `${ran} migration(s) applied` : 'up to date'}`);
    if (target.after) await target.after(client);
  } finally {
    await client.end(); // ending the session also releases the advisory lock
  }
}

async function bootstrapCrmAdmin(client) {
  const { rows } = await client.query('SELECT count(*)::int AS n FROM public."CrmUser"');
  if (rows[0].n > 0) return;

  const email = String(process.env.CRM_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.CRM_ADMIN_PASSWORD || '');
  if (!email || !password) {
    log('crm: WARNING no CRM users yet; set CRM_ADMIN_EMAIL and CRM_ADMIN_PASSWORD to create the first Super Admin');
    return;
  }
  if (password.length < 8) throw new Error('CRM_ADMIN_PASSWORD must be at least 8 characters');

  const passwordHash = await bcrypt.hash(password, 10);
  await client.query('BEGIN');
  try {
    // "Super Admin" is the role name the CRM checks to bypass per-permission rules.
    await client.query(
      `INSERT INTO public."CrmRole" (name, permissions, "updatedAt") VALUES ('Super Admin', '{}'::jsonb, now())
       ON CONFLICT (name) DO NOTHING`
    );
    const role = await client.query(`SELECT id FROM public."CrmRole" WHERE name = 'Super Admin'`);

    let branch = await client.query(
      `SELECT id FROM public."CrmBranch" WHERE active = 1 ORDER BY is_default DESC, id ASC LIMIT 1`
    );
    if (!branch.rows.length) {
      branch = await client.query(
        `INSERT INTO public."CrmBranch" (code, name, type, is_default, active, "updatedAt")
         VALUES ('HK-MUM-01', 'Hopkid Flagship - Bandra', 'Retail Store', 1, 1, now())
         RETURNING id`
      );
    }

    await client.query(
      `INSERT INTO public."CrmUser" (username, name, email, "passwordHash", "roleId", "branchId", "warehouseAccess", active, "updatedAt")
       VALUES ($1, 'CRM Admin', $1, $2, $3, $4, '[1]'::jsonb, 1, now())`,
      [email, passwordHash, role.rows[0].id, branch.rows[0].id]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`crm admin bootstrap: ${err.code || ''} ${err.message}`.replace(/\s+/g, ' '));
  }
  log(`crm: created the first Super Admin (${email})`);
}

async function main() {
  const statusOnly = process.argv.includes('--status');
  for (const target of TARGETS) await migrateTarget(target, statusOnly);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[migrate] FAILED ${err.message}`);
    process.exit(1);
  });
}

module.exports = { listMigrations, stripPsqlMeta };
