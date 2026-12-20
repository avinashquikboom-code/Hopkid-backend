const express = require('express');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const {
  listHrmEmployees,
  getHrmEmployeeById,
  createHrmEmployee,
  updateHrmEmployee,
  setHrmEmployeeStatus,
} = require('../integrations/hrmEmployees.service');

const router = express.Router();
router.use(authenticateCrm);

const canViewSalary = (crmUser) =>
  crmUser?.roleName === 'Super Admin' ||
  Boolean(crmUser?.permissions?.masters?.canEdit) ||
  Boolean(crmUser?.permissions?.user_management?.canView);

router.get('/', requireCrmPermission('masters', 'canView'), async (req, res, next) => {
  try {
    const data = await listHrmEmployees({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      status: req.query.status,
      branchId: req.query.branchId,
      designation: req.query.designation,
      sortBy: req.query.sortBy,
      sortOrder: req.query.sortOrder,
      includeSalary: canViewSalary(req.crmUser),
    });
    return res.json({ success: true, data, ...data });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', requireCrmPermission('masters', 'canView'), async (req, res, next) => {
  try {
    const employee = await getHrmEmployeeById(req.params.id, { includeSalary: canViewSalary(req.crmUser) });
    if (!employee) return res.status(404).json({ success: false, error: 'Employee not found' });
    return res.json({ success: true, data: employee, employee });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireCrmPermission('masters', 'canCreate'), async (req, res, next) => {
  try {
    const employee = await createHrmEmployee(req.body || {}, { includeSalary: canViewSalary(req.crmUser) });
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'CREATE', module: 'Employees', entityType: 'Employee', entityId: employee.id,
      description: `Created HRM employee ${employee.name} (${employee.employeeCode})`,
      newValues: { employeeCode: employee.employeeCode, name: employee.name, designation: employee.designation, branchId: employee.branchId, status: employee.status },
    });
    return res.status(201).json({ success: true, data: employee, employee });
  } catch (err) {
    return next(err);
  }
});

const handleUpdate = async (req, res, next) => {
  try {
    const { existing, updated } = await updateHrmEmployee(req.params.id, req.body || {}, { includeSalary: canViewSalary(req.crmUser) });
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'UPDATE', module: 'Employees', entityType: 'Employee', entityId: updated.id,
      description: `Updated HRM employee ${updated.name} (${updated.employeeCode})`,
      oldValues: { name: existing.name, designation: existing.designation, phone: existing.phone, commissionPercentage: existing.commissionPercentage, branchId: existing.branchId, status: existing.status },
      newValues: { name: updated.name, designation: updated.designation, phone: updated.phone, commissionPercentage: updated.commissionPercentage, branchId: updated.branchId, status: updated.status },
    });
    return res.json({ success: true, data: updated, employee: updated });
  } catch (err) {
    return next(err);
  }
};

router.put('/:id', requireCrmPermission('masters', 'canEdit'), handleUpdate);
router.patch('/:id', requireCrmPermission('masters', 'canEdit'), handleUpdate);

router.patch('/:id/status', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const { existing, updated } = await setHrmEmployeeStatus(req.params.id, req.body?.status, { includeSalary: canViewSalary(req.crmUser) });
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'UPDATE', module: 'Employees', entityType: 'Employee', entityId: updated.id,
      description: `${updated.isActive ? 'Activated' : 'Deactivated'} HRM employee ${updated.name} (${updated.employeeCode})`,
      oldValues: { status: existing.status }, newValues: { status: updated.status },
    });
    return res.json({ success: true, data: updated, employee: updated });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', requireCrmPermission('masters', 'canDelete'), async (req, res, next) => {
  try {
    const { existing, updated } = await setHrmEmployeeStatus(req.params.id, 'inactive', { includeSalary: canViewSalary(req.crmUser) });
    await recordCrmAudit({
      req, actor: req.crmUser, action: 'UPDATE', module: 'Employees', entityType: 'Employee', entityId: updated.id,
      description: `Archived/deactivated HRM employee ${updated.name} (${updated.employeeCode})`,
      oldValues: { status: existing.status }, newValues: { status: updated.status },
    });
    return res.json({ success: true, data: updated, employee: updated });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
