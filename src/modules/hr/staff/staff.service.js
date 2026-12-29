/** People from the side of HR: who they are, how they sign in, what they may open. */
const bcrypt = require('bcryptjs');
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { encrypt, decrypt } = require('../../../common/security/secretBox');
const { SUPER_ADMIN } = require('../../crm/middleware/crmAuth');
const employees = require('../../crm/employees/employees.service');
const { ACTIVE, PERSON, STAFF, nameOf, staffWhere, findStaff, readBranch, toPerson, branchOf } = require('../shared/access');
const { dayField, dayOf } = require('../shared/day');
const { notifyHr } = require('../shared/notify');
const { grossOf } = require('../payroll/payroll.calc');

const FEATURES = ['attendance', 'leave', 'shifts', 'tasks', 'overtime', 'remote_work', 'payroll', 'wallet', 'expenses', 'commission', 'rkd', 'documents'];
const WORK_MODES = ['OFFICE', 'REMOTE', 'HYBRID'];
const SORTS = { name: 'firstName', code: 'employeeCode', designation: 'designation', department: 'department', joining: 'joiningDate', created: 'createdAt' };

/** Everybody's access at once, for the rights page. */
async function listFeatures(user, query) {
  const where = { AND: [staffWhere(user, query), { status: ACTIVE }] };
  const paging = parsePage(query);
  const [rows, total] = await Promise.all([
    crm.crmEmployee.findMany({ where, select: { ...PERSON, hrFeatureAccess: true }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where }),
  ]);
  return { items: rows.map(({ hrFeatureAccess, ...person }) => ({ employee: toPerson(person), features: featuresOf(hrFeatureAccess) })), features: FEATURES, ...pageMeta(paging, total) };
}

/** Account numbers and the like. HR sees them in full, everybody else only the last digits. */
const PRIVATE_FIELDS = {
  bank_name: f.string({ max: 100, nullable: true }),
  account_holder: f.string({ max: 120, nullable: true }),
  account_number: f.string({ max: 30, nullable: true, pattern: /^\d{6,30}$/, message: 'The account number has only digits, 6 or more.' }),
  ifsc: f.string({ max: 11, nullable: true, pattern: /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, message: 'The IFSC code looks like HDFC0001234.' }),
  account_type: f.oneOf(['Savings', 'Current'], { nullable: true }),
  bank_branch: f.string({ max: 100, nullable: true }),
  pan: f.string({ max: 10, nullable: true, pattern: /^[A-Za-z]{5}\d{4}[A-Za-z]$/, message: 'The PAN looks like ABCDE1234F.' }),
  aadhaar: f.string({ max: 14, nullable: true, pattern: /^\d{4}[ -]?\d{4}[ -]?\d{4}$/, message: 'The Aadhaar number has 12 digits.' }),
  pf_number: f.string({ max: 40, nullable: true }),
  esic_number: f.string({ max: 40, nullable: true }),
  uan: f.string({ max: 14, nullable: true, pattern: /^\d{12}$/, message: 'The UAN has 12 digits.' }),
  voter_id: f.string({ max: 20, nullable: true }),
  passport: f.string({ max: 20, nullable: true }),
  disability: f.string({ max: 200, nullable: true }),
};
const BANK_KEYS = ['bank_name', 'account_holder', 'account_number', 'ifsc', 'account_type', 'bank_branch'];
const BANK_FIELDS = Object.fromEntries(BANK_KEYS.map((key) => [key, PRIVATE_FIELDS[key]]));

const readBox = (box) => {
  try {
    return JSON.parse(decrypt(box) || '{}');
  } catch {
    return {};
  }
};
const last4 = (value) => (value ? `•••• ${String(value).slice(-4)}` : null);
const maskPrivate = (values) => ({ ...values, account_number: last4(values.account_number), pan: last4(values.pan), aadhaar: last4(values.aadhaar), pf_number: last4(values.pf_number), esic_number: last4(values.esic_number), uan: last4(values.uan), voter_id: last4(values.voter_id), passport: last4(values.passport), disability: values.disability ? 'Noted' : null });
const upper = (values) => ({ ...values, ...(values.ifsc ? { ifsc: values.ifsc.toUpperCase() } : {}), ...(values.pan ? { pan: values.pan.toUpperCase() } : {}) });

