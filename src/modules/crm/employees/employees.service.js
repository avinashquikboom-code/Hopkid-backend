/** Store staff. They are never deleted, because bills and commissions refer to them. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { searchIn } = require('../shared/records');

const ACTIVE = { equals: 'active', mode: 'insensitive' };
/** Rows of the old HR import and the hidden super admin are not shop staff. */
const SHOP_STAFF = { source: 'HOPKID_CRM', NOT: { employeeCode: { startsWith: 'SUPERADMIN', mode: 'insensitive' } } };
const SORT_COLUMNS = { createdAt: 'createdAt', name: 'firstName', employeeCode: 'employeeCode', designation: 'designation', status: 'status' };
const SEARCH_COLUMNS = ['firstName', 'lastName', 'employeeCode', 'mobileNumber', 'designation', 'email'];

const nameOf = (e) => `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.employeeCode;
const isActive = (e) => String(e.status || '').toLowerCase() === 'active';
const toSalesman = (e) => ({ id: e.id, employeeCode: e.employeeCode, name: nameOf(e), designation: e.designation || 'Sales Associate', branchId: e.branchId ?? null, isActive: isActive(e) });
const toEmployee = (e, includeSalary = false) => ({
  id: e.id,
  employeeCode: e.employeeCode,
  firstName: e.firstName || '',
  lastName: e.lastName || '',
  name: nameOf(e),
  designation: e.designation || '—',
  phone: e.mobileNumber || '',
  email: e.email || '',
  department: e.department || '',
  branchId: e.branchId ?? null,
  branchName: e.branch?.name || '',
  commissionPercentage: Number(e.commissionPercentage || 0),
  salary: includeSalary ? Number(e.salary || 0) : null,
  salaryRestricted: !includeSalary,
  joiningDate: e.joiningDate ? e.joiningDate.toISOString().slice(0, 10) : null,
  status: isActive(e) ? 'ACTIVE' : 'INACTIVE',
  isActive: isActive(e),
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

/** Every word has to match, so that "Asha Patil" finds first and last name. */
const searchWhere = (search) => ({ AND: String(search || '').trim().split(/\s+/).filter(Boolean).map((word) => searchIn(word, ...SEARCH_COLUMNS)) });

async function listEligibleSalesmen({ branchId, search, page, limit } = {}) {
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
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) return { valid: false, error: 'Invalid salesmanId' };
  const employee = await crm.crmEmployee.findUnique({ where: { id } });
  if (!employee) return { valid: false, error: 'Selected salesman does not exist' };
  if (!isActive(employee)) return { valid: false, error: 'Selected salesman is inactive' };
  if (branchId && employee.branchId && employee.branchId !== Number(branchId)) return { valid: false, error: 'Selected salesman is not assigned to this branch/store' };
  return { valid: true, salesman: toSalesman(employee) };
}

async function listEmployees(query, includeSalary) {
  const status = String(query.status || 'ALL').toUpperCase();
  const where = {
    ...SHOP_STAFF,
    ...(status === 'ACTIVE' ? { status: ACTIVE } : status === 'INACTIVE' ? { NOT: [SHOP_STAFF.NOT, { status: ACTIVE }] } : {}),
    ...(Number(query.branchId) > 0 ? { branchId: Number(query.branchId) } : {}),
    ...(query.designation ? { designation: { equals: String(query.designation).trim(), mode: 'insensitive' } } : {}),
    ...searchWhere(query.search),
  };
  const paging = parsePage(query);
  const orderBy = [{ [SORT_COLUMNS[query.sortBy] || 'createdAt']: String(query.sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];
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
  const employee = await tx.crmEmployee.findFirst({ where: { id: idOf(id, 'employee'), ...SHOP_STAFF }, include: { branch: true } });
  if (!employee) throw notFound('Employee not found');
  return employee;
}

async function stats() {
  const [total, active] = await Promise.all([crm.crmEmployee.count({ where: SHOP_STAFF }), crm.crmEmployee.count({ where: { ...SHOP_STAFF, status: ACTIVE } })]);
  return { total, active, inactive: total - active };
}

const formatCode = (number) => String(number).padStart(3, '0');

/** What the next code will probably be. Another new employee can still take it first. */
async function previewNextEmployeeCode() {
  const { rows: [{ last_value: last, is_called: used }] } = await crmPool.query('SELECT last_value::int, is_called FROM crm_numeric_employee_code_seq');
  return formatCode(used ? last + 1 : last);
}

/** Skips codes that were typed in by hand. */
async function nextEmployeeCode(tx) {
  for (;;) {
    const [{ num }] = await tx.$queryRaw`SELECT nextval('crm_numeric_employee_code_seq')::int AS num`;
    const code = formatCode(num);
    if (!(await tx.crmEmployee.findUnique({ where: { employeeCode: code } }))) return code;
  }
}

const FIELDS = {
  firstName: f.string({ max: 80 }),
  lastName: f.string({ max: 80, allowEmpty: true }),
  designation: f.string({ max: 100 }),
  mobileNumber: f.string({ max: 20, nullable: true, pattern: /^[0-9+\-\s()]{7,20}$/, message: 'Please enter a valid phone number' }),
  email: f.email({ nullable: true }),
  department: f.string({ max: 100, nullable: true }),
  branchId: f.int({ min: 1, nullable: true }),
  joiningDate: f.date({ nullable: true }),
  commissionPercentage: f.number({ min: 0, max: 100 }),
  salary: f.number({ min: 0 }),
  status: f.oneOf(['active', 'inactive']),
};

async function readEmployee(body = {}) {
  const input = { ...body, mobileNumber: body.phone ?? body.mobileNumber };
  if (!String(body.firstName || '').trim() && body.name) {
    const [first, ...rest] = String(body.name).trim().split(/\s+/);
    Object.assign(input, { firstName: first, lastName: rest.join(' ') });
  }
  const data = parseFields(input, FIELDS);
  if (data.branchId && !(await crm.crmBranch.findUnique({ where: { id: data.branchId } }))) throw badRequest('Branch not found.');
  return data;
}

async function createEmployee(body) {
  const data = await readEmployee(body);
  if (!data.firstName) throw badRequest('Employee name is required');
  return crmTransaction(async (tx) => tx.crmEmployee.create({ data: { ...data, employeeCode: await nextEmployeeCode(tx) }, include: { branch: true } }));
}

async function updateEmployee(id, body) {
  const existing = await findEmployee(id);
  const updated = await crm.crmEmployee.update({ where: { id: existing.id }, data: await readEmployee(body), include: { branch: true } });
  return { existing, updated };
}

module.exports = { toEmployee, listEligibleSalesmen, validateEligibleSalesman, listEmployees, findEmployee, stats, previewNextEmployeeCode, createEmployee, updateEmployee };
