/** Who somebody is, in the words of the old app. */
const bcrypt = require('bcryptjs');
const { crm, crmTransaction } = require('../../database');
const { badRequest, conflict, forbidden, unauthorized } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const auth = require('../crm/auth/auth.service');
const { hasCrmPermission, recordCrmAudit } = require('../crm/middleware/crmAuth');
const { STAFF, nameOf } = require('../hr/shared/access');
const { dayOf } = require('../hr/shared/day');
const { notifyHr } = require('../hr/shared/notify');
const { getSettings } = require('../hr/shared/settings');
const { featuresOfEmployee } = require('../hr/me/me.service');
const { structureOf } = require('../hr/staff/staff.service');
const { shiftFor } = require('../hr/attendance/attendance.service');
const { isHr, roleOf, iso, fileUrl } = require('./shared');

// Permissions -----------------------------------------------------------------------------------

/** The names the old app has for the parts that HR can close. The first one is the part itself. */
const KEYS = {
  attendance: ['canViewAttendance', 'canPunchInOut', 'canPunchHalfDay', 'canTakeBreaks', 'canViewBreakHistory', 'canRequestAttendanceCorrection', 'canViewGeofence'],
  leave: ['canViewLeaveBalance', 'canViewLeaveHistory', 'canApplyLeave', 'canCancelLeave'],
  shifts: ['canViewShift', 'canRequestShiftChange', 'canCancelShiftRequest', 'canViewShiftGuidelines'],
  tasks: ['canViewTasks', 'canCompleteTask'],
  overtime: ['canViewOvertime'],
  remote_work: ['canViewRemoteWorkStatus', 'canApplyRemoteWork', 'canCancelRemoteRequest'],
  payroll: ['canViewSalary', 'canDownloadSalaryPDF', 'canViewPayroll'],
  wallet: ['canViewWallet', 'canRequestSalaryAdvance', 'canRequestBankDetailsEdit'],
  expenses: ['canViewExpenses', 'canSubmitExpenseClaim', 'canCancelExpenseClaim'],
  commission: ['canViewCommission', 'canLogSale'],
  rkd: ['canViewRkd'],
  documents: ['canViewDocuments'],
};
const ALWAYS = ['canViewHolidays', 'canViewProfile', 'canEditAvatar', 'canChangePassword', 'canViewNotifications'];
/** Other names that the screens send when they ask for access. */
const NAMES = { dashboard: 'attendance', shift: 'shifts', salary: 'payroll', sales: 'commission', expense: 'expenses', task: 'tasks', document: 'documents', remote: 'remote_work' };

/** attendance from "canViewAttendance", "Attendance Reports" or "attendance". */
function featureFrom(...names) {
  for (const name of names.filter(Boolean).map(String)) {
    const key = Object.keys(KEYS).find((feature) => KEYS[feature].includes(name));
    if (key) return key;
    const words = name.trim().toLowerCase().replace(/^(can)?view_?/, '').replace(/[\s-]+/g, '_');
    const found = Object.keys(KEYS).find((feature) => words.includes(feature)) || NAMES[Object.keys(NAMES).find((word) => words.includes(word))];
    if (found) return found;
  }
  return null;
}

async function permissionsOf(user, employee) {
  const features = employee ? await featuresOfEmployee(employee.id) : Object.keys(KEYS).map((feature) => ({ feature, enabled: true }));
  const may = (area, action = 'canView') => hasCrmPermission(user, `hr_${area}`, action);
  return {
    ...Object.fromEntries(features.flatMap(({ feature, enabled }) => KEYS[feature].map((key) => [key, enabled]))),
    ...Object.fromEntries(ALWAYS.map((key) => [key, true])),
    ...(isHr(user) ? { canViewPayroll: may('payroll') } : {}),
    canApproveLeave: may('leave', 'canEdit'), canApproveExpense: may('payroll', 'canEdit'), canManageEmployees: may('staff', 'canEdit'), canManageStore: may('staff', 'canEdit'),
    canViewReports: may('attendance'), canViewStoreReports: may('commission'), canViewStoreDashboard: may('attendance'),
  };
}

// Profile ---------------------------------------------------------------------------------------

const WITH_ALL = { branch: true, hrProfile: true, hrSalary: true };
const employeeOf = (userId) => crm.crmEmployee.findUnique({ where: { userId }, include: WITH_ALL });
const shiftTypeOf = (start) => (start < '12:00' ? 'MORNING' : start < '18:00' ? 'EVENING' : 'NIGHT');
const number = (text) => (Number.isFinite(Number(text)) && text ? Number(text) : null);

const officeOf = (employee, settings) => {
  const { branch } = employee;
  return branch && {
    id: branch.id, name: branch.name, address: branch.address || '', latitude: number(branch.latitude), longitude: number(branch.longitude),
    maxRadius: employee.hrProfile?.punch_radius_m || settings.attendance.store_radius?.[branch.id] || settings.attendance.punch_radius_m,
  };
};
const salaryOf = (employee) => {
  const s = structureOf(employee);
  return {
    basicSalary: s.basic, grossSalary: s.gross, monthlySalary: s.gross, hra: s.hra, medicalAllowance: s.medical, travelAllowance: s.travel, specialAllowance: s.special, incentive: s.incentive, bonus: s.bonus,
    salaryAdvanceLimit: s.advance_limit, pfEnabled: s.pf_enabled, esicEnabled: s.esic_enabled,
  };
};

