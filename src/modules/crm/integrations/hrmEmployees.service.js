require('dotenv').config();
const { Pool } = require('pg');

const hrmConnectionString =
  process.env.DATABASE_URL ||
  'postgresql://avinashsanjaymagar@localhost:5432/quickboom_hrm?schema=public';

const hrmPool = new Pool({
  connectionString: hrmConnectionString,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const CRM_OWNED_SQL = `e.source = 'HOPKID_CRM' AND e."employeeCode" NOT ILIKE 'SUPERADMIN%'`;

const ELIGIBLE_SQL = `
  LOWER(COALESCE(e.status, '')) = 'active'
  AND e."employeeCode" NOT ILIKE 'SUPERADMIN%'
  AND (u.id IS NULL OR (u."isActive" = true AND LOWER(COALESCE(u.role::text, '')) <> 'super_admin'))
  AND (
    LOWER(COALESCE(e.designation, '')) LIKE '%sales%'
    OR LOWER(COALESCE(e."employeeCode", '')) LIKE '%sales%'
    OR LOWER(COALESCE(u.role::text, '')) IN ('pos_cashier', 'cashier', 'sales', 'salesperson', 'store_manager')
  )
`;

const SORT_COLUMNS = {
  createdAt: 'e."createdAt"',
  name: 'e."firstName"',
  employeeCode: 'e."employeeCode"',
  designation: 'e.designation',
  status: 'e.status',
};

const mapEmployeeRow = (r) => ({
  id: r.id,
  employeeCode: r.employeeCode,
  name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
  designation: r.designation || 'Sales Associate',
  branchId: r.branchId ?? r.storeId ?? r.officeId ?? null,
  isActive: String(r.status || '').toLowerCase() === 'active' && (r.userActive === null || r.userActive === true),
});

const mapFullEmployeeRow = (r, includeSalary = false) => ({
  id: r.id,
  employeeCode: r.employeeCode,
  firstName: r.firstName || '',
  lastName: r.lastName || '',
  name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
  designation: r.designation || '—',
  phone: r.mobileNumber || '',
  email: r.userEmail || '',
  department: r.departmentName || '',
  branchId: r.branchId ?? r.storeId ?? r.officeId ?? null,
  branchName: r.branchName || '',
  commissionPercentage: Number(r.commissionPercentage || 0),
  salary: includeSalary ? Number(r.monthlySalary || r.grossSalary || r.basicSalary || 0) : null,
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

async function listEligibleSalesmen({ branchId, search, page = 1, limit = 50 } = {}) {
  const params = [];
  const clauses = [ELIGIBLE_SQL];

  if (branchId !== undefined && branchId !== null && String(branchId).trim() !== '') {
    const bId = Number(branchId);
    if (!Number.isNaN(bId) && bId > 0) {
      params.push(bId);
      clauses.push(
        `(e."branchId" = $${params.length} OR e."storeId" = $${params.length} OR e."officeId" = $${params.length} OR (e."branchId" IS NULL AND e."storeId" IS NULL AND e."officeId" IS NULL))`
      );
    }
  }

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(e."firstName" ILIKE ${p} OR e."lastName" ILIKE ${p} OR CONCAT(e."firstName", ' ', e."lastName") ILIKE ${p} OR e."employeeCode" ILIKE ${p} OR COALESCE(e.designation, '') ILIKE ${p})`
    );
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const sql = `
    SELECT e.id, e."employeeCode", e."firstName", e."lastName", e.designation, e.status,
           e."branchId", e."storeId", e."officeId", u."isActive" AS "userActive"
    FROM "Employee" e
    LEFT JOIN "User" u ON u.id = e."userId"
    WHERE ${clauses.join(' AND ')}
    ORDER BY e."firstName" ASC, e."lastName" ASC
    LIMIT ${safeLimit} OFFSET ${offset}
  `;
  const result = await hrmPool.query(sql, params);
  return result.rows.map(mapEmployeeRow);
}

async function validateEligibleSalesman(salesmanId, branchId) {
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) return { valid: false, error: 'Invalid salesmanId' };

  const res = await hrmPool.query(
    `
      SELECT e.id, e."employeeCode", e."firstName", e."lastName", e.designation, e.status,
             e."branchId", e."storeId", e."officeId", u.role AS "userRole", u."isActive" AS "userActive"
      FROM "Employee" e
      LEFT JOIN "User" u ON u.id = e."userId"
      WHERE e.id = $1 AND e."employeeCode" NOT ILIKE 'SUPERADMIN%' LIMIT 1
    `,
    [id]
  );
  const row = res.rows[0];
  if (!row) return { valid: false, error: 'Selected salesman does not exist' };

  const isStatusActive = String(row.status || '').toLowerCase() === 'active';
  const isUserActive = row.userActive === null || row.userActive === true;
  if (!isStatusActive || !isUserActive) return { valid: false, error: 'Selected salesman is inactive' };

  const desig = String(row.designation || '').toLowerCase();
  const code = String(row.employeeCode || '').toLowerCase();
  const role = String(row.userRole || '').toLowerCase();
  const eligible =
    desig.includes('sales') ||
    code.includes('sales') ||
    ['pos_cashier', 'cashier', 'sales', 'salesperson', 'store_manager'].includes(role);
  if (!eligible) return { valid: false, error: 'Selected employee is not eligible as a POS salesperson' };

  if (branchId) {
    const bId = Number(branchId);
    const assigned = [row.branchId, row.storeId, row.officeId].filter((v) => v !== null && v !== undefined);
    if (assigned.length > 0 && !assigned.includes(bId)) {
      return { valid: false, error: 'Selected salesman is not assigned to this branch/store' };
    }
  }

  return { valid: true, salesman: mapEmployeeRow(row) };
}

async function resolveHrmBranchId(branchId) {
  if (branchId === undefined || branchId === null || branchId === '') return null;
  const numericId = Number(branchId);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const res = await hrmPool.query(`SELECT id FROM "Branch" WHERE id = $1 LIMIT 1`, [numericId]);
  return res.rows[0]?.id ?? null;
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
  const params = [];
  const clauses = [CRM_OWNED_SQL];
  const normalizedStatus = String(status || 'ALL').toUpperCase();
  if (normalizedStatus === 'ACTIVE') clauses.push(`LOWER(COALESCE(e.status, '')) = 'active'`);
  else if (normalizedStatus === 'INACTIVE') clauses.push(`LOWER(COALESCE(e.status, '')) <> 'active'`);

  if (branchId !== undefined && branchId !== null && String(branchId).trim() !== '') {
    const bId = Number(branchId);
    if (!Number.isNaN(bId) && bId > 0) {
      params.push(bId);
      clauses.push(`(e."branchId" = $${params.length} OR e."storeId" = $${params.length} OR e."officeId" = $${params.length})`);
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
      `(e."firstName" ILIKE ${p} OR e."lastName" ILIKE ${p} OR CONCAT(e."firstName", ' ', e."lastName") ILIKE ${p} OR e."employeeCode" ILIKE ${p} OR COALESCE(e."mobileNumber", '') ILIKE ${p} OR COALESCE(e.designation, '') ILIKE ${p} OR COALESCE(u.email, '') ILIKE ${p})`
    );
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;
  const sortCol = SORT_COLUMNS[String(sortBy)] || SORT_COLUMNS.createdAt;
  const sortDir = String(sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const whereSql = clauses.join(' AND ');

  const [countRes, listRes, desigRes] = await Promise.all([
    hrmPool.query(`SELECT COUNT(*)::int AS total FROM "Employee" e LEFT JOIN "User" u ON u.id = e."userId" WHERE ${whereSql}`, params),
    hrmPool.query(
      `
        SELECT e.id, e."employeeCode", e."firstName", e."lastName", e.designation, e."mobileNumber",
               e."joiningDate", e.status, e."commissionPercentage", e."branchId", e."storeId", e."officeId",
               e."createdAt", e."updatedAt", u.email AS "userEmail", b.name AS "branchName",
               d.name AS "departmentName", s."monthlySalary", s."grossSalary", s."basicSalary"
        FROM "Employee" e
        LEFT JOIN "User" u ON u.id = e."userId"
        LEFT JOIN "Branch" b ON b.id = e."branchId"
        LEFT JOIN "Department" d ON d.id = e."departmentId"
        LEFT JOIN "SalaryStructure" s ON s."employeeId" = e.id
        WHERE ${whereSql}
        ORDER BY ${sortCol} ${sortDir}, e.id DESC
        LIMIT ${safeLimit} OFFSET ${offset}
      `,
      params
    ),
    hrmPool.query(`SELECT DISTINCT e.designation FROM "Employee" e WHERE ${CRM_OWNED_SQL} AND e.designation IS NOT NULL AND TRIM(e.designation) <> '' ORDER BY e.designation ASC`),
  ]);

  const total = Number(countRes.rows[0]?.total || 0);
  return {
    employees: listRes.rows.map((r) => mapFullEmployeeRow(r, includeSalary)),
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.max(1, Math.ceil(total / safeLimit)) },
    filterOptions: { designations: desigRes.rows.map((r) => r.designation) },
  };
}

async function getHrmEmployeeById(id, { includeSalary = false } = {}) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const res = await hrmPool.query(
    `
      SELECT e.id, e."employeeCode", e."firstName", e."lastName", e.designation, e."mobileNumber",
             e."joiningDate", e.status, e."commissionPercentage", e."branchId", e."storeId", e."officeId",
             e."createdAt", e."updatedAt", u.email AS "userEmail", b.name AS "branchName",
             d.name AS "departmentName", s."monthlySalary", s."grossSalary", s."basicSalary"
      FROM "Employee" e
      LEFT JOIN "User" u ON u.id = e."userId"
      LEFT JOIN "Branch" b ON b.id = e."branchId"
      LEFT JOIN "Department" d ON d.id = e."departmentId"
      LEFT JOIN "SalaryStructure" s ON s."employeeId" = e.id
      WHERE e.id = $1 AND ${CRM_OWNED_SQL} LIMIT 1
    `,
    [numericId]
  );
  return res.rows[0] ? mapFullEmployeeRow(res.rows[0], includeSalary) : null;
}

const formatEmployeeCode = (num) => String(num).padStart(3, '0');

let sequenceReady = false;
async function ensureEmployeeCodeSequence(client = hrmPool) {
  if (sequenceReady) return;
  await client.query(`CREATE SEQUENCE IF NOT EXISTS crm_numeric_employee_code_seq START WITH 1 INCREMENT BY 1`);
  const maxRes = await client.query(`
    SELECT COALESCE(MAX(CAST("employeeCode" AS INTEGER)), 0) AS max_num
    FROM "Employee"
    WHERE "employeeCode" ~ '^[0-9]+$'
  `);
  const seqRes = await client.query(`SELECT last_value, is_called FROM crm_numeric_employee_code_seq`);
  const currentMax = Number(maxRes.rows[0]?.max_num || 0);
  const seqVal = Number(seqRes.rows[0]?.last_value || 1);
  const isCalled = Boolean(seqRes.rows[0]?.is_called);
  if (currentMax >= (isCalled ? seqVal : seqVal - 1)) {
    await client.query(`SELECT setval('crm_numeric_employee_code_seq', $1, true)`, [currentMax]);
  }
  sequenceReady = true;
}

async function previewNextEmployeeCode() {
  await ensureEmployeeCodeSequence();
  const seqRes = await hrmPool.query(`SELECT last_value, is_called FROM crm_numeric_employee_code_seq`);
  const lastVal = Number(seqRes.rows[0]?.last_value || 0);
  const isCalled = Boolean(seqRes.rows[0]?.is_called);
  const nextNum = isCalled ? lastVal + 1 : Math.max(1, lastVal);
  return formatEmployeeCode(nextNum);
}

async function allocateNextEmployeeCode(client) {
  await ensureEmployeeCodeSequence(client);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const seqRes = await client.query(`SELECT nextval('crm_numeric_employee_code_seq')::int AS num`);
    const candidate = formatEmployeeCode(seqRes.rows[0].num);
    const exists = await client.query(
      `SELECT 1 FROM "Employee" WHERE "employeeCode" = $1 OR "employeeID" = $1 LIMIT 1`,
      [candidate]
    );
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

  const salary =
    payload.salary !== undefined && payload.salary !== '' ? Number(payload.salary) : 0;
  if (!Number.isFinite(salary) || salary < 0) {
    const err = new Error('Salary must be a non-negative number');
    err.statusCode = 400;
    throw err;
  }

  const status = String(payload.status || 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active';
  const branchId = await resolveHrmBranchId(payload.branchId);
  const joiningDate = payload.joiningDate ? new Date(payload.joiningDate) : null;

  const client = await hrmPool.connect();
  try {
    await client.query('BEGIN');
    // Always generate employee code server-side; ignore any client-supplied value
    const employeeCode = await allocateNextEmployeeCode(client);
    const ins = await client.query(
      `
        INSERT INTO "Employee" ("employeeID", "employeeCode", "firstName", "lastName", designation, "mobileNumber", "joiningDate", status, "commissionPercentage", "branchId", source, "createdAt", "updatedAt")
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'HOPKID_CRM', NOW(), NOW())
        RETURNING id
      `,
      [
        employeeCode,
        employeeCode,
        firstName,
        lastName,
        payload.designation ? String(payload.designation).trim() : 'Sales Executive',
        phone,
        joiningDate && !Number.isNaN(joiningDate.getTime()) ? joiningDate : null,
        status,
        commissionPercentage,
        branchId,
      ]
    );
    const newId = ins.rows[0].id;
    if (salary > 0) {
      await client.query(
        `INSERT INTO "SalaryStructure" ("employeeId", "monthlySalary", "grossSalary", "basicSalary", "updatedAt") VALUES ($1, $2, $2, $2, NOW())`,
        [newId, salary]
      );
    }
    await client.query('COMMIT');
    return getHrmEmployeeById(newId, { includeSalary });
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
  if (!existing) { const err = new Error('Employee not found'); err.statusCode = 404; throw err; }

  const { firstName, lastName } = splitFullName(payload.name ?? existing.name, payload.firstName, payload.lastName);
  const status = payload.status !== undefined ? (String(payload.status).toLowerCase() === 'inactive' ? 'inactive' : 'active') : existing.isActive ? 'active' : 'inactive';
  const commissionPercentage = payload.commissionPercentage !== undefined ? Number(payload.commissionPercentage) : existing.commissionPercentage;
  const branchId = payload.branchId !== undefined ? await resolveHrmBranchId(payload.branchId) : existing.branchId;
  const joiningDate = payload.joiningDate !== undefined ? (payload.joiningDate ? new Date(payload.joiningDate) : null) : existing.joiningDate ? new Date(existing.joiningDate) : null;

  const client = await hrmPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE "Employee" SET "firstName" = $1, "lastName" = $2, designation = $3, "mobileNumber" = $4, "joiningDate" = $5, status = $6, "commissionPercentage" = $7, "branchId" = $8, "updatedAt" = NOW() WHERE id = $9`,
      [
        firstName || existing.firstName, lastName,
        payload.designation !== undefined ? String(payload.designation).trim() : existing.designation,
        payload.phone !== undefined || payload.mobileNumber !== undefined ? String(payload.phone ?? payload.mobileNumber ?? '').trim() || null : existing.phone || null,
        joiningDate && !Number.isNaN(joiningDate.getTime()) ? joiningDate : null,
        status, Number.isFinite(commissionPercentage) ? commissionPercentage : 0, branchId, numericId,
      ]
    );
    if (payload.salary !== undefined && payload.salary !== '') {
      const salary = Number(payload.salary);
      if (Number.isFinite(salary) && salary >= 0) {
        await client.query(
          `INSERT INTO "SalaryStructure" ("employeeId", "monthlySalary", "grossSalary", "basicSalary", "updatedAt") VALUES ($1, $2, $2, $2, NOW()) ON CONFLICT ("employeeId") DO UPDATE SET "monthlySalary" = EXCLUDED."monthlySalary", "grossSalary" = EXCLUDED."grossSalary", "basicSalary" = EXCLUDED."basicSalary", "updatedAt" = NOW()`,
          [numericId, salary]
        );
      }
    }
    await client.query('COMMIT');
    const updated = await getHrmEmployeeById(numericId, { includeSalary });
    return { existing, updated };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function getHrmEmployeeStats() {
  const res = await hrmPool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE LOWER(COALESCE(e.status, '')) = 'active')::int AS active,
      COUNT(*) FILTER (WHERE LOWER(COALESCE(e.status, '')) <> 'active')::int AS inactive
    FROM "Employee" e
    WHERE ${CRM_OWNED_SQL}
  `);
  return res.rows[0] || { total: 0, active: 0, inactive: 0 };
}

async function setHrmEmployeeStatus(id, nextStatus, { includeSalary = false } = {}) {
  const numericId = Number(id);
  const existing = await getHrmEmployeeById(numericId, { includeSalary: true });
  if (!existing) { const err = new Error('Employee not found'); err.statusCode = 404; throw err; }
  const normalized = String(nextStatus || '').toLowerCase() === 'inactive' ? 'inactive' : 'active';
  await hrmPool.query(`UPDATE "Employee" SET status = $1, "updatedAt" = NOW() WHERE id = $2`, [normalized, numericId]);
  const updated = await getHrmEmployeeById(numericId, { includeSalary });
  return { existing, updated };
}

module.exports = {
  hrmPool,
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
