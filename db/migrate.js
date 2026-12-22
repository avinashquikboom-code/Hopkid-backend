#!/usr/bin/env node
/**
 * Database migration runner for deploys.
 *
 * Every backend deploy runs it (deploy/aws/migrate.sh, called by backend.sh) in a
 * one-off container from the new image, before the live container is replaced.
 * If a migration fails, the deploy stops and the running API is left alone.
 *
 *   prisma/crm/migrations/NNNN_name/migration.sql   -> CRM_DATABASE_URL
 *   prisma/main/migrations/NNNN_name/migration.sql  -> DATABASE_URL
 *
 * These are ordinary Prisma Migrate folders and they are recorded in Prisma's own
 * _prisma_migrations table, so `npm run db:status` and `prisma migrate dev` agree
 * with this script. It exists because it needs only `pg`: the Prisma CLI is a dev
 * dependency that is not in the production image, and `pg` honours the RDS
 * certificate checks (sslmode=verify-full with NODE_EXTRA_CA_CERTS).
 *
 * Each migration runs once, in name order, inside one transaction. Never edit a
 * file that has shipped: add a new, higher-numbered one.
 *
 * Afterwards db/bootstrap.js creates the first Super Admin of the CRM and of the
 * ecommerce admin, only while there are no users at all.
 *
 * Usage:  node db/migrate.js            apply pending migrations
 *         node db/migrate.js --status   list applied and pending, change nothing
 * Local:  npm run migrate               (reads .env)
 */
require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { bootstrapCrmAdmin, bootstrapEcommerceAdmin } = require('./bootstrap');

const PRISMA_DIR = path.join(__dirname, '..', 'prisma');
// Held for the whole run so two deploys can never migrate the same database at once.
const LOCK_KEY = 7211001;

const TARGETS = [
  { name: 'main', urlVar: 'DATABASE_URL', after: bootstrapEcommerceAdmin },
  {
    name: 'crm',
    urlVar: 'CRM_DATABASE_URL',
    // Databases created before migrations existed (developer machines) already have
    // the baseline tables. If this table exists, 0001 is recorded as applied, not run.
    baseline: { version: '0001_crm_baseline', table: 'public."CrmUser"' },
    after: bootstrapCrmAdmin,
  },
];

const log = (msg) => console.log(`[migrate] ${msg}`);

function listMigrations(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}_[A-Za-z0-9_-]+$/.test(e.name))
    .map((e) => ({ version: e.name, file: path.join(dir, e.name, 'migration.sql') }))
    .filter((m) => fs.existsSync(m.file))
    .sort((a, b) => a.version.localeCompare(b.version));
}

const checksumOf = (content) => crypto.createHash('sha256').update(content).digest('hex');

async function acquireLock(client, waitMs = 60000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (rows[0].ok) return;
    if (Date.now() > deadline) throw new Error('another migration run holds the lock; try again later');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function tableExists(client, name) {
  const { rows } = await client.query('SELECT to_regclass($1) AS t', [name]);
  return Boolean(rows[0].t);
}

/** Applied versions, including those recorded by the runner that predates Prisma. */
async function readApplied(client) {
  const recorded = new Set();
  const legacy = new Set();
  if (await tableExists(client, 'public._prisma_migrations')) {
    const { rows } = await client.query(
      'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL'
    );
    rows.forEach((r) => recorded.add(r.migration_name));
  }
  if (await tableExists(client, 'public.schema_migrations')) {
    const { rows } = await client.query('SELECT version FROM public.schema_migrations');
    rows.forEach((r) => legacy.add(r.version));
  }
  return { recorded, legacy };
}

async function record(client, migration, content, note = null) {
  await client.query(
    `INSERT INTO public._prisma_migrations (id, checksum, migration_name, logs, started_at, finished_at, applied_steps_count)
     VALUES ($1, $2, $3, $4, now(), now(), 1)`,
    [crypto.randomUUID(), checksumOf(content), migration.version, note]
  );
}

async function migrateTarget(target, statusOnly) {
  const migrations = listMigrations(path.join(PRISMA_DIR, target.name, 'migrations'));
  if (!migrations.length) throw new Error(`no migrations found for ${target.name}`);

  const url = process.env[target.urlVar];
  if (!url) throw new Error(`${target.urlVar} is not set`);
  const client = new Client({ connectionString: url, options: '-c timezone=UTC' });
  await client.connect();
  try {
    const isAdoptable = async (m) =>
      target.baseline?.version === m.version && (await tableExists(client, target.baseline.table));

    if (statusOnly) {
      const { recorded, legacy } = await readApplied(client);
      for (const m of migrations) {
        let state = recorded.has(m.version) || legacy.has(m.version) ? 'applied' : 'PENDING';
        if (state === 'PENDING' && (await isAdoptable(m))) state = 'PENDING (schema present: will be adopted, not run)';
        log(`${target.name}: ${state} ${m.version}`);
      }
      return;
    }

    await acquireLock(client);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public._prisma_migrations (
        id                  varchar(36) PRIMARY KEY NOT NULL,
        checksum            varchar(64) NOT NULL,
        finished_at         timestamptz,
        migration_name      varchar(255) NOT NULL,
        logs                text,
        rolled_back_at      timestamptz,
        started_at          timestamptz NOT NULL DEFAULT now(),
        applied_steps_count integer NOT NULL DEFAULT 0
      )`);
    const { recorded, legacy } = await readApplied(client);
    let ran = 0;

    for (const m of migrations) {
      if (recorded.has(m.version)) continue;
      const content = fs.readFileSync(m.file);

      if (legacy.has(m.version) || (await isAdoptable(m))) {
        await record(client, m, content, 'adopted: schema already present');
        log(`${target.name}: ${m.version} adopted (schema already present, not re-run)`);
        ran += 1;
        continue;
      }

      log(`${target.name}: applying ${m.version}`);
      await client.query('BEGIN');
      try {
        await client.query(content.toString('utf8'));
        await record(client, m, content);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`${target.name}/${m.version}: ${err.code || ''} ${err.message}`.replace(/\s+/g, ' '));
      }
      ran += 1;
    }

    log(`${target.name}: ${ran ? `${ran} migration(s) applied` : 'up to date'}`);
    if (target.after) await target.after(client, log);
  } finally {
    await client.end(); // ending the session also releases the advisory lock
  }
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

module.exports = { listMigrations, checksumOf, PRISMA_DIR };
