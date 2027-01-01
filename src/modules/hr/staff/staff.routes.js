const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { hasCrmPermission } = require('../../crm/middleware/crmAuth');
const { audit, can, findStaff, staffWhere, withPerson, PERSON } = require('../shared/access');
const { listRequests } = require('../shared/review');
const { notifyEmployee } = require('../shared/notify');
const { readUpload, storeFile } = require('../shared/files.service');
const staff = require('./staff.service');
const { decide } = require('../decisions');

const router = express.Router();
const payRights = (req, action) => hasCrmPermission(req.crmUser, 'hr_payroll', action);

router.get('/options', handle(async (req, res) => res.json({ item: await staff.options(req.crmUser) })));
router.get('/employees/lookup', handle(async (req, res) => res.json({ items: await staff.lookup(req.crmUser, req.query) })));

router.get('/employees', can('staff'), handle(async (req, res) => res.json(await staff.list(req.crmUser, req.query))));
router.post('/employees', can('staff', 'canCreate'), handle(async (req, res) => {
  const item = await staff.create(req.crmUser, payRights(req, 'canEdit') ? req.body : { ...req.body, salary: undefined });
  await audit(req, 'CREATE', 'Employee', item.id, `Added ${item.name} (${item.employeeCode})`);
  return res.status(201).json({ item });
}));
router.get('/employees/features', can('staff'), handle(async (req, res) => res.json(await staff.listFeatures(req.crmUser, req.query))));
router.get('/employees/:id', can('staff'), handle(async (req, res) => res.json({ item: await staff.detail(req.crmUser, req.params.id, { withPay: payRights(req, 'canView') }) })));
router.put('/employees/:id', can('staff', 'canEdit'), handle(async (req, res) => {
  const item = await staff.update(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'Employee', item.id, `Changed ${item.name} (${item.employeeCode})`);
  return res.json({ item });
}));
router.put('/employees/:id/profile', can('staff', 'canEdit'), handle(async (req, res) => {
  const employee = await staff.saveProfile(req.crmUser, req.params.id, req.body, { withPay: payRights(req, 'canEdit') });
  await audit(req, 'UPDATE', 'HrProfile', employee.id, `Changed the HR profile of ${employee.firstName} ${employee.lastName}`);
  return res.json({ item: await staff.detail(req.crmUser, employee.id, { withPay: payRights(req, 'canView') }) });
}));

