/**
 * HQ Audit & Compliance Routes
 * Mounted under /api/v1/crm/audit-compliance
 * Preserves original transaction integrity — all audit writes are logged immutably.
 */
const express = require('express');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { handle } = require('../../../common/http/respond');
const svc = require('./audit.service');

const router = express.Router();
router.use(authenticateCrm);

const can = (action) => requireCrmPermission('audit_compliance', action);
const actorOf = (req) => req.crmUser?.name || req.crmUser?.username || 'Auditor';

router.get('/meta', can('canView'), handle(async (_req, res) => {
  const meta = await svc.getMetaLookups();
  return res.json({ success: true, branches: meta.branches, employees: meta.employees, users: meta.users });
}));

// Internal & External / CA Audit Plans
router.get('/plans', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.listPlans(req.query)) });
}));

router.post('/plans', can('canCreate'), handle(async (req, res) => {
  const record = await svc.createPlan(req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Audit:Plans',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Created ${req.body?.auditType || 'INTERNAL'} audit plan: ${record.name} (${record.code})`,
  });
  return res.status(201).json({ success: true, record });
}));

router.put('/plans/:id', can('canEdit'), handle(async (req, res) => {
  const record = await svc.updatePlan(req.params.id, req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Audit:Plans',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Updated audit plan ${record.code} -> ${record.data?.status || ''}`,
  });
  return res.json({ success: true, record });
}));

// Verification & Reconciliation Modules (Read-Only against original financial tables)
router.get('/gst', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getGstAudit(req.query)) });
}));

router.get('/purchase-sales', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getPurchaseSalesAudit(req.query)) });
}));

router.get('/payment-bank', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getPaymentBankAudit(req.query)) });
}));

router.get('/expenses', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getExpenseAudit(req.query)) });
}));

// Inventory & Stock Audit (Physical vs System; never mutates system stock)
router.get('/inventory-stock', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getInventoryStockAudit(req.query)) });
}));

router.post('/inventory-stock/count', can('canEdit'), handle(async (req, res) => {
  const record = await svc.saveStockCount({ ...(req.body || {}), actorName: actorOf(req) });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Audit:StockCount',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Recorded physical stock count ${record.code}: qty=${req.body?.physicalQty}`,
  });
  return res.json({ success: true, record });
}));

// Tax Audit & Compliance Checklist
router.get('/compliance', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.listComplianceItems(req.query)) });
}));

router.put('/compliance/:id', can('canEdit'), handle(async (req, res) => {
  const record = await svc.updateComplianceItem(req.params.id, req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Audit:Compliance',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Updated compliance item ${record.code} -> ${record.data?.status || ''}`,
  });
  return res.json({ success: true, record });
}));

// Observations & Findings
router.get('/findings', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.listFindings(req.query)) });
}));

router.post('/findings', can('canCreate'), handle(async (req, res) => {
  const record = await svc.createFinding(req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Audit:Findings',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Logged audit observation ${record.code} [${req.body?.severity || 'MEDIUM'}]: ${record.name}`,
  });
  return res.status(201).json({ success: true, record });
}));

router.put('/findings/:id', can('canEdit'), handle(async (req, res) => {
  const record = await svc.updateFinding(req.params.id, req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Audit:Findings',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Updated audit finding ${record.code} -> ${record.data?.status || ''}`,
  });
  return res.json({ success: true, record });
}));

// Supporting Documents & Evidence Vault
router.get('/documents', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.listDocuments(req.query)) });
}));

router.post('/documents', can('canCreate'), handle(async (req, res) => {
  const record = await svc.createDocument(req.body || {}, actorOf(req));
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Audit:Documents',
    entityType: 'CrmMasterRecord',
    entityId: String(record.id),
    description: `Added audit evidence document ${record.code}: ${record.name}`,
  });
  return res.status(201).json({ success: true, record });
}));

// Immutable Audit Trail
router.get('/trail', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getAuditTrail(req.query)) });
}));

// Consolidated Audit Report
router.get('/report', can('canView'), handle(async (req, res) => {
  return res.json({ success: true, ...(await svc.getConsolidatedReport(req.query)) });
}));

module.exports = router;
