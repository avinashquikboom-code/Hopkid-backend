const express = require('express');
const { handle } = require('../../../common/http/respond');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { todayIso } = require('../../../common/utils/documentNumber');
const { idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const purchases = require('./purchase.service');
const purchaseReturns = require('./purchaseReturn.service');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('purchase', action)];
const audit = (req, action, entityType, item, description) =>
  recordCrmAudit({ req, action, module: 'Purchase', entityType, entityId: item.id, description });

const csvCell = (val) => {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const listReturns = handle(async (req, res) => res.json(await purchaseReturns.listReturns(req.query)));
const createReturn = handle(async (req, res) => {
  const item = await purchaseReturns.createReturn(req.body, req.crmUser);
  await audit(req, 'CREATE', 'CrmMasterRecord', item, `Returned ₹${item.total_amount} of goods to ${item.supplier_name} (${item.debit_note_no})`);
  return res.status(201).json({ success: true, item });
});

router.get('/purchase-returns/export', can('canView'), handle(async (req, res) => {
  const data = await purchaseReturns.listReturns({ ...req.query, limit: 500 });
  const rows = data.items || [];
  const header = ['Debit Note No', 'Date', 'Supplier Name', 'Supplier Bill No', 'Total Qty', 'Total Amount', 'Status', 'Created By', 'Created Date'];
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([r.debit_note_no, r.return_date, r.supplier_name, r.supplier_bill_no, r.total_qty, r.total_amount, r.status, r.created_by, r.createdAt ? new Date(r.createdAt).toLocaleDateString('en-IN') : ''].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req, action: 'EXPORT', module: 'PurchaseReturn', entityType: 'CrmMasterRecord',
    description: `Exported ${rows.length} purchase return(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-purchase-returns-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/purchase-returns/form-options', can('canView'), handle(async (_req, res) => {
  const { crm } = require('../../../database');
  const [expenseTypes, additionalCharges, taxGroups, banks] = await Promise.all([
    crm.crmMasterRecord.findMany({ where: { collection: 'expense-types', active: 1 }, orderBy: { name: 'asc' } }),
    crm.crmMasterRecord.findMany({ where: { collection: 'additional-charges', active: 1 }, orderBy: { name: 'asc' } }),
    crm.crmMasterRecord.findMany({ where: { collection: 'tax-groups', active: 1 }, orderBy: { name: 'asc' } }),
    crm.crmMasterRecord.findMany({ where: { collection: 'banks', active: 1 }, orderBy: { name: 'asc' } }),
  ]);
  const mapOpt = (r) => ({ id: r.id, name: r.name, data: r.data || {} });
  return res.json({
    success: true,
    expenseTypes: [...additionalCharges.map(mapOpt), ...expenseTypes.map(mapOpt)],
    taxGroups: taxGroups.map(mapOpt),
    accountLedgers: banks.map((b) => ({ id: b.id, name: b.name })),
  });
}));

router.get('/purchase-returns/eligible-items', can('canView'), handle(async (req, res) => {
  const items = await purchaseReturns.getEligibleItems(req.query);
  return res.json({ success: true, items });
}));

router.post('/purchase-returns/upload-document', can('canCreate'), singleImage, handle(async (req, res) => {
  const uploaded = await saveImage(req);
  await recordCrmAudit({ req, action: 'CREATE', module: 'PurchaseReturn', entityType: 'Document', description: `Uploaded return document ${uploaded.fileName || ''}` });
  return res.status(201).json({ success: true, data: uploaded, ...uploaded });
}));

for (const path of ['/purchase-returns', '/purchases/returns']) {
  router.get(path, can('canView'), listReturns);
  router.post(path, can('canCreate'), createReturn);
}

router.get('/purchase-returns/:id', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await purchaseReturns.getReturn(idOf(req.params.id))) });
}));
router.put('/purchase-returns/:id', can('canEdit'), handle(async (req, res) => {
  const item = await purchaseReturns.updateReturn(idOf(req.params.id), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item, `Updated purchase return ${item.debit_note_no}`);
  return res.json({ success: true, item });
}));
router.post('/purchase-returns/:id/cancel', can('canDelete'), handle(async (req, res) => {
  const item = await purchaseReturns.cancelReturn(idOf(req.params.id), req.crmUser);
  await audit(req, 'DELETE', 'CrmMasterRecord', item, `Cancelled purchase return ${item.debit_note_no} and reversed stock`);
  return res.json({ success: true, item });
}));
router.delete('/purchase-returns/:id', can('canDelete'), handle(async (req, res) => {
  const item = await purchaseReturns.cancelReturn(idOf(req.params.id), req.crmUser);
  await audit(req, 'DELETE', 'CrmMasterRecord', item, `Cancelled purchase return ${item.debit_note_no} and reversed stock`);
  return res.json({ ok: true, success: true, item });
}));

router.get('/purchases/export', can('canView'), handle(async (req, res) => {
  const data = await purchases.listPurchases({ ...req.query, limit: 1000 });
  const rows = data.items || [];
  const header = ['Bill No', 'Purchase Date', 'Supplier', 'Total Amount', 'Paid Amount', 'Due Amount', 'Status', 'Items'];
  const lines = [header.map(csvCell).join(',')];
  for (const p of rows) {
    lines.push([
      p.bill_no, p.purchase_date, p.supplier_name, p.total_amount, p.paid_amount, p.due_amount,
      p.payment_status, Array.isArray(p.items) ? p.items.length : 0,
    ].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req, action: 'EXPORT', module: 'Purchase', entityType: 'CrmPurchase',
    description: `Exported ${rows.length} purchase bill(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-purchases-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/purchases/import/previous-purchases', can('canView'), handle(async (req, res) => {
  return res.json(await purchases.listPurchases({ ...req.query, limit: req.query.limit || 50 }));
}));

router.post('/purchases/upload-document', can('canCreate'), singleImage, handle(async (req, res) => {
  const uploaded = await saveImage(req);
  await recordCrmAudit({
    req, action: 'CREATE', module: 'Purchase', entityType: 'Document',
    description: `Uploaded purchase document ${uploaded.fileName || ''}`,
  });
  return res.status(201).json({ success: true, data: uploaded, ...uploaded });
}));

router.get('/purchases', can('canView'), handle(async (req, res) => res.json(await purchases.listPurchases(req.query))));
router.get('/purchases/:id', can('canView'), handle(async (req, res) => res.json(await purchases.getPurchase(idOf(req.params.id)))));
router.get('/purchases/:id/items', can('canView'), handle(async (req, res) => {
  const data = await purchases.getPurchase(idOf(req.params.id));
  return res.json({ items: data.items });
}));
router.post('/purchases', can('canCreate'), handle(async (req, res) => {
  const item = await purchases.createPurchase(req.body, req.crmUser);
  await audit(req, 'CREATE', 'CrmPurchase', item, `Created purchase ${item.bill_no} from ${item.supplier_name} (₹${item.total_amount})`);
  return res.status(201).json({ item });
}));
router.delete('/purchases/:id', can('canDelete'), handle(async (req, res) => {
  const item = await purchases.deletePurchase(idOf(req.params.id), req.crmUser);
  await audit(req, 'DELETE', 'CrmPurchase', item, `Cancelled purchase ${item.bill_no} and reversed stock`);
  return res.json({ ok: true, success: true });
}));

module.exports = router;
