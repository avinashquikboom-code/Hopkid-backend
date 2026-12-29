/** Store staff. They are never deleted, because bills, attendance, payroll and commissions refer to them. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { searchIn } = require('../shared/records');

const ACTIVE = { equals: 'active', mode: 'insensitive' };
/** Rows of the old HR import and the hidden super admin are not shop staff. */
const SHOP_STAFF = { source: 'HOPKID_CRM', NOT: { employeeCode: { startsWith: 'SUPERADMIN', mode: 'insensitive' } } };
const SORT_COLUMNS = {
  createdAt: 'createdAt',
  name: 'firstName',
  employeeName: 'firstName',
  employeeCode: 'employeeCode',
  designation: 'designation',
  mobileNumber: 'mobileNumber',
  phone: 'mobileNumber',
  email: 'email',
  joiningDate: 'joiningDate',
  salary: 'salary',
  commissionPercentage: 'commissionPercentage',
  gender: 'gender',
  status: 'status',
};
const SEARCH_COLUMNS = ['firstName', 'lastName', 'employeeCode', 'mobileNumber', 'alternativeMobile', 'designation', 'email'];

let employeeSchemaPromise = null;

/** Idempotently ensures new Employee Master columns and numeric code sequence exist. */
const ensureEmployeeMasterSchema = () => {
  if (employeeSchemaPromise) return employeeSchemaPromise;
  employeeSchemaPromise = (async () => {
    await crmPool.query(`
      ALTER TABLE "CrmEmployee"
        ADD COLUMN IF NOT EXISTS "alternativeMobile" TEXT,
        ADD COLUMN IF NOT EXISTS "dateOfBirth" DATE,
        ADD COLUMN IF NOT EXISTS "gender" TEXT,
        ADD COLUMN IF NOT EXISTS "address" TEXT;
    `);
    await crmPool.query(`CREATE SEQUENCE IF NOT EXISTS crm_numeric_employee_code_seq START 1 MINVALUE 1 INCREMENT 1;`);
    const maxRes = await crmPool.query(`
      SELECT COALESCE(MAX(CAST("employeeCode" AS INTEGER)), 0) AS max_num
      FROM "CrmEmployee"
      WHERE "employeeCode" ~ '^[0-9]+$';
    `);
    const maxNum = Number(maxRes.rows[0]?.max_num || 0);
    if (maxNum > 0) {
      await crmPool.query(
        `SELECT setval('crm_numeric_employee_code_seq', GREATEST($1, (SELECT last_value FROM crm_numeric_employee_code_seq)), true);`,
        [maxNum]
      );
    }
  })().catch((err) => {
    employeeSchemaPromise = null;
    throw err;
  });
  return employeeSchemaPromise;
};

