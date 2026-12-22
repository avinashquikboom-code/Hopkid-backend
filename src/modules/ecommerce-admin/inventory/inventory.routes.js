const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const inventory = require('./inventory.service');

const router = express.Router();
const view = requirePermission('inventory.view');
const manage = requirePermission('inventory.manage');
const id = (req) => idOf(req.params.id);
router.use(auditChanges('Inventory'));

router.get('/', view, handle(async (req, res) => okPage(res, await inventory.list(req.query))));
router.get('/stats', view, handle(async (req, res) => ok(res, await inventory.stats(req.query))));
router.get('/export', view, handle(async (req, res) =>
  sendCsv(res, 'inventory', [
    ['Product', (r) => r.variant.product.name], ['SKU', (r) => r.variant.sku], ['Barcode', (r) => r.primaryBarcode], ['Variant', (r) => r.variant.title], ['Warehouse', (r) => r.warehouse.name],
    ['On hand', (r) => r.quantityOnHand], ['Reserved', (r) => r.quantityReserved], ['Available', (r) => r.availableQuantity], ['Low stock at', (r) => r.lowStockThreshold], ['Status', (r) => r.stockStatus],
  ], await inventory.exportRows(req.query))));
router.get('/barcode/:barcode', view, handle(async (req, res) => ok(res, await inventory.byBarcode(req.params.barcode))));
router.post('/adjustments', manage, handle(async (req, res) => created(res, await inventory.adjust(req.body, req.admin))));
router.post('/receipts', manage, handle(async (req, res) => created(res, await inventory.receive(req.body, req.admin))));

router.get('/movements', view, handle(async (req, res) => okPage(res, await inventory.listMovements(req.query))));
router.get('/movements/export', view, handle(async (req, res) =>
  sendCsv(res, 'stock-movements', [
    ['Date', (m) => m.createdAt], ['Type', (m) => m.type], ['Product', (m) => m.variant.title], ['SKU', (m) => m.variant.sku], ['Warehouse', (m) => m.warehouse?.name],
    ['Change', (m) => m.quantityDelta], ['Before', (m) => m.previousQuantity], ['After', (m) => m.balanceAfter], ['Reference', (m) => m.referenceId], ['Reason', (m) => m.reason], ['By', (m) => m.createdBy],
  ], await inventory.exportMovements(req.query))));

router.get('/transfers', view, handle(async (req, res) => okPage(res, await inventory.listTransfers(req.query))));
router.post('/transfers', manage, handle(async (req, res) => created(res, await inventory.createTransfer(req.body, req.admin))));
router.patch('/transfers/:id/submit', manage, handle(async (req, res) => ok(res, await inventory.submitTransfer(id(req), req.admin))));
router.patch('/transfers/:id/receive', manage, handle(async (req, res) => ok(res, await inventory.receiveTransfer(id(req), req.body, req.admin))));
router.patch('/transfers/:id/cancel', manage, handle(async (req, res) => ok(res, await inventory.cancelTransfer(id(req), req.admin))));

router.get('/warehouses', requirePermission('inventory.view', 'reports.view', 'products.view'), handle(async (_req, res) => ok(res, await inventory.listWarehouses())));
router.post('/warehouses', manage, handle(async (req, res) => created(res, await inventory.createWarehouse(req.body))));
router.patch('/warehouses/:id', manage, handle(async (req, res) => ok(res, await inventory.updateWarehouse(id(req), req.body))));
router.patch('/warehouses/:id/status', manage, handle(async (req, res) => ok(res, await inventory.updateWarehouse(id(req), { isActive: req.body?.isActive }))));

router.patch('/:id/threshold', manage, handle(async (req, res) => ok(res, await inventory.updateThreshold(id(req), req.body))));

module.exports = router;
