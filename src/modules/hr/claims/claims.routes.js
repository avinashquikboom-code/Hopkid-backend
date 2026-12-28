const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { can, audit } = require('../shared/access');
const { listRequests, review } = require('../shared/review');
const { notifyEmployee, decided } = require('../shared/notify');
const { dayField } = require('../shared/day');
const claims = require('./claims.service');

const router = express.Router();
const PAYSLIP = { payslip: { select: { id: true, year: true, month: true, status: true } } };
const period = ({ from, to }) => (from || to ? { day: { ...(from ? { gte: dayField().convert(from) } : {}), ...(to ? { lte: dayField().convert(to) } : {}) } } : {});

const LISTS = [
  { path: 'expenses', model: 'hrExpense', name: 'Expense claim', type: 'expense', include: PAYSLIP, where: (query) => ({ ...period(query), ...(query.category ? { category: String(query.category).toUpperCase() } : {}) }) },
  { path: 'advances', model: 'hrAdvance', name: 'Salary advance', type: 'advance', include: { repayments: { orderBy: { id: 'desc' } } }, where: () => ({}), onApprove: claims.approveAdvance },
  { path: 'rkd', model: 'hrRkdRequest', name: 'RKD commission', type: 'rkd', include: PAYSLIP, where: ({ month, year }) => ({ ...(month ? { salary_month: Number(month) || 0 } : {}), ...(year ? { salary_year: Number(year) || 0 } : {}) }), onApprove: claims.approveRkd },
];

for (const { path, model, name, type, include, where, onApprove } of LISTS) {
  router.get(`/${path}`, can('payroll'), handle(async (req, res) => res.json(await listRequests({ model, user: req.crmUser, query: req.query, where: where(req.query), include }))));
  router.post(`/${path}/:id/review`, can('payroll', 'canEdit'), handle(async (req, res) => {
    const row = await review({ model, id: req.params.id, user: req.crmUser, body: req.body, name, onApprove: onApprove && ((tx, request) => onApprove(tx, request, req.body)) });
    await notifyEmployee(crm, row.employee_id, { ...decided(row, name), category: 'WALLET', type, id: row.id });
    await audit(req, row.status, model, row.id, `${row.status} the ${name.toLowerCase()} of ${row.employee.name}: ${row.amount ?? row.commission_amount}`);
    return res.json({ item: row });
  }));
}
router.post('/advances/:id/repay', can('payroll', 'canEdit'), handle(async (req, res) => {
  const item = await claims.repayAdvance(req.crmUser, req.params.id, req.body);
  await audit(req, 'REPAY', 'HrAdvance', item.id, `Took a repayment of ${item.repayments[0].amount} for a salary advance`);
  return res.json({ item });
}));

module.exports = router;