/** The user of the old app: an account, its profile and its employee record. */
async function presentUser(req, user) {
  const employee = await employeeOf(user.id);
  const [settings, permissions, department] = await Promise.all([
    getSettings(), permissionsOf(user, employee), employee?.department ? crm.hrDepartment.findUnique({ where: { name: employee.department }, select: { id: true } }) : null,
  ]);
  const shift = employee && (await shiftFor(crm, employee.id, dayOf(Date.now()), settings));
  const profile = employee?.hrProfile;
  const avatarUrl = fileUrl(req, profile?.avatar_file_id);
  return {
    id: user.id, email: user.email, role: roleOf(user, employee),
    profile: {
      id: user.id, fullName: employee ? nameOf(employee) : user.name, email: employee?.email || user.email, phone: employee?.mobileNumber || '', avatarUrl, avatar: avatarUrl, timezone: 'Asia/Kolkata', timezoneLabel: '(GMT+5:30) Mumbai, New Delhi',
      bio: profile?.bio ?? null, currentAddress: employee?.address || null, permanentAddress: profile?.permanent_address || null,
    },
    employee: employee && {
      id: employee.id, employeeCode: employee.employeeCode, firstName: employee.firstName, lastName: employee.lastName, designation: employee.designation, status: employee.status, mobileNumber: employee.mobileNumber,
      department: employee.department ? { id: department?.id ?? null, name: employee.department } : null, departmentId: department?.id ?? null, shiftTypeId: shiftTypeOf(shift.start_time), workModeId: profile?.work_mode || 'OFFICE',
      branchName: employee.branch?.name ?? null, storeId: employee.branchId ? String(employee.branchId) : null, storeName: employee.branch?.name ?? null, officeId: employee.branchId, officeName: employee.branch?.name ?? null,
      salary: salaryOf(employee).grossSalary, salaryStructure: salaryOf(employee), commissionPercentage: employee.commissionPercentage,
      joiningDate: iso(employee.joiningDate), dateOfJoining: iso(employee.joiningDate), office: officeOf(employee, settings),
    },
    permissions,
  };
}

// Sign-in ---------------------------------------------------------------------------------------

const digitsOf = (value) => String(value ?? '').replace(/\D/g, '').slice(-10);

/** The only active person with this phone number. A number that two people share names nobody. */
async function byPhone(value) {
  const digits = digitsOf(value);
  if (digits.length < 10) return null;
  // Numbers are written in many ways, so the last digits choose, and the whole number decides.
  const rows = await crm.$queryRaw`SELECT id FROM "CrmEmployee" WHERE right(regexp_replace(COALESCE("mobileNumber", ''), '[^0-9]', '', 'g'), 10) = ${digits} AND source = 'HOPKID_CRM' AND lower(status) = 'active' LIMIT 2`;
  return rows.length === 1 ? crm.crmEmployee.findFirst({ where: { ...STAFF, id: rows[0].id }, include: { user: true } }) : null;
}

/** People sign in with their phone number, employee code, email address or username. */
async function usernameOf(identifier) {
  const text = String(identifier).trim();
  if (text.includes('@')) return text;
  const employee = (await crm.crmEmployee.findFirst({ where: { ...STAFF, employeeCode: { equals: text, mode: 'insensitive' } }, include: { user: true } })) || (/^[+\d\s()-]+$/.test(text) ? await byPhone(text) : null);
  if (employee && !employee.user) throw unauthorized('Account not registered yet. Please register first using your mobile number and employee code.', { code: 'ACCOUNT_NOT_REGISTERED' });
  return employee?.user.username || text;
}

async function login(req, { hr = false } = {}) {
  const { body = {} } = req;
  const identifier = body.mobileNo || body.mobileNumber || body.identifier || body.email;
  if (!identifier || !body.password) throw badRequest('Mobile number/Email/Employee ID and password are required.', { code: 'MISSING_CREDENTIALS' });
  const username = await usernameOf(identifier);
  const before = await crm.crmUser.findFirst({ where: { username: { equals: username, mode: 'insensitive' } }, select: { lastLoginAt: true } });
  const result = await auth.login({ ...pick(req), body: { identifier: username, password: body.password, deviceName: 'HRM app' } }).catch((err) => {
    if (err.statusCode === 401) throw unauthorized('Invalid mobile number/email or password.', { code: 'INVALID_CREDENTIALS' });
    // An account that never signed in was made on the phone and waits for HR.
    if (err.statusCode === 403 && before && !before.lastLoginAt) throw forbidden('HR has not opened your account yet. Please try again later.', { code: 'ACCOUNT_PENDING' });
    if (err.statusCode === 403) throw forbidden('Your employee account is inactive. Please contact your administrator.', { code: 'ACCOUNT_INACTIVE' });
    throw err;
  });
  const refuse = async (message, code) => {
    await auth.logout({ ...pick(req), body: {} }, result.token);
    throw forbidden(message, { code });
  };
  const user = await presentUser(req, result.user);
  if (hr && !isHr(result.user)) return refuse('Access denied. This sign-in is for HR.', 'ROLE_MISMATCH');
  if (!hr && !isHr(result.user)) {
    if (!user.employee) return refuse('Access denied. Your role cannot access the mobile application.', 'MOBILE_ACCESS_DENIED');
    if (String(user.employee.status).toLowerCase() !== 'active') return refuse('Your employee account is inactive. Please contact your administrator.', 'ACCOUNT_INACTIVE');
    if (!user.employee.storeId) return refuse('Your office or branch has not been allotted yet. Please contact your HR administrator.', 'OFFICE_NOT_ALLOTTED');
  }
  return { token: result.token, refreshToken: result.refreshToken, user, permissions: user.permissions };
}
/** What the sign-in service reads of a request, besides the body. */
const pick = (req) => ({ headers: req.headers, ip: req.ip, socket: req.socket, requestId: req.requestId, method: req.method, originalUrl: req.originalUrl });

