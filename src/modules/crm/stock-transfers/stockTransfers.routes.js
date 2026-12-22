/** Moving stock between branches: transfers, requests for stock, and the movement log. */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { documentNumber } = require('../../../common/utils/documentNumber');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const stock = require('../../inventory/stock.service');
const { describeItems, transferNow } = require('../../inventory/transfer.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn } = require('../shared/records');

const can = (action) => [authenticateCrm, requireCrmPermission('stock_transfer', action)];

const toTransfer = (t) => ({ ...t, source_branch_name: t.from_branch_name, dest_branch_name: t.to_branch_name });
const toRequest = (r) => ({ ...r, request_date: r.createdAt.toISOString().slice(0, 10), dest_branch_name: r.branch_name, total_qty: r.requested_qty });
const toMovement = (m) => ({ ...m, movement_type: m.type, ref_no: m.reference });

const branch = f.int({ required: true, min: 1, message: 'Choose both branches.' });
const readTransfer = (body) => {
  const line = {
    convert: (item) => {
      const { variant_id, qty } = parseFields({ ...item, qty: item?.qty ?? item?.requested_qty }, { variant_id: f.int({ required: true, min: 1 }), qty: f.int({ required: true, min: 1 }) });
      return { variantId: variant_id, qty };
    },
  };
  const input = parseFields(body, { source_branch_id: branch, dest_branch_id: branch, notes: f.string({ max: 1000 }), items: f.list({ required: true, of: line }) });
  if (input.source_branch_id === input.dest_branch_id) throw badRequest('Choose two different branches.');
  return input;
};

const routes = {
  async listTransfers(req, res) {
    return res.json(await listItems(crm.crmStockTransfer, req.query, { where: searchIn(req.query.search, 'transfer_no', 'from_branch_name', 'to_branch_name'), map: toTransfer }));
  },
  async createTransfer(req, res) {
    const input = readTransfer(req.body);
    const transfer = await crmTransaction((tx) =>
      transferNow(tx, { fromBranchId: input.source_branch_id, toBranchId: input.dest_branch_id, lines: input.items, notes: input.notes, actor: req.crmUser.name }));
    await recordCrmAudit({
      req, action: 'CREATE', module: 'Stock Transfer', entityType: 'CrmStockTransfer', entityId: transfer.id, description: `Moved ${transfer.total_qty} items from ${transfer.from_branch_name} to ${transfer.to_branch_name}`,
    });
    return res.status(201).json({ item: toTransfer(transfer) });
  },
  async listMovements(req, res) {
    return res.json(await listItems(crm.crmStockMovement, req.query, { where: searchIn(req.query.search, 'product_name', 'item_code', 'reference'), map: toMovement, defaultLimit: 200 }));
  },
  async listRequests(req, res) {
    return res.json(await listItems(crm.crmStockRequest, req.query, { map: toRequest }));
  },
  async createRequest(req, res) {
    const input = readTransfer(req.body);
    const request = await crmTransaction(async (tx) => {
      const [source, dest] = [await stock.resolveBranch(tx, input.source_branch_id), await stock.resolveBranch(tx, input.dest_branch_id)];
      const items = await describeItems(tx, input.items);
      return tx.crmStockRequest.create({
        data: {
          request_no: documentNumber('SR'),
          source_branch_id: source.id,
          source_branch_name: source.name,
          dest_branch_id: dest.id,
          branch_name: dest.name,
          requested_by: req.crmUser.name,
          requested_qty: items.reduce((sum, i) => sum + i.qty, 0),
          items,
          notes: input.notes,
        },
      });
    });
    await recordCrmAudit({ req, action: 'CREATE', module: 'Stock Transfer', entityType: 'CrmStockRequest', entityId: request.id, description: `Requested stock for ${request.branch_name} (${request.request_no})` });
    return res.status(201).json({ item: toRequest(request) });
  },
  /** Approving a request moves the stock. */
  async decideRequest(req, res) {
    const id = idOf(req.params.id);
    const decision = f.oneOf(['APPROVED', 'REJECTED']).convert(req.body?.decision, 'decision');
    const request = await crmTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CrmStockRequest" WHERE id = ${id} FOR UPDATE`;
      const current = await tx.crmStockRequest.findUnique({ where: { id } });
      if (!current) throw notFound('Stock request not found');
      if (current.status !== 'PENDING') throw conflict(`This request is already ${current.status.toLowerCase()}.`);
      if (decision === 'APPROVED') {
        if (!current.source_branch_id || !current.items.length) throw badRequest('This request does not say what to send from where. Create a stock transfer instead.');
        await transferNow(tx, {
          fromBranchId: current.source_branch_id,
          toBranchId: current.dest_branch_id,
          lines: current.items.map((i) => ({ variantId: i.variant_id, qty: i.qty })),
          reference: current.request_no,
          actor: req.crmUser.name,
        });
      }
      return tx.crmStockRequest.update({ where: { id }, data: { status: decision, decided_by: req.crmUser.name, decided_at: new Date() } });
    });
    await recordCrmAudit({ req, action: 'UPDATE', module: 'Stock Transfer', entityType: 'CrmStockRequest', entityId: id, description: `${decision === 'APPROVED' ? 'Approved' : 'Rejected'} stock request ${request.request_no}` });
    return res.json({ item: toRequest(request) });
  },
};

const router = express.Router();
/** Each list has the path the panel uses and an older one. */
const add = (paths, method, permission, handler) => paths.forEach((path) => router[method](path, can(permission), handle(handler)));
const TRANSFERS = ['/stock-transfers', '/stock-transfer/transfers'];
const REQUESTS = ['/stock-requests', '/stock-transfer/requests'];
add(TRANSFERS, 'get', 'canView', routes.listTransfers);
add(TRANSFERS, 'post', 'canCreate', routes.createTransfer);
add(['/stock-movements', '/stock-transfer/movements'], 'get', 'canView', routes.listMovements);
add(REQUESTS, 'get', 'canView', routes.listRequests);
add(REQUESTS, 'post', 'canCreate', routes.createRequest);
add(REQUESTS.map((path) => `${path}/:id/decision`), 'post', 'canEdit', routes.decideRequest);

module.exports = router;
