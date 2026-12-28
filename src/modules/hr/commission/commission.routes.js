const express = require('express');
const { handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { can, audit, findStaff, toPerson } = require('../shared/access');
const { readMonth, readPeriod } = require('../shared/day');
const commission = require('./commission.service');

const router = express.Router();

router.get('/commission', can('commission'), handle(async (req, res) => res.json(await commission.report(req.crmUser, req.query, readPeriod(req.query)))));
router.get('/commission/export', can('commission'), handle(async (req, res) => {
  const period = readPeriod(req.query);
  const { items } = await commission.report(req.crmUser, { ...req.query, group: 'employee', page: 1, limit: 500 }, period);
  await audit(req, 'EXPORT', 'Commission', null, `Exported the commission from ${period.from} to ${period.to}`);
  return sendCsv(res, 'commission', [
    ['Code', (r) => r.employee.code], ['Name', (r) => r.employee.name], ['Store', (r) => r.employee.branch_name], ['Bills', (r) => r.bills], ['Quantity', (r) => r.quantity], ['Sales', (r) => r.sales], ['Taken back', (r) => r.returned], ['Commission', (r) => r.commission],
  ], items);
}));
router.get('/commission/employees/:id', can('commission'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json({ item: { employee: toPerson(employee), ...(await commission.summaryOf(employee.id, readPeriod(req.query))) } });
}));
router.get('/commission/employees/:id/bills', can('commission'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json(await commission.billsOf(employee.id, readPeriod(req.query), req.query));
}));
router.get('/commission/employees/:id/bills/:invoiceId', can('commission'), handle(async (req, res) => {
  const employee = await findStaff(req.crmUser, req.params.id);
  return res.json({ item: await commission.billOf(employee.id, req.params.invoiceId) });
}));

router.get('/commission/rates', can('commission'), handle(async (req, res) => res.json(await commission.listRates(req.crmUser))));
router.post('/commission/rates', can('commission', 'canCreate'), handle(async (req, res) => {
  const item = await commission.addRate(req.crmUser, req.body);
  await audit(req, 'CREATE', 'HrCommissionRate', item.id, `Set a commission of ${item.rate}${item.type === 'PERCENT' ? '%' : ' per piece'} from ${item.from_day}`, { newValues: item });
  return res.status(201).json({ item });
}));
router.delete('/commission/rates/:id', can('commission', 'canDelete'), handle(async (req, res) => {
  const item = await commission.removeRate(req.crmUser, req.params.id);
  await audit(req, 'DELETE', 'HrCommissionRate', item.id, 'Removed a commission rate', { oldValues: item });
  return res.json({ success: true });
}));

router.get('/commission/targets', can('commission'), handle(async (req, res) => res.json({ items: await commission.listTargets(req.crmUser, req.query, readMonth(req.query)) })));
router.post('/commission/targets', can('commission', 'canEdit'), handle(async (req, res) => {
  const item = await commission.saveTarget(req.crmUser, req.body);
  await audit(req, 'UPDATE', 'HrCommissionTarget', item.id, `Set the sales target of employee ${item.employee_id} for ${item.month}/${item.year}`, { newValues: item });
  return res.json({ item });
}));
router.delete('/commission/targets/:id', can('commission', 'canDelete'), handle(async (req, res) => {
  const item = await commission.deleteTarget(req.crmUser, req.params.id);
  await audit(req, 'DELETE', 'HrCommissionTarget', item.id, `Removed the sales target of employee ${item.employee_id} for ${item.month}/${item.year}`);
  return res.json({ success: true });
}));

module.exports = router;
