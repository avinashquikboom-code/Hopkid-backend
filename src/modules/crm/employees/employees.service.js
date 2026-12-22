const { crmPool } = require('../config/crmDatabase');

const CRM_OWNED_SQL = `e.source = 'HOPKID_CRM' AND e."employeeCode" NOT ILIKE 'SUPERADMIN%'`;

const ELIGIBLE_SALES_SQL = `
  LOWER(COALESCE(e.status, '')) = 'active'
  AND e.source = 'HOPKID_CRM'
  AND e."employeeCode" NOT ILIKE 'SUPERADMIN%'
`;

const SORT_COLUMNS = {
  createdAt: 'e."createdAt"',
  name: 'e."firstName"',
  employeeCode: 'e."employeeCode"',
  designation: 'e.designation',
  status: 'e.status',
};

const formatEmployeeCode = (num) => String(num).padStart(3, '0');

let tableAndSeqReady = false;
async function ensureCrmEmployeeSchema(client = crmPool) {
  if (tableAndSeqReady) return;
  await client.query(`
    CREATE TABLE IF NOT EXISTS "CrmEmployee" (
      id SERIAL PRIMARY KEY,
      "employeeCode" text UNIQUE NOT NULL,
      "firstName" text NOT NULL,
      "lastName" text NOT NULL DEFAULT '',
      designation text NOT NULL DEFAULT 'Sales Executive',
      "mobileNumber" text,
      email text,
      department text,
      "branchId" integer REFERENCES "CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL,
      "joiningDate" date,
      "commissionPercentage" double precision NOT NULL DEFAULT 0,
      salary double precision NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'active',
      source text NOT NULL DEFAULT 'HOPKID_CRM',
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE SEQUENCE IF NOT EXISTS crm_numeric_employee_code_seq START WITH 1 INCREMENT BY 1`);
  const maxRes = await client.query(`
    SELECT COALESCE(MAX(CAST("employeeCode" AS INTEGER)), 0) AS max_num
    FROM "CrmEmployee"
    WHERE "employeeCode" ~ '^[0-9]+$'
  `);
  const seqRes = await client.query(`SELECT last_value, is_called FROM crm_numeric_employee_code_seq`);
  const currentMax = Number(maxRes.rows[0]?.max_num || 0);
  const seqVal = Number(seqRes.rows[0]?.last_value || 1);
  const isCalled = Boolean(seqRes.rows[0]?.is_called);
  // With no numeric codes yet (currentMax 0) there is nothing to sync, and setval(seq, 0) is an
  // error because a sequence starts at 1. That made every employees request fail on a new database.
  if (currentMax > 0 && currentMax >= (isCalled ? seqVal : seqVal - 1)) {
    await client.query(`SELECT setval('crm_numeric_employee_code_seq', $1, true)`, [currentMax]);
  }
  tableAndSeqReady = true;
}

const mapEmployeeRow = (r) => ({
  id: r.id,
  employeeCode: r.employeeCode,
  name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
  designation: r.designation || 'Sales Associate',
  branchId: r.branchId ?? null,
  isActive: String(r.status || '').toLowerCase() === 'active',
});