const nameOf = (e) => `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.employeeCode;
const isActive = (e) => String(e.status || '').toLowerCase() === 'active';
const toIsoDate = (val) => (val ? val.toISOString().slice(0, 10) : null);

const toSalesman = (e) => ({
  id: e.id,
  employeeCode: e.employeeCode,
  name: nameOf(e),
  designation: e.designation || 'Sales Associate',
  branchId: e.branchId ?? null,
  isActive: isActive(e),
});

const toEmployee = (e, includeSalary = false) => ({
  id: e.id,
  employeeCode: e.employeeCode,
  firstName: e.firstName || '',
  lastName: e.lastName || '',
  name: nameOf(e),
  employeeName: nameOf(e),
  designation: e.designation || '—',
  phone: e.mobileNumber || '',
  mobileNumber: e.mobileNumber || '',
  alternativeMobile: e.alternativeMobile || '',
  email: e.email || '',
  department: e.department || '',
  branchId: e.branchId ?? null,
  branchName: e.branch?.name || '',
  branchCode: e.branch?.code || '',
  dateOfBirth: toIsoDate(e.dateOfBirth),
  joiningDate: toIsoDate(e.joiningDate),
  dateOfJoining: toIsoDate(e.joiningDate),
  gender: e.gender || '',
  address: e.address || '',
  commissionPercentage: Number(e.commissionPercentage || 0),
  salary: includeSalary ? Number(e.salary || 0) : null,
  salaryRestricted: !includeSalary,
  status: isActive(e) ? 'ACTIVE' : 'INACTIVE',
  isActive: isActive(e),
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

/** Every word has to match, so that "Asha Patil" finds first and last name. */
const searchWhere = (search) => ({
  AND: String(search || '').trim().split(/\s+/).filter(Boolean).map((word) => searchIn(word, ...SEARCH_COLUMNS)),
});

async function listEligibleSalesmen({ branchId, search, page, limit } = {}) {
  await ensureEmployeeMasterSchema();
  const { skip, take } = parsePage({ page, limit }, 50);
  const branch = Number(branchId);
  const rows = await crm.crmEmployee.findMany({
    where: { ...SHOP_STAFF, status: ACTIVE, ...(branch > 0 ? { OR: [{ branchId: branch }, { branchId: null }] } : {}), ...searchWhere(search) },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    skip,
    take,
  });
  return rows.map(toSalesman);
}

async function validateEligibleSalesman(salesmanId, branchId) {
  await ensureEmployeeMasterSchema();
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) return { valid: false, error: 'Invalid salesmanId' };
  const employee = await crm.crmEmployee.findUnique({ where: { id } });
  if (!employee) return { valid: false, error: 'Selected salesman does not exist' };
  if (!isActive(employee)) return { valid: false, error: 'Selected salesman is inactive' };
  if (branchId && employee.branchId && employee.branchId !== Number(branchId)) return { valid: false, error: 'Selected salesman is not assigned to this branch/store' };
  return { valid: true, salesman: toSalesman(employee) };
}

async function listEmployees(query, includeSalary) {
  await ensureEmployeeMasterSchema();
  const status = String(query.status || 'ALL').toUpperCase();
  const where = {
    ...SHOP_STAFF,
    ...(status === 'ACTIVE' ? { status: ACTIVE } : status === 'INACTIVE' ? { NOT: [SHOP_STAFF.NOT, { status: ACTIVE }] } : {}),
    ...(Number(query.branchId) > 0 ? { branchId: Number(query.branchId) } : {}),
    ...(query.designation ? { designation: { equals: String(query.designation).trim(), mode: 'insensitive' } } : {}),
    ...searchWhere(query.search),
  };
  const paging = parsePage(query);
  const orderBy = [
    { [SORT_COLUMNS[query.sortBy] || 'createdAt']: String(query.sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc' },
    { id: 'desc' },
  ];
  const [rows, total, designations] = await Promise.all([
    crm.crmEmployee.findMany({ where, include: { branch: true }, orderBy, skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where }),
    crm.crmEmployee.findMany({ where: SHOP_STAFF, distinct: ['designation'], select: { designation: true }, orderBy: { designation: 'asc' } }),
  ]);
  return {
    employees: rows.map((e) => toEmployee(e, includeSalary)),
    pagination: pageMeta(paging, total),
    filterOptions: { designations: designations.map((d) => d.designation).filter(Boolean) },
  };
}

async function findEmployee(id, tx = crm) {
  await ensureEmployeeMasterSchema();
  const employee = await tx.crmEmployee.findFirst({ where: { id: idOf(id, 'employee'), ...SHOP_STAFF }, include: { branch: true } });
  if (!employee) throw notFound('Employee not found');
  return employee;
}

async function stats() {
  await ensureEmployeeMasterSchema();
  const [total, active] = await Promise.all([
    crm.crmEmployee.count({ where: SHOP_STAFF }),
    crm.crmEmployee.count({ where: { ...SHOP_STAFF, status: ACTIVE } }),
  ]);
  return { total, active, inactive: total - active };
}

const formatCode = (number) => String(number).padStart(3, '0');

/** What the next code will probably be. Another new employee can still take it first. */
async function previewNextEmployeeCode() {
  await ensureEmployeeMasterSchema();
  const { rows: [{ last_value: last, is_called: used }] } = await crmPool.query(
    'SELECT last_value::int, is_called FROM crm_numeric_employee_code_seq'
  );
  let candidateNum = used ? last + 1 : last;
  for (let i = 0; i < 100; i += 1) {
    const candidate = formatCode(candidateNum);
    const exists = await crm.crmEmployee.findUnique({ where: { employeeCode: candidate }, select: { id: true } });
    if (!exists) return candidate;
    candidateNum += 1;
  }
  return formatCode(candidateNum);
}

/** Skips codes that already exist; strictly concurrency-safe via PostgreSQL sequence inside transaction. */
async function nextEmployeeCode(tx) {
  for (;;) {
    const [{ num }] = await tx.$queryRaw`SELECT nextval('crm_numeric_employee_code_seq')::int AS num`;
    const code = formatCode(num);
    if (!(await tx.crmEmployee.findUnique({ where: { employeeCode: code } }))) return code;
  }
}

const PHONE_RE = /^[0-9+\-\s()]{7,20}$/;

const FIELDS = {
  firstName: f.string({ max: 80 }),
  lastName: f.string({ max: 80, allowEmpty: true }),
  designation: f.string({ max: 100 }),
  mobileNumber: f.string({ max: 20, nullable: true, pattern: PHONE_RE, message: 'Please enter a valid mobile number' }),
  alternativeMobile: f.string({ max: 20, nullable: true, pattern: PHONE_RE, message: 'Please enter a valid alternative mobile number' }),
  email: f.email({ nullable: true }),
  department: f.string({ max: 100, nullable: true }),
  branchId: f.int({ min: 1, nullable: true }),
  dateOfBirth: f.date({ nullable: true }),
  joiningDate: f.date({ nullable: true }),
  gender: f.oneOf(['Male', 'Female', 'Other'], { nullable: true }),
  address: f.string({ max: 500, nullable: true }),
  commissionPercentage: f.number({ min: 0, max: 100 }),
  salary: f.number({ min: 0 }),
  status: f.oneOf(['active', 'inactive']),
};

const normalizeStatus = (body = {}) => {
  if (body.isActive !== undefined) return body.isActive ? 'active' : 'inactive';
  if (body.status !== undefined) return String(body.status).trim().toLowerCase();
  return undefined;
};

async function readEmployee(body = {}) {
  const fullName = String(body.employeeName ?? body.name ?? '').trim();
  const input = {
    ...body,
    mobileNumber: body.phone ?? body.mobileNumber,
    alternativeMobile: body.alternativeMobile ?? body.altMobile ?? body.alternateMobileNumber,
    dateOfBirth: body.dateOfBirth ?? body.dob,
    joiningDate: body.joiningDate ?? body.dateOfJoining,
    status: normalizeStatus(body),
  };
  if (typeof input.gender === 'string' && !input.gender.trim()) input.gender = null;
  if (typeof input.gender === 'string' && input.gender.trim()) {
    const g = input.gender.trim().toLowerCase();
    input.gender = g === 'male' ? 'Male' : g === 'female' ? 'Female' : g === 'other' ? 'Other' : input.gender.trim();
  }
  if (!String(body.firstName || '').trim() && fullName) {
    const [first, ...rest] = fullName.split(/\s+/);
    Object.assign(input, { firstName: first, lastName: rest.join(' ') });
  }
  const data = parseFields(input, FIELDS);
  // Never trust client-supplied employeeCode
  delete data.employeeCode;
  if (data.branchId && !(await crm.crmBranch.findUnique({ where: { id: data.branchId } }))) {
    throw badRequest('Selected branch was not found.');
  }
  const deptIdRaw = body.departmentId ?? body.department_id;
  if (deptIdRaw !== undefined) {
    if (deptIdRaw === null || String(deptIdRaw).trim() === '') {
      data.department = null;
    } else {
      const deptId = Number(deptIdRaw);
      if (!Number.isInteger(deptId) || deptId <= 0) throw badRequest('Invalid department selected.');
      const dept = await crm.crmMasterRecord.findFirst({ where: { id: deptId, collection: 'departments' } });
      if (!dept) throw badRequest('Selected department was not found.');
      data.department = dept.name;
    }
  }
  return data;
}

async function createEmployee(body) {
  await ensureEmployeeMasterSchema();
  const data = await readEmployee(body);
  if (!data.firstName) throw badRequest('Employee name is required');
  if (!data.mobileNumber) throw badRequest('Mobile number is required');
  return crmTransaction(async (tx) =>
    tx.crmEmployee.create({
      data: { ...data, employeeCode: await nextEmployeeCode(tx) },
      include: { branch: true },
    })
  );
}

async function updateEmployee(id, body) {
  await ensureEmployeeMasterSchema();
  const existing = await findEmployee(id);
  const data = await readEmployee(body);
  const updated = await crm.crmEmployee.update({
    where: { id: existing.id },
    data,
    include: { branch: true },
  });
  return { existing, updated };
}

module.exports = {
  ensureEmployeeMasterSchema,
  toEmployee,
  listEligibleSalesmen,
  validateEligibleSalesman,
  listEmployees,
  findEmployee,
  stats,
  previewNextEmployeeCode,
  readEmployee,
  createEmployee,
  updateEmployee,
};
