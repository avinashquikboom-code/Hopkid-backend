const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { idOf } = require('../../../common/validators/fields');
const { can, audit, findStaff, orMissing } = require('../shared/access');
const { readMonth } = require('../shared/day');
const payroll = require('./payroll.service');

const router = express.Router();
const monthName = ({ year, month }) => `${year}-${String(month).padStart(2, '0')}`;

router.get('/payroll', can('payroll'), handle(async (req, res) => res.json(await payroll.listMonth(req.crmUser, req.query, readMonth(req.query)))));
router.get('/payroll/export', can('payroll'), handle(async (req, res) => {
  const period = readMonth(req.query);
  const { items } = await payroll.listMonth(req.crmUser, { ...req.query, page: 1, limit: 500 }, period);
  await audit(req, 'EXPORT', 'HrPayslip', null, `Exported the payroll of ${monthName(period)}`);
  return sendCsv(res, `payroll-${monthName(period)}`, [
    ['Code', (r) => r.employee.code], ['Name', (r) => r.employee.name], ['Store', (r) => r.employee.branch_name], ['Status', (r) => r.status], ['Present', (r) => r.present], ['Absent', (r) => r.absent], ['Payable days', (r) => r.payable_days],
    ['Gross', (r) => r.gross], ['Earnings', (r) => r.total_earnings], ['Deductions', (r) => r.total_deductions], ['Net salary', (r) => r.net], ['Commission', (r) => r.commission], ['To pay', (r) => r.take_home],
  ], items);
}));
router.get('/payroll/employees/:id', can('payroll'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json({ item: await payroll.slipOf(employee, readMonth(req.query)) });
}));
router.post('/payroll/approve', can('payroll', 'canCreate'), handle(async (req, res) => {
  const period = readMonth(req.body);
  const result = await payroll.approve(req.crmUser, req.body, period);
  for (const slip of result.approved) await audit(req, 'APPROVED', 'HrPayslip', slip.id, `Approved the salary of employee ${slip.employee_id} for ${monthName(period)}: ${slip.take_home}`);
  return res.json(result);
}));
router.post('/payroll/pay', can('payroll', 'canEdit'), handle(async (req, res) => {
  const result = await payroll.markPaid(req.crmUser, req.body);
  for (const id of result.paid) await audit(req, 'PAID', 'HrPayslip', id, 'Marked a salary as paid');
  return res.json(result);
}));
router.post('/payroll/:id/reopen', can('payroll', 'canDelete'), handle(async (req, res) => {
  const slip = await payroll.reopen(req.crmUser, req.params.id);
  await audit(req, 'REOPEN', 'HrPayslip', slip.id, `Opened the salary of ${slip.employee.firstName} ${slip.employee.lastName} for ${monthName(slip)} again`, { oldValues: { take_home: slip.take_home } });
  return res.json({ success: true });
}));

router.get('/salary-structures', can('payroll'), handle(async (req, res) => res.json(await payroll.listStructures(req.crmUser, req.query))));
router.put('/salary-structures/:employeeId', can('payroll', 'canEdit'), handle(async (req, res) => {
  const { employee, before, item } = await payroll.saveStructure(req.crmUser, req.params.employeeId, req.body);
  await audit(req, 'UPDATE', 'HrSalaryStructure', employee.id, `Changed the salary of ${employee.firstName} ${employee.lastName}`, { oldValues: { gross: before }, newValues: { gross: item.gross } });
  return res.json({ item });
}));

router.get('/deduction-policies', can('payroll'), handle(async (_req, res) => res.json({ items: await crm.hrDeductionPolicy.findMany({ orderBy: { id: 'desc' } }) })));
router.post('/deduction-policies', can('payroll', 'canCreate'), handle(async (req, res) => {
  const item = await payroll.savePolicy(null, req.body);
  await audit(req, 'CREATE', 'HrDeductionPolicy', item.id, `Added the deduction ${item.name}`, { newValues: item });
  return res.status(201).json({ item });
}));
router.put('/deduction-policies/:id', can('payroll', 'canEdit'), handle(async (req, res) => {
  const item = await payroll.savePolicy(req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrDeductionPolicy', item.id, `Changed the deduction ${item.name}`, { newValues: item });
  return res.json({ item });
}));
router.delete('/deduction-policies/:id', can('payroll', 'canDelete'), handle(async (req, res) => {
  const item = await orMissing(crm.hrDeductionPolicy.delete({ where: { id: idOf(req.params.id) } }), 'Deduction');
  await audit(req, 'DELETE', 'HrDeductionPolicy', item.id, `Deleted the deduction ${item.name}`);
  return res.json({ success: true });
}));

module.exports = router;