async function refresh(req) {
  const refreshToken = req.body?.refreshToken || req.body?.token;
  if (!refreshToken) throw badRequest('Refresh token is required', { code: 'MISSING_REFRESH_TOKEN' });
  return auth.refresh({ ...pick(req), body: { refreshToken } });
}

/** Changes the password of the account and signs it out on every other phone. */
async function changePassword(req) {
  const { currentPassword, newPassword } = parseFields(req.body, { currentPassword: f.string({ required: true, max: 200 }), newPassword: f.password({ required: true }) });
  const user = await crm.crmUser.findUnique({ where: { id: req.crmUser.id } });
  if (!(await bcrypt.compare(String(req.body.currentPassword ?? currentPassword), user.passwordHash))) throw badRequest('Current password is incorrect.');
  const passwordHash = await bcrypt.hash(newPassword, 12);
  await crmTransaction(async (tx) => {
    await tx.crmUser.update({ where: { id: user.id }, data: { passwordHash } });
    await tx.crmSession.updateMany({ where: { userId: user.id, revokedAt: null, id: { not: req.crmUser.sessionId } }, data: { revokedAt: new Date() } });
  });
  await recordCrmAudit({ req, actor: req.crmUser, action: 'PASSWORD_CHANGED', module: 'Authentication', entityType: 'CrmUser', entityId: user.id, description: `${user.name} changed their password in the app` });
}

// Registration ----------------------------------------------------------------------------------

async function newcomer(mobile) {
  if (digitsOf(mobile).length < 10) throw badRequest('Please enter a valid 10-digit mobile number.', { code: 'INVALID_MOBILE' });
  const employee = await byPhone(mobile);
  if (!employee) throw badRequest('This mobile number is not registered as a HopKid employee. Contact HR.', { code: 'NOT_HOPKID_EMPLOYEE' });
  if (employee.userId) throw badRequest('Account exists, please login.', { code: 'ALREADY_REGISTERED' });
  return employee;
}
const plainCode = (code) => String(code).trim().toUpperCase().replace(/^EMP/, '').replace(/^0+/, '');

/**
 * Makes an account that HR has to open. A phone number and an employee code are no secrets, and behind
 * the account are a salary and bank details, so they do not open it by themselves.
 */
async function register(body) {
  const mobile = body?.mobileNo || body?.mobileNumber;
  const { employeeCode, password } = parseFields(body, { employeeCode: f.string({ required: true, max: 40 }), password: f.password({ required: true }) });
  const employee = await newcomer(mobile);
  if (plainCode(employeeCode) !== plainCode(employee.employeeCode)) throw badRequest('Employee code does not match the registered mobile number.', { code: 'CODE_MISMATCH' });
  const passwordHash = await bcrypt.hash(password, 10);
  const username = employee.employeeCode.toLowerCase().replace(/[^\w.@+-]/g, '-');
  const free = async (email) => email && !(await crm.crmUser.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } }));
  const email = (await free(employee.email)) ? employee.email.toLowerCase() : `${username}@no-email.invalid`;
  await crmTransaction(async (tx) => {
    const role = await tx.crmRole.findUnique({ where: { name: 'Employee' } });
    if (!role) throw conflict('The role "Employee" is missing. Please run the database migrations.');
    const account = await tx.crmUser.create({ data: { username, name: nameOf(employee), email, passwordHash, roleId: role.id, branchId: employee.branchId, warehouseAccess: [], active: 0 } });
    const { count } = await tx.crmEmployee.updateMany({ where: { id: employee.id, userId: null }, data: { userId: account.id } });
    if (!count) throw badRequest('Account exists, please login.', { code: 'ALREADY_REGISTERED' });
  });
  await notifyHr('staff', { title: `${nameOf(employee)} (${employee.employeeCode}) asks for an account`, message: 'Please check that it is really them, then open the account on their page.', branchId: employee.branchId });
  return employee;
}

module.exports = { KEYS, featureFrom, permissionsOf, presentUser, employeeOf, officeOf, login, refresh, changePassword, newcomer, register };
