/** Bills, reachable at /crm/pos/invoices and at the older /crm/invoices. */
const express = require('express');
const { handle } = require('../../../common/http/respond');
const { ApiError, badRequest } = require('../../../common/http/errors');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { cancelInvoice, receivePayment } = require('./checkout.service');
const { buildInvoicePdfBuffer } = require('./invoicePdf');
const invoices = require('./invoice.service');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('pos', action);
const audit = (req, action, entityType, entityId, description, values = {}) => recordCrmAudit({ req, action, module: 'POS', entityType, entityId, description, ...values });

const listInvoices = handle(async (req, res) => res.json({ success: true, ...(await invoices.list(req.query, req.crmUser)) }));
router.get('/', can('canView'), listInvoices);

router.get('/:id', can('canView'), handle(async (req, res) => {
  const result = await invoices.get(req.params.id, req.crmUser);
  await audit(req, 'VIEW', 'CrmInvoice', result.invoice.id, `Viewed POS invoice ${result.invoice.invoice_no}`);
  return res.json({ success: true, ...result });
}));

router.get('/:id/print', can('canView'), handle(async (req, res) => {
  const result = await invoices.get(req.params.id, req.crmUser);
  await audit(req, 'PRINT', 'CrmInvoice', result.invoice.id, `Printed POS invoice ${result.invoice.invoice_no}`);
  return res.json({ success: true, ...result, adjustments: result.invoice.adjustments || {}, printedAt: new Date().toISOString() });
}));

router.get('/:id/pdf', can('canView'), handle(async (req, res) => {
  const result = await invoices.get(req.params.id, req.crmUser);
  const pdf = buildInvoicePdfBuffer(result);
  await audit(req, 'EXPORT', 'CrmInvoice', result.invoice.id, `Downloaded PDF for POS invoice ${result.invoice.invoice_no}`);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Invoice-${result.invoice.invoice_no.replace(/[^\w-]/g, '_')}.pdf"`);
  return res.send(pdf);
}));

router.patch('/:id', can('canEdit'), handle(async (req, res) => {
  const { updated, oldValues, newValues } = await invoices.update(req.params.id, req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmInvoice', updated.id, `Updated POS invoice ${updated.invoice_no}`, { oldValues, newValues });
  return res.json({ success: true, invoice: updated });
}));

router.post('/:id/cancel', can('canEdit'), handle(async (req, res) => {
  const { invoice } = await invoices.get(req.params.id, req.crmUser);
  const reason = String(req.body?.reason || '').trim().slice(0, 1000);
  if (!reason) throw badRequest('Cancellation reason is required');
  const cancelled = await cancelInvoice(invoice.id, reason, req.crmUser);
  await audit(req, 'CANCEL', 'CrmInvoice', invoice.id, `Cancelled POS invoice ${invoice.invoice_no}. Reason: ${reason}`, {
    oldValues: { status: invoice.status }, newValues: { status: 'CANCELLED', cancel_reason: reason },
  });
  return res.json({ success: true, invoice: cancelled });
}));

router.post('/:id/receive-payment', can('canEdit'), handle(async (req, res) => {
  const { invoice: current } = await invoices.get(req.params.id, req.crmUser);
  const invoice = await receivePayment(current.id, req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmInvoice', invoice.id, `Received ₹${req.body.amount} for ${invoice.invoice_no}`);
  return res.json({ success: true, invoice });
}));

router.delete('/:id', () => {
  throw new ApiError(405, 'Invoices cannot be permanently deleted. Use POST /invoices/:id/cancel with a reason.');
});

module.exports = { router, listInvoices };
