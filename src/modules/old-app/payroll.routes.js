/** Payslips, pay day by day, and the payroll figures of HR. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { forbidden, notFound } = require('../../common/http/errors');
const { idOf } = require('../../common/validators/fields');
const { money } = require('../../common/utils/documentNumber');
const { hasCrmPermission } = require('../crm/middleware/crmAuth');
const payroll = require('../hr/payroll/payroll.service');
const { PARTS } = require('../hr/payroll/payroll.calc');
const { ACTIVE, can, staffWhere } = require('../hr/shared/access');
const { MONTHS, extrasOf, presentDays, presentSlip, slipReport } = require('./payroll.service');
const { sendPdf } = require('./pdf');
const { iso, listOf, mine, monthOf, signedIn, tokenInAddress } = require('./shared');

const router = express.Router();
const fileName = (view) => `salary-slip-${view.employeeCode}-${view.year}-${String(view.month).padStart(2, '0')}`;

/** One month of the signed-in person, as far as it is known today. */
async function monthFor(req) {
  const { employee, query } = req;
  if (query.employeeId && Number(query.employeeId) !== employee.id) throw forbidden('You may only view your own salary.');
  const period = monthOf(query);
  const month = await payroll.detailOf(employee, period);
  const view = presentSlip(month, period, (await extrasOf(employee.id, [month]))(month));
  return { month, period, view };
}

router.get('/salary/slip', ...mine('payroll'), handle(async (req, res) => {
  const { period, view } = await monthFor(req);
  const slip = { ...view, month: MONTHS[period.month - 1], monthStr: `${period.year}-${String(period.month).padStart(2, '0')}` };
  return res.json({ ...slip, success: true, data: slip, salarySlip: slip });
}));
const dayByDay = [...mine('payroll'), handle(async (req, res) => {
  const { month, period, view } = await monthFor(req);
  return res.json({ success: true, data: presentDays(month, view, period) });
})];
router.get('/mobile/payroll/date-wise', ...dayByDay);
router.get('/salary/date-wise', ...dayByDay);

router.get('/mobile/payroll/slips', ...mine('payroll'), handle(async (req, res) => {
  const { rows, pagination } = await listOf('hrPayslip', req.query, { where: { employee_id: req.employee.id }, orderBy: [{ year: 'desc' }, { month: 'desc' }], limit: 60 });
  const months = rows.map((slip) => ({ slip, detail: slip.detail, person: slip.detail.employee }));
  const extras = await extrasOf(req.employee.id, months);
  const data = months.map((month) => presentSlip(month, month.slip, extras(month)));
  return res.json({ success: true, data, payslips: data, pagination });
}));
router.get('/mobile/payroll/slips/download', tokenInAddress, ...mine('payroll'), handle(async (req, res) => {
  const { view } = await monthFor(req);
  return sendPdf(res, fileName(view), slipReport(view));
}));
/** HR opens the slips of the own staff, everybody else the own ones. */
router.get('/mobile/payroll/slips/:id/download', tokenInAddress, signedIn, handle(async (req, res) => {
  const { crmUser } = req;
  const people = hasCrmPermission(crmUser, 'hr_payroll', 'canView') ? { OR: [{ userId: crmUser.id }, staffWhere(crmUser)] } : { userId: crmUser.id };
  const slip = await crm.hrPayslip.findFirst({ where: { id: idOf(req.params.id), employee: people } });
  if (!slip) throw notFound('Payslip not found.');
  const month = { slip, detail: slip.detail, person: slip.detail.employee };
  const view = presentSlip(month, slip, (await extrasOf(slip.employee_id, [month]))(month));
  return sendPdf(res, fileName(view), slipReport(view));
}));

// Of HR -----------------------------------------------------------------------------------------

router.get('/hr/payroll/stats', signedIn, can('payroll'), handle(async (req, res) => {
  const staff = staffWhere(req.crmUser);
  const active = { ...staff, status: ACTIVE };
  const [totalEmployees, activeEmployees, sums] = await Promise.all([
    crm.crmEmployee.count({ where: staff }), crm.crmEmployee.count({ where: active }), crm.hrSalaryStructure.aggregate({ where: { employee: active, basic: { gt: 0 } }, _sum: Object.fromEntries(PARTS.map((part) => [part, true])), _count: { _all: true } }),
  ]);
  const totalMonthlyPayroll = money(PARTS.reduce((sum, part) => sum + (sums._sum[part] || 0), 0));
  return res.json({ success: true, data: { totalEmployees, activeEmployees, totalMonthlyPayroll, averageSalary: sums._count._all ? money(totalMonthlyPayroll / sums._count._all) : 0, currency: 'INR' } });
}));
/** The last month that was approved, store by store. */
router.get('/hr/payroll/runs', signedIn, can('payroll'), handle(async (req, res) => {
  const staff = staffWhere(req.crmUser);
  const last = await crm.hrPayslip.findFirst({ where: { employee: staff }, orderBy: [{ year: 'desc' }, { month: 'desc' }], select: { year: true, month: true } });
  const [branches, slips, people] = await Promise.all([
    crm.crmBranch.findMany({ where: { active: 1, ...(staff.branchId ? { id: staff.branchId } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    last ? crm.hrPayslip.findMany({ where: { ...last, employee: staff }, select: { take_home: true, status: true, approved_at: true, employee: { select: { branchId: true } } } }) : [],
    crm.crmEmployee.groupBy({ by: ['branchId'], where: { ...staff, status: ACTIVE }, _count: { _all: true } }),
  ]);
  const payrollRuns = branches.map(({ id, name }) => {
    const own = slips.filter((slip) => slip.employee.branchId === id);
    const at = own.map((slip) => slip.approved_at).sort((a, b) => b - a)[0];
    return { id, officeName: name, employeeCount: people.find((row) => row.branchId === id)?._count._all ?? 0, lastRunDate: iso(at) || '', status: !own.length ? 'pending' : own.every((slip) => slip.status === 'PAID') ? 'completed' : 'approved', totalAmount: money(own.reduce((sum, slip) => sum + slip.take_home, 0)) };
  });
  return res.json({ success: true, payrollRuns });
}));

module.exports = router;
