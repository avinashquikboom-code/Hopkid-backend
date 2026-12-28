/**
 * Who may see whom. HR staff with a branch only reach the people of that branch; without one, or as
 * a Super Admin, they reach everybody. Employees reach only their own data, through /crm/hr/me.
 */
const { crm } = require('../../../database');
const { badRequest, forbidden, notFound } = require('../../../common/http/errors');
const { idOf } = require('../../../common/validators/fields');
const { SUPER_ADMIN, requireCrmPermission, recordCrmAudit } = require('../../crm/middleware/crmAuth');
const { searchIn } = require('../../crm/shared/records');

/** Rows of the old HR import and the hidden super admin are not staff. */
const STAFF = { source: 'HOPKID_CRM', NOT: { employeeCode: { startsWith: 'SUPERADMIN', mode: 'insensitive' } } };
const ACTIVE = { equals: 'active', mode: 'insensitive' };
const PERSON = { id: true, employeeCode: true, firstName: true, lastName: true, designation: true, department: true, branchId: true, status: true, branch: { select: { name: true } } };

const nameOf = (e) => `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.employeeCode;
const toPerson = (e) => e && { id: e.id, code: e.employeeCode, name: nameOf(e), designation: e.designation, department: e.department || '', branch_id: e.branchId, branch_name: e.branch?.name || '' };
/** A row with its employee as { ...row, employee: { id, name, ... } }. */
const withPerson = ({ employee, ...row }) => ({ ...row, employee: toPerson(employee) });

const branchOf = (user) => (user.roleName === SUPER_ADMIN ? null : user.branchId || null);

/** The where of the employees that a member of staff may see, narrowed by the filters of a list. */
function staffWhere(user, { branch_id: branch, department, designation, employee_id: employee, search } = {}) {
  const own = branchOf(user);
  const wanted = Number(branch) > 0 ? Number(branch) : null;
  if (own && wanted && wanted !== own) throw forbidden('You can only see the staff of your own store.');
  const words = String(search || '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  return {
    ...STAFF,
    ...(own || wanted ? { branchId: own || wanted } : {}),
    ...(department ? { department: String(department) } : {}),
    ...(designation ? { designation: String(designation) } : {}),
    ...(employee ? { id: idOf(employee, 'employee') } : {}),
    ...(words.length ? { AND: words.map((word) => searchIn(word, 'firstName', 'lastName', 'employeeCode', 'mobileNumber', 'designation')) } : {}),
  };
}

async function findStaff(user, id, { include, tx = crm } = {}) {
  const employee = await tx.crmEmployee.findFirst({ where: { AND: [staffWhere(user), { id: idOf(id, 'employee') }] }, include: { branch: true, ...include } });
  if (!employee) throw notFound('Employee not found');
  return employee;
}

/** Puts the employee behind the signed-in account into req.employee. */
const requireEmployee = async (req, _res, next) => {
  try {
    const employee = await crm.crmEmployee.findFirst({ where: { userId: req.crmUser.id }, include: { branch: true, hrProfile: true } });
    if (!employee) throw forbidden('This account is not linked to an employee. Please ask HR to link it.', { code: 'NOT_AN_EMPLOYEE' });
    if (String(employee.status).toLowerCase() !== 'active') throw forbidden('Your employee record is inactive. Please contact HR.');
    req.employee = employee;
    next();
  } catch (err) {
    next(err);
  }
};

const can = (area, action = 'canView') => requireCrmPermission(`hr_${area}`, action);
const audit = (req, action, entityType, entityId, description, values = {}) => recordCrmAudit({ req, action, module: 'HR', entityType, entityId, description, ...values });

/** A branch that exists and that this member of staff may use. */
async function readBranch(user, id) {
  if (!id) return null;
  if (branchOf(user) && branchOf(user) !== Number(id)) throw forbidden('You can only use your own store.');
  if (!(await crm.crmBranch.findUnique({ where: { id: Number(id) }, select: { id: true } }))) throw badRequest('This store does not exist.');
  return Number(id);
}

/** Answers 404 when the row that should be changed or deleted does not exist. */
const orMissing = (promise, name) =>
  promise.catch((err) => {
    throw err.code === 'P2025' ? notFound(`${name} not found`) : err;
  });

module.exports = { orMissing, STAFF, ACTIVE, PERSON, nameOf, toPerson, withPerson, branchOf, staffWhere, findStaff, requireEmployee, can, audit, readBranch };
