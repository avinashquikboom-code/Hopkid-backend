const express = require('express');
const { handle } = require('../../../common/http/respond');
const { ApiError, badRequest } = require('../../../common/http/errors');
const { SUPER_ADMIN, authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const employees = require('./employees.service');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('masters', action);

const canViewSalary = ({ roleName, permissions }) => roleName === SUPER_ADMIN || Boolean(permissions.masters?.canEdit) || Boolean(permissions.user_management?.canView);
const present = (req, employee) => employees.toEmployee(employee, canViewSalary(req.crmUser));

const logged = ({ name, designation, phone, commissionPercentage, branchId, status }) => ({ name, designation, phone, commissionPercentage, branchId, status });
const audit = (req, action, description, values = {}) => recordCrmAudit({ req, action, module: 'Employees', entityType: 'Employee', ...values, description });

/** Failed changes are written to the activity log as well. */
const change = (action, work) => handle(async (req, res) => {
  try {
    return await work(req, res);
  } catch (err) {
    await audit(req, action, `Failed to ${action.toLowerCase()} employee: ${err.statusCode ? err.message : 'server error'}`, { entityId: req.params.id, status: 'FAILURE' });
    throw err;
  }
});

router.get('/stats', can('canView'), handle(async (_req, res) => {
  const stats = await employees.stats();
  return res.json({ success: true, data: stats, ...stats });
}));
router.get('/next-code', can('canView'), handle(async (_req, res) => {
  const nextCode = await employees.previewNextEmployeeCode();
  return res.json({ success: true, nextCode, employeeCode: nextCode, data: { nextCode, employeeCode: nextCode } });
}));
router.get('/', can('canView'), handle(async (req, res) => {
  const data = await employees.listEmployees(req.query, canViewSalary(req.crmUser));
  return res.json({ success: true, data, ...data });
}));
router.get('/:id', can('canView'), handle(async (req, res) => {
  const employee = present(req, await employees.findEmployee(req.params.id));
  return res.json({ success: true, data: employee, employee });
}));

router.post('/', can('canCreate'), change('CREATE', async (req, res) => {
  const employee = present(req, await employees.createEmployee(req.body));
  await audit(req, 'CREATE', `Created employee ${employee.name} (${employee.employeeCode})`, { entityId: employee.id, newValues: logged(employee) });
  return res.status(201).json({ success: true, message: 'Employee created successfully', data: employee, employee });
}));

const save = async (req, res, body, verb = 'Updated') => {
  const { existing, updated } = await employees.updateEmployee(req.params.id, body);
  const employee = present(req, updated);
  await audit(req, 'UPDATE', `${verb} employee ${employee.name} (${employee.employeeCode})`, { entityId: employee.id, oldValues: logged(present(req, existing)), newValues: logged(employee) });
  return res.json({ success: true, message: `Employee ${verb.toLowerCase()} successfully`, data: employee, employee });
};
const update = change('UPDATE', (req, res) => save(req, res, req.body));
router.put('/:id', can('canEdit'), update);
router.patch('/:id', can('canEdit'), update);
router.patch('/:id/status', can('canEdit'), change('UPDATE', async (req, res) => {
  const status = String(req.body?.status || '').trim().toLowerCase();
  if (!['active', 'inactive'].includes(status)) throw badRequest('Status must be ACTIVE or INACTIVE');
  return save(req, res, { status }, status === 'active' ? 'Activated' : 'Deactivated');
}));

router.delete('/:id', () => {
  throw new ApiError(405, 'Employees cannot be permanently deleted. Use PATCH /api/v1/crm/employees/:id/status to deactivate.');
});

module.exports = router;
