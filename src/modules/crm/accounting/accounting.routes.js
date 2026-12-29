/**
 * HQ Accountant Department Routes
 * Mounted under /api/v1/crm/accounting
 * Uses existing CRM authentication, role permissions, and audit logging.
 */
const express = require('express');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { handle } = require('../../../common/http/respond');
const svc = require('./accounting.service');

const router = express.Router();
router.use(authenticateCrm);

const can = (action) => requireCrmPermission('accounting', action);

router.get('/branches', can('canView'), handle(async (_req, res) => {
  const branches = await svc.listBranches();
  return res.json({ success: true, branches });
}));

router.get('/dashboard', can('canView'), handle(async (req, res) => {
  const data = await svc.getDashboard(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/sales', can('canView'), handle(async (req, res) => {
  const data = await svc.listSalesAndInvoices(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/purchases', can('canView'), handle(async (req, res) => {
  const data = await svc.listPurchasesAndBills(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/payments', can('canView'), handle(async (req, res) => {
  const data = await svc.listPaymentsAndReceipts(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/receivables', can('canView'), handle(async (req, res) => {
  const data = await svc.listCustomerReceivables(req.query);
  return res.json({ success: true, ...data });
}));

router.post('/receivables/collect', can('canCreate'), handle(async (req, res) => {
  const result = await svc.collectCustomerReceivable(req.body || {});
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Accounting:Receivables',
    entityType: 'CrmPayment',
    entityId: String(result.payment.id),
    description: `HQ collected ₹${result.payment.amount} from ${result.payment.party_name} (${result.payment.payment_no})`,
  });
  return res.status(201).json({ success: true, ...result });
}));

router.get('/payables', can('canView'), handle(async (req, res) => {
  const data = await svc.listSupplierPayables(req.query);
  return res.json({ success: true, ...data });
}));

router.post('/payables/pay', can('canCreate'), handle(async (req, res) => {
  const result = await svc.paySupplierBill(req.body || {});
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Accounting:Payables',
    entityType: 'CrmPayment',
    entityId: String(result.payment.id),
    description: `HQ paid ₹${result.payment.amount} to supplier ${result.payment.party_name} (${result.payment.payment_no})`,
  });
  return res.status(201).json({ success: true, ...result });
}));

router.get('/notes', can('canView'), handle(async (req, res) => {
  const data = await svc.listCreditDebitNotes(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/expenses', can('canView'), handle(async (req, res) => {
  const data = await svc.listExpenses(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/gst', can('canView'), handle(async (req, res) => {
  const data = await svc.getGstSummary(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/bank-reconciliation', can('canView'), handle(async (req, res) => {
  const data = await svc.listBankReconciliation(req.query);
  return res.json({ success: true, ...data });
}));

router.post('/bank-reconciliation', can('canEdit'), handle(async (req, res) => {
  const record = await svc.setBankReconciliationStatus({
    ...(req.body || {}),
    actorName: req.crmUser?.name || req.crmUser?.username || 'Accountant',
  });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Accounting:BankReconciliation',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Bank reconciliation updated: ${record.name}`,
  });
  return res.json({ success: true, record });
}));

router.get('/reports', can('canView'), handle(async (req, res) => {
  const data = await svc.getFinancialReports(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/audit-logs', can('canView'), handle(async (req, res) => {
  const data = await svc.listAuditLogs(req.query);
  return res.json({ success: true, ...data });
}));

module.exports = router;
