const { crmPool } = require('../../../database');
const { BRANCH_CODE_PREFIX, BRANCH_CODE_PAD } = require('./branch.constants');

const formatBranchCode = (num) => `${BRANCH_CODE_PREFIX}${String(num).padStart(BRANCH_CODE_PAD, '0')}`;

let schemaPromise = null;

/** Idempotently adds new Branch Master columns, CrmCompany table, and atomic branch code sequence. */
const ensureBranchMasterSchema = () => {
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    await crmPool.query(`
      ALTER TABLE "CrmBranch"
        ADD COLUMN IF NOT EXISTS company_name text,
        ADD COLUMN IF NOT EXISTS pan_number text,
        ADD COLUMN IF NOT EXISTS contact_person_name text,
        ADD COLUMN IF NOT EXISTS contact_person_mobile text,
        ADD COLUMN IF NOT EXISTS contact_person_email text,
        ADD COLUMN IF NOT EXISTS country text DEFAULT 'India',
        ADD COLUMN IF NOT EXISTS state_code text,
        ADD COLUMN IF NOT EXISTS pincode text,
        ADD COLUMN IF NOT EXISTS logo_url text,
        ADD COLUMN IF NOT EXISTS latitude text,
        ADD COLUMN IF NOT EXISTS longitude text,
        ADD COLUMN IF NOT EXISTS bill_prefix text,
        ADD COLUMN IF NOT EXISTS credit_note_prefix text,
        ADD COLUMN IF NOT EXISTS exchange_prefix text,
        ADD COLUMN IF NOT EXISTS google_review_link text,
        ADD COLUMN IF NOT EXISTS stock_tally_barcode boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS scan_barcode boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS pos_login_enabled boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS pos_password_hash text,
        ADD COLUMN IF NOT EXISTS pos_last_login_at timestamp(3) without time zone,
        ADD COLUMN IF NOT EXISTS pos_failed_attempts integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS pos_locked_until timestamp(3) without time zone;
    `);

    await crmPool.query(`
      CREATE TABLE IF NOT EXISTS "CrmCompany" (
        id serial PRIMARY KEY,
        name text NOT NULL UNIQUE,
        code text UNIQUE,
        active boolean NOT NULL DEFAULT true,
        "createdAt" timestamp(3) without time zone NOT NULL DEFAULT NOW()
      );
    `);

    await crmPool.query(`
      INSERT INTO "CrmCompany" (name, code)
      VALUES ('Hopkid by Little Laugh', 'HOPKID'),
             ('Little Laugh Retail Pvt Ltd', 'LLR')
      ON CONFLICT (name) DO NOTHING;
    `);

    await crmPool.query(`CREATE SEQUENCE IF NOT EXISTS crm_branch_code_seq START 1 MINVALUE 1 INCREMENT 1;`);

    // Sync sequence safely past any existing BR-XXXX code in CrmBranch
    const maxRes = await crmPool.query(`
      SELECT COALESCE(
        MAX(CAST(SUBSTRING(UPPER(code) FROM '^BR-([0-9]+)$') AS INTEGER)),
        0
      ) AS max_num
      FROM "CrmBranch"
      WHERE UPPER(code) ~ '^BR-[0-9]+$';
    `);
    const maxNum = Number(maxRes.rows[0]?.max_num || 0);
    if (maxNum > 0) {
      await crmPool.query(
        `SELECT setval('crm_branch_code_seq', GREATEST($1, (SELECT last_value FROM crm_branch_code_seq)), true);`,
        [maxNum]
      );
    }
  })().catch((err) => {
    schemaPromise = null;
    throw err;
  });
  return schemaPromise;
};

/** Non-mutating preview of the next sequential branch code (e.g. BR-0001). */
const previewNextBranchCode = async () => {
  await ensureBranchMasterSchema();
  const { rows } = await crmPool.query(`SELECT last_value::int AS last_val, is_called FROM crm_branch_code_seq`);
  let nextNum = rows[0]?.is_called ? Number(rows[0].last_val) + 1 : Number(rows[0]?.last_val || 1);
  // Skip any existing manually inserted BR-XXXX code
  for (let i = 0; i < 100; i += 1) {
    const candidate = formatBranchCode(nextNum);
    const exists = await crmPool.query(`SELECT 1 FROM "CrmBranch" WHERE UPPER(code) = UPPER($1) LIMIT 1`, [candidate]);
    if (exists.rowCount === 0) return candidate;
    nextNum += 1;
  }
  return formatBranchCode(nextNum);
};