router.post('/employees/:id/account', can('staff', 'canEdit'), handle(async (req, res) => {
  const item = req.body?.user_id ? await staff.linkAccount(req.crmUser, req.params.id, req.body) : await staff.createAccount(req.crmUser, req.params.id, req.body);
  await audit(req, 'CREATE', 'CrmUser', item.id, `Gave employee ${req.params.id} the account ${item.username}`);
  return res.status(201).json({ item });
}));
router.post('/employees/:id/account/password', can('staff', 'canEdit'), handle(async (req, res) => {
  const employee = await staff.resetPassword(req.crmUser, req.params.id, req.body);
  await audit(req, 'RESET_PASSWORD', 'CrmUser', employee.userId, `Reset the password of ${employee.firstName} ${employee.lastName}`);
  return res.json({ success: true });
}));
router.patch('/employees/:id/account', can('staff', 'canEdit'), handle(async (req, res) => {
  const { employee, active } = await staff.changeAccountStatus(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'CrmUser', employee.userId, `${active ? 'Opened' : 'Closed'} the account of ${employee.firstName} ${employee.lastName}`);
  return res.json({ success: true });
}));
router.put('/employees/:id/features', can('staff', 'canEdit'), handle(async (req, res) => {
  const items = await staff.saveFeatures(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrFeatureAccess', req.params.id, 'Changed what an employee can open in the app');
  return res.json({ items });
}));

for (const kind of ['departments', 'designations']) {
  const type = kind === 'departments' ? 'HrDepartment' : 'HrDesignation';
  router.get(`/${kind}`, can('staff'), handle(async (_req, res) => res.json(await staff.listMasters(kind))));
  router.post(`/${kind}`, can('staff', 'canCreate'), handle(async (req, res) => {
    const item = await staff.saveMaster(kind, null, req.body);
    await audit(req, 'CREATE', type, item.id, `Added ${item.name}`);
    return res.status(201).json({ item });
  }));
  router.put(`/${kind}/:id`, can('staff', 'canEdit'), handle(async (req, res) => {
    const item = await staff.saveMaster(kind, req.params.id, req.body);
    await audit(req, 'UPDATE', type, item.id, `Changed ${item.name}`);
    return res.json({ item });
  }));
  router.delete(`/${kind}/:id`, can('staff', 'canDelete'), handle(async (req, res) => {
    const row = await staff.deleteMaster(kind, req.params.id);
    await audit(req, 'DELETE', type, row.id, `Deleted ${row.name}`);
    return res.json({ success: true });
  }));
}

// Papers ----------------------------------------------------------------------------------------

router.get('/documents', can('staff'), handle(async (req, res) => {
  const { rows, meta } = await findPage(crm.hrDocument, req.query, {
    where: { OR: [{ employee_id: null }, { employee: staffWhere(req.crmUser, req.query) }], ...(req.query.employee_id ? { employee_id: idOf(req.query.employee_id) } : {}) },
    include: { employee: { select: PERSON } }, orderBy: { id: 'desc' }, defaultLimit: 20, maxLimit: 100,
  });
  return res.json({ items: rows.map(withPerson), ...meta });
}));
router.post('/documents', can('staff', 'canCreate'), readUpload, handle(async (req, res) => {
  const input = parseFields(req.body, { title: f.string({ required: true, max: 150 }), type: f.string({ max: 40, default: 'GENERAL' }), employee_id: f.int({ min: 1, nullable: true }) });
  const employee = input.employee_id ? await findStaff(req.crmUser, input.employee_id) : null;
  const file = await storeFile({ file: req.file, employeeId: employee?.id ?? null, userId: req.crmUser.id });
  const item = await crm.hrDocument.create({ data: { title: input.title, type: input.type, employee_id: employee?.id ?? null, file_id: file.id, created_by: req.crmUser.name } });
  if (employee) await notifyEmployee(crm, employee.id, { title: 'New document', body: input.title, category: 'DOCUMENT', type: 'document', id: item.id });
  await audit(req, 'CREATE', 'HrDocument', item.id, `Added the document ${item.title}`);
  return res.status(201).json({ item });
}));
router.delete('/documents/:id', can('staff', 'canDelete'), handle(async (req, res) => {
  const row = await crm.hrDocument.findFirst({ where: { id: idOf(req.params.id), OR: [{ employee_id: null }, { employee: staffWhere(req.crmUser) }] } });
  if (!row) throw notFound('Document not found');
  await crm.$transaction([crm.hrDocument.delete({ where: { id: row.id } }), crm.hrFile.deleteMany({ where: { id: row.file_id } })]);
  await audit(req, 'DELETE', 'HrDocument', row.id, `Deleted the document ${row.title}`);
  return res.json({ success: true });
}));

// Requests about people ---------------------------------------------------------------------------

const presentBank = ({ details_box: box, ...row }) => ({ ...row, details: staff.readBox(box) });
router.get('/bank-requests', can('payroll'), handle(async (req, res) => res.json(await listRequests({ model: 'hrBankChangeRequest', user: req.crmUser, query: req.query, map: presentBank }))));
router.post('/bank-requests/:id/review', can('payroll', 'canEdit'), handle(async (req, res) => res.json({ item: presentBank(await decide(req, 'bank', req.params.id, req.body)) })));

router.get('/access-requests', can('staff'), handle(async (req, res) => res.json(await listRequests({ model: 'hrAccessRequest', user: req.crmUser, query: req.query }))));
router.post('/access-requests/:id/review', can('staff', 'canEdit'), handle(async (req, res) => res.json({ item: await decide(req, 'access', req.params.id, req.body) })));

module.exports = router;
