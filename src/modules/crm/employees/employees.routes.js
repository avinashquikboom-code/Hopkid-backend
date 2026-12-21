const express = require('express');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const {
  listHrmEmployees,
  getHrmEmployeeById,
  getHrmEmployeeStats,
  createHrmEmployee,
  updateHrmEmployee,
  setHrmEmployeeStatus,
  previewNextEmployeeCode,
} = require('../integrations/hrmEmployees.service');

const router = express.Router();
router.use(authenticateCrm);

const canViewSalary = (crmUser) =>
  crmUser?.roleName === 'Super Admin' ||
  Boolean(crmUser?.permissions?.masters?.canEdit) ||
  Boolean(crmUser?.permissions?.user_management?.canView);

router.get('/stats', requireCrmPermission('masters', 'canView'), async (_req, res, next) => {
  try {
    const stats = await getHrmEmployeeStats();
    return res.json({ success: true, data: stats, ...stats });
  } catch (err) {
    return next(err);
  }
});

router.get('/next-code', requireCrmPermission('masters', 'canCreate'), async (_req, res, next) => {
  try {
    const nextCode = await previewNextEmployeeCode();
    return res.json({ success: true, nextCode, data: { nextCode } });
  } catch (err) {
    return next(err);
  }
});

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
    // Always ignore client-supplied employeeCode; generate 3-digit numeric code server-side
    const { employeeCode: _ignoredCode, code: _ignoredAlias, ...safePayload } = req.body || {};
    const employee = await createHrmEmployee(safePayload, { includeSalary: canViewSalary(req.crmUser) });
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'CREATE',
      module: 'Employees',
      entityType: 'Employee',
      entityId: employee.id,
      description: `Created employee ${employee.name} (${employee.employeeCode})`,
      newValues: {
        employeeCode: employee.employeeCode,
        name: employee.name,
        designation: employee.designation,
        branchId: employee.branchId,
        status: employee.status,
      },
      status: 'SUCCESS',
    });
    return res.status(201).json({
      success: true,
      message: 'Employee created successfully',
      data: employee,
      employee,
    });
  } catch (err) {
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'CREATE',
      module: 'Employees',
      entityType: 'Employee',
      description: `Failed to create employee: ${err?.message || 'Unknown error'}`,
      status: 'FAILURE',
    });
    return next(err);
  }
});

const handleUpdate = async (req, res, next) => {
  try {
    // Never allow changing employeeCode during update
    const { employeeCode: _ignoredCode, code: _ignoredAlias, ...safePayload } = req.body || {};
    const { existing, updated } = await updateHrmEmployee(req.params.id, safePayload, {
      includeSalary: canViewSalary(req.crmUser),
    });
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Employees',
      entityType: 'Employee',
      entityId: updated.id,
      description: `Updated employee ${updated.name} (${updated.employeeCode})`,
      oldValues: {
        name: existing.name,
        designation: existing.designation,
        phone: existing.phone,
        commissionPercentage: existing.commissionPercentage,
        branchId: existing.branchId,
        status: existing.status,
      },
      newValues: {
        name: updated.name,
        designation: updated.designation,
        phone: updated.phone,
        commissionPercentage: updated.commissionPercentage,
        branchId: updated.branchId,
        status: updated.status,
      },
      status: 'SUCCESS',
    });
    return res.json({
      success: true,
      message: 'Employee updated successfully',
      data: updated,
      employee: updated,
    });
  } catch (err) {
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Employees',
      entityType: 'Employee',
      entityId: req.params.id,
      description: `Failed to update employee: ${err?.message || 'Unknown error'}`,
      status: 'FAILURE',
    });
    return next(err);
  }
};

router.put('/:id', requireCrmPermission('masters', 'canEdit'), handleUpdate);
router.patch('/:id', requireCrmPermission('masters', 'canEdit'), handleUpdate);

router.patch('/:id/status', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const requested = String(req.body?.status || '').trim().toUpperCase();
    if (!['ACTIVE', 'INACTIVE'].includes(requested)) {
      return res.status(400).json({ success: false, error: 'Status must be ACTIVE or INACTIVE' });
    }
    const { existing, updated } = await setHrmEmployeeStatus(req.params.id, requested.toLowerCase(), {
      includeSalary: canViewSalary(req.crmUser),
    });
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Employees',
      entityType: 'Employee',
      entityId: updated.id,
      description: `${updated.isActive ? 'Activated' : 'Deactivated'} employee ${updated.name} (${updated.employeeCode})`,
      oldValues: { status: existing.status },
      newValues: { status: updated.status },
      status: 'SUCCESS',
    });
    return res.json({
      success: true,
      message: updated.isActive ? 'Employee activated successfully' : 'Employee deactivated successfully',
      data: updated,
      employee: updated,
    });
  } catch (err) {
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Employees',
      entityType: 'Employee',
      entityId: req.params.id,
      description: `Failed to update employee status: ${err?.message || 'Unknown error'}`,
      status: 'FAILURE',
    });
    return next(err);
  }
});

// Strict business rule: employees must never be permanently deleted
router.delete('/:id', (_req, res) => {
  return res.status(405).json({
    success: false,
    error: 'Employees cannot be permanently deleted. Use PATCH /api/v1/crm/employees/:id/status to deactivate.',
  });
});

module.exports = router;
