const express = require('express');
const { handle } = require('../../../common/http/respond');
const { can, audit } = require('../shared/access');
const { listRequests } = require('../shared/review');
const { dayField } = require('../shared/day');
const claims = require('./claims.service');
const { decide } = require('../decisions');

const router = express.Router();
const PAYSLIP = { payslip: { select: { id: true, year: true, month: true, status: true } } };
const period = ({ from, to }) => (from || to ? { day: { ...(from ? { gte: dayField().convert(from) } : {}), ...(to ? { lte: dayField().convert(to) } : {}) } } : {});

const LISTS = [
  { path: 'expenses', model: 'hrExpense', type: 'expense', include: PAYSLIP, where: (query) => ({ ...period(query), ...(query.category ? { category: String(query.category).toUpperCase() } : {}) }) },
  { path: 'advances', model: 'hrAdvance', type: 'advance', include: { repayments: { orderBy: { id: 'desc' } } }, where: () => ({}) },
  { path: 'rkd', model: 'hrRkdRequest', type: 'rkd', include: PAYSLIP, where: ({ month, year }) => ({ ...(month ? { salary_month: Number(month) || 0 } : {}), ...(year ? { salary_year: Number(year) || 0 } : {}) }) },
];

for (const { path, model, type, include, where } of LISTS) {
  router.get(`/${path}`, can('payroll'), handle(async (req, res) => res.json(await listRequests({ model, user: req.crmUser, query: req.query, where: where(req.query), include }))));
  router.post(`/${path}/:id/review`, can('payroll', 'canEdit'), handle(async (req, res) => res.json({ item: await decide(req, type, req.params.id, req.body) })));

}
router.post('/advances/:id/repay', can('payroll', 'canEdit'), handle(async (req, res) => {
  const item = await claims.repayAdvance(req.crmUser, req.params.id, req.body);
  await audit(req, 'REPAY', 'HrAdvance', item.id, `Took a repayment of ${item.repayments[0].amount} for a salary advance`);
  return res.json({ item });
}));

module.exports = router;