/** Concurrency-safe next branch code inside a DB transaction. */
const allocateNextBranchCode = async (client) => {
  for (;;) {
    const { rows } = await client.query(`SELECT nextval('crm_branch_code_seq')::int AS num`);
    const candidate = formatBranchCode(rows[0].num);
    const exists = await client.query(`SELECT 1 FROM "CrmBranch" WHERE UPPER(code) = UPPER($1) LIMIT 1`, [candidate]);
    if (exists.rowCount === 0) return candidate;
  }
};

const listCompanies = async () => {
  await ensureBranchMasterSchema();
  const { rows } = await crmPool.query(`
    SELECT name, code FROM "CrmCompany" WHERE active = true
    UNION
    SELECT DISTINCT company_name AS name, NULL::text AS code
    FROM "CrmBranch"
    WHERE company_name IS NOT NULL AND TRIM(company_name) <> ''
    ORDER BY name ASC;
  `);
  return rows;
};

const listBranches = async ({ search, type, company, city, state, active, sortBy, sortOrder, limit, offset }) => {
  await ensureBranchMasterSchema();
  const params = [];
  const clauses = ['1=1'];
  if (active === 0 || active === 1) {
    params.push(active);
    clauses.push(`active = $${params.length}`);
  }
  if (type) {
    params.push(type);
    clauses.push(`LOWER(type) = LOWER($${params.length})`);
  }
  if (company) {
    params.push(company);
    clauses.push(`LOWER(COALESCE(company_name, '')) = LOWER($${params.length})`);
  }
  if (city) {
    params.push(city);
    clauses.push(`LOWER(COALESCE(city, '')) = LOWER($${params.length})`);
  }
  if (state) {
    params.push(state);
    clauses.push(`LOWER(COALESCE(state, '')) = LOWER($${params.length})`);
  }
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(`(
      name ILIKE ${p}
      OR code ILIKE ${p}
      OR COALESCE(company_name, '') ILIKE ${p}
      OR COALESCE(city, '') ILIKE ${p}
      OR COALESCE(state, '') ILIKE ${p}
      OR COALESCE(phone, '') ILIKE ${p}
      OR COALESCE(gstin, '') ILIKE ${p}
      OR COALESCE(pan_number, '') ILIKE ${p}
    )`);
  }
  const whereSql = clauses.join(' AND ');
  const allowedSort = new Set(['name', 'code', 'company_name', 'type', 'phone', 'city', 'state', 'active', 'createdAt', 'updatedAt']);
  const safeSortCol = allowedSort.has(sortBy) ? `"${sortBy}"` : '"createdAt"';
  const safeSortDir = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const [rowsRes, countRes, citiesRes, statesRes] = await Promise.all([
    crmPool.query(
      `SELECT * FROM "CrmBranch" WHERE ${whereSql} ORDER BY ${safeSortCol} ${safeSortDir}, id ASC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
      params
    ),
    crmPool.query(`SELECT COUNT(*)::int AS total FROM "CrmBranch" WHERE ${whereSql}`, params),
    crmPool.query(`SELECT DISTINCT city FROM "CrmBranch" WHERE city IS NOT NULL AND TRIM(city) <> '' ORDER BY city ASC`),
    crmPool.query(`SELECT DISTINCT state FROM "CrmBranch" WHERE state IS NOT NULL AND TRIM(state) <> '' ORDER BY state ASC`),
  ]);

  return {
    items: rowsRes.rows,
    total: Number(countRes.rows[0]?.total || 0),
    cities: citiesRes.rows.map((c) => c.city),
    states: statesRes.rows.map((s) => s.state),
  };
};

const getStats = async () => {
  await ensureBranchMasterSchema();
  const { rows } = await crmPool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE active = 1)::int AS active,
           COUNT(*) FILTER (WHERE active = 0)::int AS inactive,
           COUNT(*) FILTER (WHERE LOWER(type) IN ('head office', 'regional office'))::int AS offices,
           COUNT(*) FILTER (WHERE LOWER(type) IN ('local branch', 'retail store'))::int AS "retailStores",
           COUNT(*) FILTER (WHERE LOWER(type) = 'warehouse')::int AS warehouses
    FROM "CrmBranch"`);
  return rows[0];
};

const findById = async (id) => {
  await ensureBranchMasterSchema();
  const res = await crmPool.query(`SELECT * FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [Number(id)]);
  return res.rows[0] || null;
};

const INSERT_COLUMNS = [
  'code',
  'name',
  'type',
  'company_name',
  'phone',
  'email',
  'contact_person_name',
  'contact_person_mobile',
  'contact_person_email',
  'address',
  'country',
  'state',
  'city',
  'state_code',
  'pincode',
  'gstin',
  'pan_number',
  'logo_url',
  'latitude',
  'longitude',
  'bill_prefix',
  'credit_note_prefix',
  'exchange_prefix',
  'google_review_link',
  'stock_tally_barcode',
  'scan_barcode',
  'manager_name',
  'is_default',
  'active',
  'pos_login_enabled',
  'pos_password_hash',
];

/** Inserts a new branch with an atomically generated unique branchCode inside a transaction. */
const createBranch = async (data) => {
  await ensureBranchMasterSchema();
  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');
    const code = await allocateNextBranchCode(client);
    const values = INSERT_COLUMNS.map((col) => {
      if (col === 'code') return code;
      if (col === 'type') return data.type || 'Local Branch';
      if (col === 'country') return data.country || 'India';
      if (col === 'is_default') return data.is_default ?? 0;
      if (col === 'active') return data.active ?? 1;
      if (col === 'stock_tally_barcode' || col === 'scan_barcode' || col === 'pos_login_enabled') {
        return Boolean(data[col]);
      }
      return data[col] ?? null;
    });
    const placeholders = INSERT_COLUMNS.map((_, idx) => `$${idx + 1}`).join(', ');
    const res = await client.query(
      `INSERT INTO "CrmBranch" (${INSERT_COLUMNS.join(', ')}, "createdAt", "updatedAt")
       VALUES (${placeholders}, NOW(), NOW())
       RETURNING *`,
      values
    );
    await client.query('COMMIT');
    return res.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const UPDATE_ALLOWED = [
  'name',
  'type',
  'company_name',
  'phone',
  'email',
  'contact_person_name',
  'contact_person_mobile',
  'contact_person_email',
  'address',
  'country',
  'state',
  'city',
  'state_code',
  'pincode',
  'gstin',
  'pan_number',
  'logo_url',
  'latitude',
  'longitude',
  'bill_prefix',
  'credit_note_prefix',
  'exchange_prefix',
  'google_review_link',
  'stock_tally_barcode',
  'scan_barcode',
  'manager_name',
  'is_default',
  'active',
  'pos_login_enabled',
  'pos_password_hash',
  'pos_failed_attempts',
  'pos_locked_until',
];

const updateBranch = async (id, data) => {
  await ensureBranchMasterSchema();
  const fields = [];
  const params = [];
  for (const key of UPDATE_ALLOWED) {
    if (data[key] !== undefined) {
      params.push(data[key]);
      fields.push(`${key} = $${params.length}`);
    }
  }
  if (fields.length === 0) return findById(id);

  params.push(Number(id));
  const res = await crmPool.query(
    `UPDATE "CrmBranch" SET ${fields.join(', ')}, "updatedAt" = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  return res.rows[0] || null;
};

const getBranchDependencies = async (branch) => {
  const [usersRes, invRes, varRes, regRes] = await Promise.all([
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmUser" WHERE "branchId" = $1`, [branch.id]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmInvoice" WHERE branch_name = $1`, [branch.name]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmVariant" WHERE branch_name = $1`, [branch.name]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmPosRegister" WHERE branch_name = $1`, [branch.name]),
  ]);
  return {
    users: usersRes.rows[0]?.c || 0,
    invoices: invRes.rows[0]?.c || 0,
    variants: varRes.rows[0]?.c || 0,
    registers: regRes.rows[0]?.c || 0,
  };
};

module.exports = {
  ensureBranchMasterSchema,
  previewNextBranchCode,
  listCompanies,
  listBranches,
  getStats,
  findById,
  createBranch,
  updateBranch,
  getBranchDependencies,
};