const mapFullEmployeeRow = (r, includeSalary = false) => ({
  id: r.id,
  employeeCode: r.employeeCode,
  firstName: r.firstName || '',
  lastName: r.lastName || '',
  name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
  designation: r.designation || '—',
  phone: r.mobileNumber || '',
  email: r.email || '',
  department: r.department || '',
  branchId: r.branchId ?? null,
  branchName: r.branchName || '',
  commissionPercentage: Number(r.commissionPercentage || 0),
  salary: includeSalary ? Number(r.salary || 0) : null,
  salaryRestricted: !includeSalary,
  joiningDate: r.joiningDate ? new Date(r.joiningDate).toISOString().slice(0, 10) : null,
  status: String(r.status || '').toLowerCase() === 'active' ? 'ACTIVE' : 'INACTIVE',
  isActive: String(r.status || '').toLowerCase() === 'active',
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const splitFullName = (fullName, firstName, lastName) => {
  if (firstName !== undefined && String(firstName).trim()) {
    return { firstName: String(firstName).trim(), lastName: String(lastName || '').trim() };
  }
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || '', lastName: parts.slice(1).join(' ') || '' };
};

async function resolveCrmBranchId(branchId) {
  if (branchId === undefined || branchId === null || branchId === '') return null;
  const numericId = Number(branchId);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const res = await crmPool.query(`SELECT id FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [numericId]);
  return res.rows[0]?.id ?? null;
}

async function listEligibleSalesmen({ branchId, search, page = 1, limit = 50 } = {}) {
  await ensureCrmEmployeeSchema();
  const params = [];
  const clauses = [ELIGIBLE_SALES_SQL];

  if (branchId !== undefined && branchId !== null && String(branchId).trim() !== '') {
    const bId = Number(branchId);
    if (!Number.isNaN(bId) && bId > 0) {
      params.push(bId);
      clauses.push(`(e."branchId" = $${params.length} OR e."branchId" IS NULL)`);
    }
  }

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(e."firstName" ILIKE ${p} OR e."lastName" ILIKE ${p} OR CONCAT(e."firstName", ' ', e."lastName") ILIKE ${p} OR e."employeeCode" ILIKE ${p} OR COALESCE(e."mobileNumber", '') ILIKE ${p} OR COALESCE(e.designation, '') ILIKE ${p})`
    );
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const result = await crmPool.query(
    `
      SELECT e.id, e."employeeCode", e."firstName", e."lastName", e.designation, e.status, e."branchId"
      FROM "CrmEmployee" e
      WHERE ${clauses.join(' AND ')}
      ORDER BY e."firstName" ASC, e."lastName" ASC
      LIMIT ${safeLimit} OFFSET ${offset}
    `,
    params
  );
  return result.rows.map(mapEmployeeRow);
}

async function validateEligibleSalesman(salesmanId, branchId) {
  await ensureCrmEmployeeSchema();
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) return { valid: false, error: 'Invalid salesmanId' };

  const res = await crmPool.query(
    `SELECT id, "employeeCode", "firstName", "lastName", designation, status, "branchId" FROM "CrmEmployee" WHERE id = $1 LIMIT 1`,
    [id]
  );
  const row = res.rows[0];
  if (!row) return { valid: false, error: 'Selected salesman does not exist' };
  if (String(row.status || '').toLowerCase() !== 'active') {
    return { valid: false, error: 'Selected salesman is inactive' };
  }
  if (branchId && row.branchId && Number(row.branchId) !== Number(branchId)) {
    return { valid: false, error: 'Selected salesman is not assigned to this branch/store' };
  }
  return { valid: true, salesman: mapEmployeeRow(row) };
}