const PROFILE_FIELDS = {
  manager_id: f.int({ min: 1, nullable: true }),
  work_mode: f.oneOf(WORK_MODES),
  punch_radius_m: f.int({ min: 10, max: 5000, nullable: true }),
  permanent_address: f.string({ max: 500, nullable: true }),
  bio: f.string({ max: 500, nullable: true }),
  emergency_name: f.string({ max: 120, nullable: true }),
  emergency_phone: f.string({ max: 20, nullable: true, pattern: /^[0-9+\-\s()]{7,20}$/, message: 'Please enter a valid emergency number' }),
};

async function list(user, query) {
  const status = String(query.status || 'ACTIVE').toUpperCase();
  const where = {
    AND: [staffWhere(user, query), ...(status === 'ACTIVE' ? [{ status: ACTIVE }] : status === 'INACTIVE' ? [{ NOT: { status: ACTIVE } }] : []), ...(query.account === 'yes' ? [{ userId: { not: null } }] : query.account === 'no' ? [{ userId: null }] : [])],
  };
  const paging = parsePage(query);
  const sort = SORTS[query.sort] || 'firstName';
  const [rows, total] = await Promise.all([
    crm.crmEmployee.findMany({
      where, orderBy: [{ [sort]: query.order === 'desc' ? 'desc' : 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take,
      include: { branch: true, user: { select: { id: true, username: true, active: true, lastLoginAt: true } }, hrProfile: { select: { work_mode: true, avatar_file_id: true, manager_id: true } } },
    }),
    crm.crmEmployee.count({ where }),
  ]);
  return { items: rows.map(present), ...pageMeta(paging, total) };
}

/** What a list or a detail page shows. The salary is only in the payroll pages. */
function present(e) {
  const { salary, salaryRestricted, ...employee } = employees.toEmployee(e, false);
  return {
    ...employee,
    designation: e.designation || '',
    account: e.user ? { id: e.user.id, username: e.user.username, active: Boolean(e.user.active), last_login_at: e.user.lastLoginAt } : null,
    work_mode: e.hrProfile?.work_mode || 'OFFICE',
    avatar_file_id: e.hrProfile?.avatar_file_id || null,
    manager_id: e.hrProfile?.manager_id || null,
  };
}

const DETAIL = { user: { select: { id: true, username: true, active: true, lastLoginAt: true } }, hrProfile: true, hrSalary: true, hrFeatureAccess: true, hrShiftAssignments: { include: { shift: true }, orderBy: { from_day: 'desc' }, take: 10 } };

async function detail(user, id, { withPay }) {
  const employee = await findStaff(user, id, { include: DETAIL });
  const profile = employee.hrProfile;
  const manager = profile?.manager_id ? await crm.crmEmployee.findUnique({ where: { id: profile.manager_id }, include: { branch: true } }) : null;
  const secrets = readBox(profile?.private_box);
  return {
    ...present(employee),
    manager: toPerson(manager),
    punch_radius_m: profile?.punch_radius_m ?? null,
    permanent_address: profile?.permanent_address || '',
    bio: profile?.bio || '',
    emergency_name: profile?.emergency_name || '',
    emergency_phone: profile?.emergency_phone || '',
    private: withPay ? secrets : maskPrivate(secrets),
    salary_structure: withPay ? structureOf(employee) : null,
    shifts: employee.hrShiftAssignments.map(({ id: assignment, from_day, to_day, shift }) => ({ id: assignment, from_day, to_day, shift })),
    features: featuresOf(employee.hrFeatureAccess),
  };
}

/** Without a structure of its own the salary on the employee record is the basic pay. */
const structureOf = (employee) => {
  const row = employee.hrSalary || { basic: employee.salary || 0, hra: 0, medical: 0, travel: 0, special: 0, incentive: 0, bonus: 0, pf_enabled: false, pf_rate: 12, esic_enabled: false, esic_rate: 0.75, professional_tax: 0, tds: 0, overtime_rate: null, overtime_multiplier: 1, advance_limit: 0 };
  return { ...row, employee_id: employee.id, gross: grossOf(row), saved: Boolean(employee.hrSalary) };
};

const PASSWORD = { password: f.password({ required: true }) };

async function create(user, body) {
  const input = await employees.readEmployee(body);
  input.branchId = await readBranch(user, input.branchId ?? branchOf(user));
  const employee = await employees.createEmployee({ ...body, branchId: input.branchId });
  return present(employee);
}

async function update(user, id, body) {
  const employee = await findStaff(user, id);
  const { salary, ...rest } = body || {};
  if (rest.branchId) await readBranch(user, rest.branchId);
  else if (branchOf(user)) delete rest.branchId;
  const { updated } = await employees.updateEmployee(employee.id, rest);
  if (String(updated.status).toLowerCase() !== 'active' && employee.userId) await setAccountActive(employee.userId, false);
  return present(updated);
}

async function saveProfile(user, id, body, { withPay }) {
  const employee = await findStaff(user, id, { include: { hrProfile: true } });
  const input = parseFields(body, PROFILE_FIELDS, { partial: true });
  if (input.manager_id) {
    if (input.manager_id === employee.id) throw badRequest('A person cannot be their own manager.');
    await findStaff({ roleName: SUPER_ADMIN }, input.manager_id);
  }
  // Pay details can only be changed by those who may edit the payroll.
  if (withPay && body?.private) {
    const secrets = upper(parseFields(body.private, PRIVATE_FIELDS, { partial: true }));
    input.private_box = encrypt(JSON.stringify({ ...readBox(employee.hrProfile?.private_box), ...secrets }));
  }
  await crm.hrProfile.upsert({ where: { employee_id: employee.id }, create: { employee_id: employee.id, ...input }, update: input });
  return employee;
}

// Accounts ------------------------------------------------------------------------------------

async function setAccountActive(userId, active) {
  await crmTransaction(async (tx) => {
    await tx.crmUser.update({ where: { id: userId }, data: { active: active ? 1 : 0 } });
    if (!active) await tx.crmSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}

/**
 * Gives an employee a sign-in for the app. The account gets the role "Employee", which has no
 * rights in the CRM. Other roles are given on the users page by those who may do that.
 */
async function createAccount(user, id, body) {
  const employee = await findStaff(user, id);
  if (employee.userId) throw conflict('This employee already has an account.');
  if (String(employee.status).toLowerCase() !== 'active') throw badRequest('Activate the employee first.');
  const { username, email, password } = parseFields({ ...body, username: body?.username || employee.employeeCode, email: body?.email || employee.email }, {
    username: f.string({ required: true, max: 60, pattern: /^[\w.@+-]+$/, message: 'The username can have letters, digits, dots and dashes.' }),
    email: f.email({ required: true, message: 'An email address is needed for the account.' }),
    ...PASSWORD,
  });
  const passwordHash = await bcrypt.hash(password, 10);
  return crmTransaction(async (tx) => {
    const role = await tx.crmRole.findUnique({ where: { name: 'Employee' } });
    if (!role) throw conflict('The role "Employee" is missing. Please run the database migrations.');
    const account = await tx.crmUser.create({
      data: { username: username.toLowerCase(), name: nameOf(employee), email, passwordHash, roleId: role.id, branchId: employee.branchId, warehouseAccess: [] },
    });
    const { count } = await tx.crmEmployee.updateMany({ where: { id: employee.id, userId: null }, data: { userId: account.id } });
    if (!count) throw conflict('This employee already has an account.');
    return { id: account.id, username: account.username, active: true, last_login_at: null };
  });
}

/** Connects an account that already exists, for example that of a store manager. */
async function linkAccount(user, id, body) {
  const employee = await findStaff(user, id);
  if (employee.userId) throw conflict('This employee already has an account.');
  const { user_id: userId } = parseFields(body, { user_id: f.int({ required: true, min: 1 }) });
  const account = await crm.crmUser.findUnique({ where: { id: userId }, include: { employee: true } });
  if (!account || (branchOf(user) && account.branchId !== branchOf(user))) throw notFound('Account not found');
  if (account.employee) throw conflict('This account belongs to another employee.');
  await crm.crmEmployee.update({ where: { id: employee.id }, data: { userId } });
  return { id: account.id, username: account.username, active: Boolean(account.active), last_login_at: account.lastLoginAt };
}

/** HR can only reset accounts of employees. Those of CRM staff stay with the users page. */
async function findEmployeeAccount(user, id) {
  const employee = await findStaff(user, id, { include: { user: { include: { role: true } } } });
  if (!employee.user) throw notFound('This employee has no account yet.');
  if (employee.user.role.name !== 'Employee' && user.roleName !== SUPER_ADMIN) throw badRequest('This account has CRM rights. A Super Admin manages it on the users page.');
  return employee;
}

async function resetPassword(user, id, body) {
  const employee = await findEmployeeAccount(user, id);
  const { password } = parseFields(body, PASSWORD);
  const passwordHash = await bcrypt.hash(password, 10);
  await crmTransaction(async (tx) => {
    await tx.crmUser.update({ where: { id: employee.userId }, data: { passwordHash } });
    await tx.crmSession.updateMany({ where: { userId: employee.userId, revokedAt: null }, data: { revokedAt: new Date() } });
  });
  return employee;
}

async function changeAccountStatus(user, id, body) {
  const employee = await findEmployeeAccount(user, id);
  const { active } = parseFields(body, { active: f.bool({ required: true }) });
  await setAccountActive(employee.userId, active);
  return { employee, active };
}

/** Tells HR that somebody cannot sign in, at most once in six hours. */
async function askForPassword(identifier) {
  const same = { equals: identifier, mode: 'insensitive' };
  const employee = await crm.crmEmployee.findFirst({ where: { ...STAFF, status: ACTIVE, userId: { not: null }, OR: [{ employeeCode: same }, { email: same }, { mobileNumber: identifier }, { user: { username: same } }] } });
  if (!employee) return;
  const title = `${nameOf(employee)} (${employee.employeeCode}) needs a new password`;
  if (await crm.crmNotification.findFirst({ where: { title, createdAt: { gte: new Date(Date.now() - 6 * 3600000) } }, select: { id: true } })) return;
  await notifyHr('staff', { title, message: 'Please check that it is really them, then set a new password on their page.', branchId: employee.branchId });
}

// Feature access ------------------------------------------------------------------------------

/** Everything is open unless HR closed it. A period limits when a closed feature is open again. */
function featuresOf(rows = [], today = dayOf(Date.now())) {
  const saved = new Map(rows.map((row) => [row.feature, row]));
  return FEATURES.map((feature) => {
    const row = saved.get(feature);
    const inPeriod = Boolean(row?.from_day && row?.to_day && row.from_day <= today && today <= row.to_day);
    return { feature, enabled: !row || row.enabled || inPeriod, always: !row || row.enabled, from_day: row?.from_day ?? null, to_day: row?.to_day ?? null };
  });
}

async function saveFeatures(user, id, body) {
  const employee = await findStaff(user, id);
  const wanted = body?.features;
  if (!wanted || typeof wanted !== 'object' || Array.isArray(wanted)) throw badRequest('Send the features as { name: true or false }.');
  const changes = Object.entries(wanted).filter(([feature, on]) => FEATURES.includes(feature) && typeof on === 'boolean');
  await crm.$transaction(changes.map(([feature, enabled]) =>
    crm.hrFeatureAccess.upsert({
      where: { employee_id_feature: { employee_id: employee.id, feature } }, create: { employee_id: employee.id, feature, enabled }, update: { enabled, from_day: null, to_day: null },
    })));
  return featuresOf(await crm.hrFeatureAccess.findMany({ where: { employee_id: employee.id } }));
}

// Departments and designations ------------------------------------------------------------------

const MASTERS = { departments: { model: 'hrDepartment', column: 'department', label: 'Department' }, designations: { model: 'hrDesignation', column: 'designation', label: 'Designation' } };
const MASTER_FIELDS = { name: f.string({ required: true, max: 100 }), description: f.string({ max: 300, nullable: true }), active: f.bool() };

async function listMasters(kind) {
  const { model, column } = MASTERS[kind];
  const [rows, counts] = await Promise.all([
    crm[model].findMany({ orderBy: { name: 'asc' } }),
    crm.crmEmployee.groupBy({ by: [column], where: { source: 'HOPKID_CRM', status: ACTIVE }, _count: { _all: true } }),
  ]);
  const byName = new Map(counts.map((c) => [c[column], c._count._all]));
  const known = new Set(rows.map((row) => row.name));
  return {
    items: rows.map((row) => ({ ...row, employee_count: byName.get(row.name) || 0 })),
    // Names that are on employees and were never added to the list.
    unlisted: [...byName].filter(([name]) => name && !known.has(name)).map(([name, count]) => ({ name, employee_count: count })),
  };
}

async function saveMaster(kind, id, body) {
  const { model, column, label } = MASTERS[kind];
  const input = parseFields(body, MASTER_FIELDS, { partial: Boolean(id) });
  if (!id) return crm[model].create({ data: input });
  const row = await crm[model].findUnique({ where: { id: idOf(id) } });
  if (!row) throw notFound(`${label} not found`);
  return crmTransaction(async (tx) => {
    if (input.name && input.name !== row.name) await tx.crmEmployee.updateMany({ where: { [column]: row.name }, data: { [column]: input.name } });
    return tx[model].update({ where: { id: row.id }, data: input });
  });
}

async function deleteMaster(kind, id) {
  const { model, column, label } = MASTERS[kind];
  const row = await crm[model].findUnique({ where: { id: idOf(id) } });
  if (!row) throw notFound(`${label} not found`);
  const used = await crm.crmEmployee.count({ where: { [column]: row.name } });
  if (used) throw conflict(`${used} employee${used === 1 ? ' has' : 's have'} this ${label.toLowerCase()}. Move them first or make it inactive.`);
  await crm[model].delete({ where: { id: row.id } });
  return row;
}

/** Everything the forms of the panel need to choose from, in one request. */
async function options(user) {
  const own = branchOf(user);
  const [branches, departments, designations, shifts] = await Promise.all([
    crm.crmBranch.findMany({ where: { active: 1, ...(own ? { id: own } : {}) }, select: { id: true, name: true, code: true, city: true, latitude: true, longitude: true }, orderBy: { name: 'asc' } }),
    crm.hrDepartment.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    crm.hrDesignation.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    crm.hrShift.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),
  ]);
  return { branches, departments, designations, shifts, features: FEATURES, work_modes: WORK_MODES };
}

/** A short list for pickers. */
async function lookup(user, query) {
  const rows = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(user, query), { status: ACTIVE }] }, include: { branch: true }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }], take: 30 });
  return rows.map(toPerson);
}

module.exports = {
  FEATURES, BANK_FIELDS, BANK_KEYS, PROFILE_FIELDS, readBox, maskPrivate, upper, structureOf, featuresOf, present,
  askForPassword, list, detail, create, update, saveProfile, createAccount, linkAccount, resetPassword, changeAccountStatus, saveFeatures, listFeatures, listMasters, saveMaster, deleteMaster, options, lookup,
};