async function listHrmEmployees({
  page = 1,
  limit = 20,
  search = '',
  status = 'ALL',
  branchId,
  designation = '',
  sortBy = 'createdAt',
  sortOrder = 'desc',
  includeSalary = false,
} = {}) {
  await ensureCrmEmployeeSchema();
  const params = [];
  const clauses = [CRM_OWNED_SQL];
  const normalizedStatus = String(status || 'ALL').toUpperCase();
  if (normalizedStatus === 'ACTIVE') clauses.push(`LOWER(COALESCE(e.status, '')) = 'active'`);
  else if (normalizedStatus === 'INACTIVE') clauses.push(`LOWER(COALESCE(e.status, '')) <> 'active'`);

  if (branchId !== undefined && branchId !== null && String(branchId).trim() !== '') {
    const bId = Number(branchId);
    if (!Number.isNaN(bId) && bId > 0) {
      params.push(bId);
      clauses.push(`e."branchId" = $${params.length}`);
    }
  }

  if (designation && String(designation).trim()) {
    params.push(String(designation).trim());
    clauses.push(`LOWER(COALESCE(e.designation, '')) = LOWER($${params.length})`);
  }

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(e."firstName" ILIKE ${p} OR e."lastName" ILIKE ${p} OR CONCAT(e."firstName", ' ', e."lastName") ILIKE ${p} OR e."employeeCode" ILIKE ${p} OR COALESCE(e."mobileNumber", '') ILIKE ${p} OR COALESCE(e.designation, '') ILIKE ${p} OR COALESCE(e.email, '') ILIKE ${p})`
    );
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;
  const sortCol = SORT_COLUMNS[String(sortBy)] || SORT_COLUMNS.createdAt;
  const sortDir = String(sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const whereSql = clauses.join(' AND ');

  const [countRes, listRes, desigRes] = await Promise.all([
    crmPool.query(`SELECT COUNT(*)::int AS total FROM "CrmEmployee" e WHERE ${whereSql}`, params),
    crmPool.query(
      `
        SELECT e.*, b.name AS "branchName"
        FROM "CrmEmployee" e
        LEFT JOIN "CrmBranch" b ON b.id = e."branchId"
        WHERE ${whereSql}
        ORDER BY ${sortCol} ${sortDir}, e.id DESC
        LIMIT ${safeLimit} OFFSET ${offset}
      `,
      params
    ),
    crmPool.query(
      `SELECT DISTINCT e.designation FROM "CrmEmployee" e WHERE ${CRM_OWNED_SQL} AND e.designation IS NOT NULL AND TRIM(e.designation) <> '' ORDER BY e.designation ASC`
    ),
  ]);

  const total = Number(countRes.rows[0]?.total || 0);
  return {
    employees: listRes.rows.map((r) => mapFullEmployeeRow(r, includeSalary)),
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.max(1, Math.ceil(total / safeLimit)) },
    filterOptions: { designations: desigRes.rows.map((r) => r.designation) },
  };
}

async function getHrmEmployeeById(id, { includeSalary = false } = {}) {
  await ensureCrmEmployeeSchema();
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const res = await crmPool.query(
    `
      SELECT e.*, b.name AS "branchName"
      FROM "CrmEmployee" e
      LEFT JOIN "CrmBranch" b ON b.id = e."branchId"
      WHERE e.id = $1 AND ${CRM_OWNED_SQL} LIMIT 1
    `,
    [numericId]
  );
  return res.rows[0] ? mapFullEmployeeRow(res.rows[0], includeSalary) : null;
}

async function previewNextEmployeeCode() {
  await ensureCrmEmployeeSchema();
  const seqRes = await crmPool.query(`SELECT last_value, is_called FROM crm_numeric_employee_code_seq`);
  const lastVal = Number(seqRes.rows[0]?.last_value || 0);
  const isCalled = Boolean(seqRes.rows[0]?.is_called);
  const nextNum = isCalled ? lastVal + 1 : Math.max(1, lastVal);
  return formatEmployeeCode(nextNum);
}

async function allocateNextEmployeeCode(client) {
  await ensureCrmEmployeeSchema(client);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const seqRes = await client.query(`SELECT nextval('crm_numeric_employee_code_seq')::int AS num`);
    const candidate = formatEmployeeCode(seqRes.rows[0].num);
    const exists = await client.query(`SELECT 1 FROM "CrmEmployee" WHERE "employeeCode" = $1 LIMIT 1`, [candidate]);
    if (exists.rowCount === 0) return candidate;
  }
  const err = new Error('Unable to allocate a unique employee code');
  err.statusCode = 500;
  throw err;
}

async function createHrmEmployee(payload, { includeSalary = true } = {}) {
  const { firstName, lastName } = splitFullName(payload.name, payload.firstName, payload.lastName);
  if (!firstName) {
    const err = new Error('Employee name is required');
    err.statusCode = 400;
    throw err;
  }

  const phone =
    payload.phone || payload.mobileNumber
      ? String(payload.phone || payload.mobileNumber).trim()
      : null;
  if (phone && !/^[0-9+\-\s()]{7,20}$/.test(phone)) {
    const err = new Error('Please enter a valid phone number');
    err.statusCode = 400;
    throw err;
  }

  const commissionPercentage =
    payload.commissionPercentage !== undefined && payload.commissionPercentage !== ''
      ? Number(payload.commissionPercentage)
      : 0;
  if (!Number.isFinite(commissionPercentage) || commissionPercentage < 0 || commissionPercentage > 100) {
    const err = new Error('Commission percentage must be between 0 and 100');
    err.statusCode = 400;
    throw err;
  }

  const salary = payload.salary !== undefined && payload.salary !== '' ? Number(payload.salary) : 0;
  if (!Number.isFinite(salary) || salary < 0) {
    const err = new Error('Salary must be a non-negative number');
    err.statusCode = 400;
    throw err;
  }

  const status = String(payload.status || 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active';
  const branchId = await resolveCrmBranchId(payload.branchId);
  const joiningDate = payload.joiningDate ? String(payload.joiningDate).slice(0, 10) : null;

  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');
    const employeeCode = await allocateNextEmployeeCode(client);
    const ins = await client.query(
      `
        INSERT INTO "CrmEmployee" (
          "employeeCode", "firstName", "lastName", designation, "mobileNumber", email, department,
          "joiningDate", status, "commissionPercentage", salary, "branchId", source, "createdAt", "updatedAt"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'HOPKID_CRM', NOW(), NOW())
        RETURNING id
      `,
      [
        employeeCode,
        firstName,
        lastName,
        payload.designation ? String(payload.designation).trim() : 'Sales Executive',
        phone,
        payload.email ? String(payload.email).trim() : null,
        payload.department ? String(payload.department).trim() : null,
        joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(joiningDate) ? joiningDate : null,
        status,
        commissionPercentage,
        salary,
        branchId,
      ]
    );
    await client.query('COMMIT');
    return getHrmEmployeeById(ins.rows[0].id, { includeSalary });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function updateHrmEmployee(id, payload, { includeSalary = true } = {}) {
  const numericId = Number(id);
  const existing = await getHrmEmployeeById(numericId, { includeSalary: true });
  if (!existing) {
    const err = new Error('Employee not found');
    err.statusCode = 404;
    throw err;
  }

  const { firstName, lastName } = splitFullName(payload.name ?? existing.name, payload.firstName, payload.lastName);
  const status =
    payload.status !== undefined
      ? String(payload.status).toLowerCase() === 'inactive'
        ? 'inactive'
        : 'active'
      : existing.isActive
      ? 'active'
      : 'inactive';
  const commissionPercentage =
    payload.commissionPercentage !== undefined ? Number(payload.commissionPercentage) : existing.commissionPercentage;
  const salary =
    payload.salary !== undefined && payload.salary !== '' ? Number(payload.salary) : Number(existing.salary || 0);
  const branchId = payload.branchId !== undefined ? await resolveCrmBranchId(payload.branchId) : existing.branchId;
  const joiningDate =
    payload.joiningDate !== undefined
      ? payload.joiningDate
        ? String(payload.joiningDate).slice(0, 10)
        : null
      : existing.joiningDate;

  await crmPool.query(
    `
      UPDATE "CrmEmployee"
      SET "firstName" = $1,
          "lastName" = $2,
          designation = $3,
          "mobileNumber" = $4,
          "joiningDate" = $5,
          status = $6,
          "commissionPercentage" = $7,
          salary = $8,
          "branchId" = $9,
          "updatedAt" = NOW()
      WHERE id = $10
    `,
    [
      firstName || existing.firstName,
      lastName,
      payload.designation !== undefined ? String(payload.designation).trim() : existing.designation,
      payload.phone !== undefined || payload.mobileNumber !== undefined
        ? String(payload.phone ?? payload.mobileNumber ?? '').trim() || null
        : existing.phone || null,
      joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(joiningDate) ? joiningDate : null,
      status,
      Number.isFinite(commissionPercentage) ? commissionPercentage : 0,
      Number.isFinite(salary) && salary >= 0 ? salary : 0,
      branchId,
      numericId,
    ]
  );

  const updated = await getHrmEmployeeById(numericId, { includeSalary });
  return { existing, updated };
}

async function getHrmEmployeeStats() {
  await ensureCrmEmployeeSchema();
  const res = await crmPool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE LOWER(COALESCE(e.status, '')) = 'active')::int AS active,
      COUNT(*) FILTER (WHERE LOWER(COALESCE(e.status, '')) <> 'active')::int AS inactive
    FROM "CrmEmployee" e
    WHERE ${CRM_OWNED_SQL}
  `);
  return res.rows[0] || { total: 0, active: 0, inactive: 0 };
}

async function setHrmEmployeeStatus(id, nextStatus, { includeSalary = false } = {}) {
  const numericId = Number(id);
  const existing = await getHrmEmployeeById(numericId, { includeSalary: true });
  if (!existing) {
    const err = new Error('Employee not found');
    err.statusCode = 404;
    throw err;
  }
  const normalized = String(nextStatus || '').toLowerCase() === 'inactive' ? 'inactive' : 'active';
  await crmPool.query(`UPDATE "CrmEmployee" SET status = $1, "updatedAt" = NOW() WHERE id = $2`, [normalized, numericId]);
  const updated = await getHrmEmployeeById(numericId, { includeSalary });
  return { existing, updated };
}

module.exports = {
  listEligibleSalesmen,
  validateEligibleSalesman,
  listHrmEmployees,
  getHrmEmployeeById,
  createHrmEmployee,
  updateHrmEmployee,
  setHrmEmployeeStatus,
  getHrmEmployeeStats,
  previewNextEmployeeCode,
};
