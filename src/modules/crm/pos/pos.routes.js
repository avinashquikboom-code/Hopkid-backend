/** The till: bills, held bills, registers, coupons and the online orders of the store. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { conflict } = require('../../../common/http/errors');
const { f, idOf } = require('../../../common/validators/fields');
const { checkVoucher } = require('../../coupons/voucher.service');
const onlineOrders = require('../../orders/onlineOrder.service');
const { listEligibleSalesmen } = require('../employees/employees.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, flatten, findOr404 } = require('../shared/records');
const { checkout } = require('./checkout.service');
const { checkStoreCoupon } = require('./storeCoupon.service');
const invoices = require('./invoice.service');
const { router: invoicesRouter } = require('./invoices.routes');
const { listCombinedPosOrders } = require('./posOrders.service');
const registers = require('./register.service');
const exchanges = require('./exchange.service');
const walkinReturns = require('./walkinReturn.service');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('pos', action);
const id = (req) => idOf(req.params.id);
const audit = (req, action, entityType, entityId, description, values = {}) => recordCrmAudit({ req, action, module: 'POS', entityType, entityId, description, ...values });

// Starting the till ---------------------------------------------------------------------------

router.get('/salesmen', can('canView'), handle(async (req, res) => {
  const salesmen = await listEligibleSalesmen(req.query);
  return res.json({ success: true, data: { salesmen }, salesmen });
}));

const start = handle(async (req, res) => {
  const branchId = !onlineOrders.isUnrestrictedAdmin(req.crmUser) && req.crmUser.branchId
    ? Number(req.crmUser.branchId)
    : Number(req.query.branchId) || req.crmUser.branchId || null;
  const [salesmen, branches, register, charges, settings] = await Promise.all([
    listEligibleSalesmen({ branchId }),
    crm.crmBranch.findMany({ where: { active: 1 }, orderBy: [{ is_default: 'desc' }, { id: 'asc' }] }),
    registers.findOpen(branchId),
    crm.crmMasterRecord.findMany({ where: { collection: 'additional-charges', active: 1 } }),
    crm.crmSetting.findUnique({ where: { key: 'pos_settings' } }),
  ]);
  return res.json({ success: true, salesmen, branches, register, activeRegister: register, additionalCharges: charges.map(flatten), settings: settings?.value || {} });
});
router.get('/bootstrap', can('canView'), start);
router.get('/context', can('canView'), start);

// Billing -------------------------------------------------------------------------------------

router.post('/checkout', can('canCreate'), handle(async (req, res) => {
  const invoice = await checkout(req.body || {}, req.crmUser);
  await audit(req, 'CREATE', 'CrmInvoice', invoice.id, `${invoice.status === 'HOLD' ? 'Held bill' : 'Completed POS checkout'} ${invoice.invoice_no} (₹${invoice.total_amount})`, {
    newValues: { invoice_no: invoice.invoice_no, total_amount: invoice.total_amount, payment_mode: invoice.payment_mode, salesman_name: invoice.salesman_name },
  });
  return res.status(201).json({ invoice, items: invoice.items });
}));

const billAmount = (req) => f.number({ min: 0 }).convert(req.body?.billAmount ?? req.body?.bill_amount ?? 0, 'bill amount');

router.post('/validate-coupon', can('canView'), handle(async (req, res) => {
  const total = billAmount(req);
  const { code, name, discountAmount } = await checkStoreCoupon(crm, {
    code: req.body?.code, lines: [{ quantity: 1, unitPrice: total, lineTotal: total }], customerId: Number(req.body?.customer_id) || undefined, lock: false,
  });
  return res.json({ coupon: { code, name }, discountAmount });
}));

router.post('/validate-voucher', can('canView'), handle(async (req, res) => res.json(await checkVoucher(req.body?.code, billAmount(req)))));

router.get('/holds', can('canView'), handle(async (req, res) => res.json(await listItems(crm.crmInvoice, req.query, { where: { status: 'HOLD' } }))));
router.get('/holds/:id', can('canView'), handle(async (req, res) => res.json({ success: true, ...(await invoices.get(id(req), req.crmUser)) })));
router.delete('/holds/:id', can('canCreate'), handle(async (req, res) => {
  const { invoice } = await invoices.get(id(req), req.crmUser);
  const { count } = await crm.crmInvoice.deleteMany({ where: { id: invoice.id, status: 'HOLD' } });
  if (!count) throw conflict('Only a held bill can be removed.');
  await audit(req, 'DELETE', 'CrmInvoice', invoice.id, `Removed held bill ${invoice.invoice_no}`);
  return res.json({ ok: true });
}));

/** Store credit that customers can spend, mostly from returns. */
router.get('/credit-notes', can('canView'), handle(async (req, res) =>
  res.json(await listItems(crm.crmCustomer, req.query, {
    where: { credit_balance: { gt: 0 } },
    map: (c) => ({ id: c.id, credit_note_no: c.name, customer_id: c.id, customer_name: c.name, balance_amount: c.credit_balance }),
  }))));

// Bills ---------------------------------------------------------------------------------------

router.use('/invoices', invoicesRouter);
router.get('/orders', can('canView'), handle(async (req, res) =>
  res.json({
    success: true,
    ...(await listCombinedPosOrders({ query: req.query, user: req.crmUser, requestId: req.requestId || req.headers?.['x-request-id'] || null })),
  })));
// POS Customer search (uses POS permission so cashiers without Contacts access can search) ---
router.get('/customers/search', can('canView'), handle(async (req, res) => {
  const { crm } = require('../../../database');
  const raw = String(req.query.search ?? req.query.q ?? '').trim();
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  if (raw.length < 2) return res.json({ success: true, items: [] });

  const digits = raw.replace(/\D/g, '');
  const last10 = digits.length > 10 ? digits.slice(-10) : digits;
  const orClauses = [
    { name: { contains: raw, mode: 'insensitive' } },
    { mobile: { contains: raw, mode: 'insensitive' } },
    { email: { contains: raw, mode: 'insensitive' } },
  ];
  if (digits.length >= 2) orClauses.push({ mobile: { contains: last10 } });
  if (/^(?:cust-?)?(\d+)$/i.test(raw)) {
    const matchId = Number(raw.replace(/\D/g, ''));
    if (Number.isInteger(matchId) && matchId > 0) orClauses.push({ id: matchId });
  }

  const rows = await crm.crmCustomer.findMany({
    where: { OR: orClauses },
    orderBy: { id: 'desc' },
    take: limit,
    select: { id: true, name: true, mobile: true, email: true, active: true },
  });

  const items = rows.map((c) => ({
    id: c.id,
    code: `CUST-${c.id}`,
    name: c.name,
    mobile: c.mobile || '',
    email: c.email || '',
    active: c.active,
    source: 'CUSTOMER',
  }));

  // Also include legacy invoice-only customer names/mobiles if not already matched
  const seenKeys = new Set(items.map((c) => `${String(c.name).toLowerCase()}|${String(c.mobile).replace(/\D/g, '')}`));
  const seenNames = new Set(items.map((c) => String(c.name).toLowerCase()));
  const recentInvoices = await crm.crmInvoice.findMany({
    where: { status: 'COMPLETED', customer_name: { contains: raw, mode: 'insensitive' } },
    orderBy: { id: 'desc' },
    take: 30,
    select: { customer_id: true, customer_name: true, adjustments: true },
  });
  for (const inv of recentInvoices) {
    if (inv.customer_id) continue;
    const invName = String(inv.customer_name || '').trim();
    const invMobile = String(inv.adjustments?.customerMobile || '').trim();
    if (!invName) continue;
    const invDigits = invMobile.replace(/\D/g, '');
    const key = `${invName.toLowerCase()}|${invDigits}`;
    if (seenKeys.has(key) || (!invDigits && seenNames.has(invName.toLowerCase()))) continue;
    seenKeys.add(key);
    seenNames.add(invName.toLowerCase());
    items.push({
      id: null,
      code: '',
      name: invName,
      mobile: invMobile,
      email: '',
      active: 1,
      source: 'INVOICE',
    });
    if (items.length >= limit) break;
  }

  return res.json({ success: true, items });
}));

router.get('/exchanges/eligible-bills', can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await exchanges.lookupInvoices(req.query, req.crmUser)) })));
router.get('/exchanges/invoices/:id', can('canView'), handle(async (req, res) =>
  res.json({ success: true, item: await exchanges.getInvoiceForExchange(id(req), req.crmUser) })));
router.get('/exchanges/lookup', can('canView'), handle(async (req, res) =>
  res.json({ success: true, items: await exchanges.lookupInvoicesList(req.query, req.crmUser) })));
router.get('/exchanges', can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await exchanges.listExchanges(req.query)) })));
router.get('/exchanges/:id', can('canView'), handle(async (req, res) =>
  res.json({ success: true, item: await exchanges.getExchange(id(req)) })));
router.post('/exchanges', can('canCreate'), handle(async (req, res) => {
  const result = await exchanges.createExchange(req.body, req.crmUser);
  if (!result.duplicate) {
    await audit(req, 'CREATE', 'CrmMasterRecord', result.item.id, `Processed ${result.item.status} ${result.item.return_id} / ${result.item.exchange_no} against ${result.item.invoice_no}`);
  }
  return res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
}));
router.patch('/exchanges/:id/refund', can('canEdit'), handle(async (req, res) => {
  const item = await exchanges.updateRefundStatus(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Updated refund status of ${item.return_id} to ${item.refund_status}`);
  return res.json({ success: true, item });
}));

// Walk-in Sale Returns (physical POS sales only — excludes Ecommerce/online orders) -----------

router.get('/returns/reasons', can('canView'), handle(async (_req, res) =>
  res.json({ success: true, items: walkinReturns.RETURN_REASONS })));
router.get('/returns/lookup', can('canView'), handle(async (req, res) =>
  res.json({ success: true, items: await walkinReturns.lookupWalkinInvoices(req.query, req.crmUser) })));
router.get('/returns', can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await walkinReturns.listReturns(req.query, req.crmUser)) })));
router.get('/returns/:id', can('canView'), handle(async (req, res) =>
  res.json({ success: true, item: await walkinReturns.getReturn(id(req), req.crmUser) })));
router.post('/returns/direct', can('canCreate'), handle(async (req, res) => {
  const result = await walkinReturns.createDirectReturn(req.body, req.crmUser);
  if (!result.duplicate) {
    await audit(req, 'CREATE', 'CrmMasterRecord', result.item.id, `Processed Direct Product Return ${result.item.return_no} (Refund: ₹${result.item.refund_amount})`);
  }
  return res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
}));
router.post('/returns', can('canCreate'), handle(async (req, res) => {
  const result = req.body?.direct_return
    ? await walkinReturns.createDirectReturn(req.body, req.crmUser)
    : await walkinReturns.createReturn(req.body, req.crmUser);
  if (!result.duplicate) {
    await audit(req, 'CREATE', 'CrmMasterRecord', result.item.id, `Created walk-in return ${result.item.return_no} against ${result.item.invoice_no} (${result.item.status})`);
  }
  return res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
}));
router.post('/returns/:id/approve', can('canEdit'), handle(async (req, res) => {
  const item = await walkinReturns.approveReturn(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Approved walk-in return ${item.return_no}`);
  return res.json({ success: true, item });
}));
router.post('/returns/:id/reject', can('canEdit'), handle(async (req, res) => {
  const item = await walkinReturns.rejectReturn(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Rejected walk-in return ${item.return_no}`);
  return res.json({ success: true, item });
}));
router.patch('/returns/:id/inspect', can('canEdit'), handle(async (req, res) => {
  const item = await walkinReturns.inspectReturn(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Updated inspection on walk-in return ${item.return_no}`);
  return res.json({ success: true, item });
}));
router.post('/returns/:id/refund', can('canEdit'), handle(async (req, res) => {
  const item = await walkinReturns.processRefund(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Processed ${item.refund_method} refund ₹${item.refund_amount} for walk-in return ${item.return_no}`);
  return res.json({ success: true, item });
}));
router.post('/returns/:id/cancel', can('canEdit'), handle(async (req, res) => {
  const item = await walkinReturns.cancelReturn(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmMasterRecord', item.id, `Cancelled walk-in return ${item.return_no}`);
  return res.json({ success: true, item });
}));

// Registers -----------------------------------------------------------------------------------

const REGISTERS = ['/sales-register', '/registers'];
router.get('/banks', can('canView'), handle(async (_req, res) => res.json({ success: true, banks: await registers.listActiveBanks() })));
router.get(REGISTERS, can('canView'), handle(async (req, res) => res.json({ items: await registers.list(req.query, 50, req.crmUser) })));
router.get(REGISTERS.map((path) => `${path}/consolidated-summary`), can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await registers.getConsolidatedSummary(req.query, req.crmUser)) })));
router.get(REGISTERS.map((path) => `${path}/:id/summary`), can('canView'), handle(async (req, res) => {
  const data = await registers.getSummary(id(req), req.crmUser);
  return res.json({ success: true, ...data });
}));
router.post(['/sales-register/open', '/registers', '/registers/open'], can('canCreate'), handle(async (req, res) => {
  const item = await registers.open(req.body, req.crmUser);
  await audit(req, 'CREATE', 'CrmPosRegister', item.id, `Opened the register of ${item.branch_name} with ₹${item.opening_cash}`);
  return res.status(201).json({ item });
}));
router.post(REGISTERS.map((path) => `${path}/:id/temp-close`), can('canCreate'), handle(async (req, res) => {
  const result = await registers.saveTempClose(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmPosRegister', result.register_id, `Saved temporary close snapshot for register #${result.register_id}`, {
    newValues: { physical_drawer_amount: result.draft.physical_drawer_amount, counted_cash: result.draft.counted_cash },
  });
  return res.json({ success: true, ...result });
}));
router.put(REGISTERS.map((path) => `${path}/:id/denominations`), can('canCreate'), handle(async (req, res) => {
  const result = await registers.saveTempClose(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmPosRegister', result.register_id, `Updated cash denominations for register #${result.register_id}`, {
    newValues: { counted_cash: result.draft.counted_cash, denominations: result.draft.denominations },
  });
  return res.json({ success: true, ...result });
}));
router.post(REGISTERS.map((path) => `${path}/:id/close`), can('canCreate'), handle(async (req, res) => {
  const item = await registers.close(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmPosRegister', item.id, `Closed the register of ${item.branch_name}: ₹${item.actual_cash} counted, ₹${item.expected_cash} expected (diff ₹${item.cash_difference})`, {
    newValues: {
      system_cash: item.system_cash,
      counted_cash: item.counted_cash,
      actual_cash: item.actual_cash,
      cash_difference: item.cash_difference,
      bank_transfer: item.bank_transfer,
    },
  });
  return res.json({ success: true, item });
}));
router.post(REGISTERS.map((path) => `${path}/:id/cash-control`), can('canCreate'), handle(async (req, res) => {
  const item = await registers.cashControl(id(req), req.body, req.crmUser);
  await audit(req, 'UPDATE', 'CrmPosRegister', item.register_id, `${item.type === 'CASH_IN' ? 'Added' : 'Took out'} ₹${item.amount} of cash`);
  return res.status(201).json({ item });
}));

// Online orders of the store ------------------------------------------------------------------

/** Staff without a fixed branch say which store's till they are at. */
const atBranch = (req, branchId) => ({ ...req.crmUser, branchId: req.crmUser.branchId || Number(branchId) || null });

router.get('/online-orders', can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await onlineOrders.listOnlineOrders({ query: req.query, user: atBranch(req, req.query.branchId), enforceBranchIsolation: true })) })));
router.get('/online-orders/:id', can('canView'), handle(async (req, res) =>
  res.json({ success: true, ...(await onlineOrders.getOnlineOrderById(req.params.id, { user: atBranch(req, req.query.branchId), enforceBranchIsolation: true })) })));
router.get('/online-orders/:id/load', can('canView'), handle(async (req, res) => {
  const { order, history } = await onlineOrders.getOnlineOrderById(req.params.id, { user: atBranch(req, req.query.branchId), enforceBranchIsolation: true });
  const status = String(order.order_status || '').toUpperCase();
  if (status === 'CANCELLED' || status === 'REJECTED') {
    throw conflict(`Order ${order.order_no} cannot be loaded into POS because its status is ${status}.`);
  }
  const customer = order.customer_id
    ? await crm.crmCustomer.findUnique({
        where: { id: Number(order.customer_id) },
        select: { id: true, name: true, mobile: true, email: true, loyalty_points: true, credit_balance: true },
      })
    : null;
  const total = Math.round((Number(order.grand_total) || 0) * 100) / 100;
  const paid = Math.round((Number(order.paid_amount) || 0) * 100) / 100;
  const rawPay = String(order.payment_status || 'PENDING').toUpperCase();
  const isPaid = rawPay === 'PAID' || (total > 0 && paid >= total);
  const paymentStatus = rawPay === 'REFUNDED' ? 'REFUNDED' : rawPay === 'FAILED' ? 'FAILED' : isPaid ? 'PAID' : paid > 0 ? 'PARTIAL' : rawPay === 'COD_PENDING' ? 'COD_PENDING' : 'PENDING';
  const due = isPaid || paymentStatus === 'REFUNDED' ? 0 : Math.max(0, Math.round((total - paid) * 100) / 100);
  await audit(req, 'POS_LOAD_ONLINE_ORDER', 'OnlineOrder', order.id, `Loaded online order ${order.order_no} into POS billing screen`);
  return res.json({
    success: true,
    eligible: true,
    order,
    history,
    customer: customer || {
      id: order.customer_id || null,
      name: order.customer_name || 'Online Customer',
      mobile: order.customer_mobile || '',
      email: order.customer_email || null,
      loyalty_points: 0,
      credit_balance: 0,
    },
    paymentSummary: {
      payment_mode: String(order.payment_mode || 'COD').toUpperCase(),
      payment_status: paymentStatus,
      is_already_paid: isPaid,
      grand_total: total,
      paid_amount: paid,
      due_amount: due,
      payment_txn_id: order.payment_txn_id || null,
    },
  });
}));
const POS_ALLOWED_STATUSES = ['ACCEPTED_BY_STORE', 'REJECTED'];

function assertPosCanActOnOrder(actor, current) {
  const { ApiError } = require('../../../common/http/errors');
  if (!onlineOrders.isUnrestrictedAdmin(actor) && actor.branchId && Number(current.assigned_branch_id) !== Number(actor.branchId)) {
    throw new ApiError(403, 'Forbidden: This order is no longer assigned to your store.');
  }
  const currentStatus = String(current.order_status || '').toUpperCase();
  if (currentStatus !== 'ASSIGNED_TO_STORE') {
    throw new ApiError(403, `Forbidden: POS can only accept or reject newly assigned orders. Order is currently ${currentStatus}.`);
  }
}

router.patch('/online-orders/:id/status', can('canEdit'), handle(async (req, res) => {
  const { status, reason = null, branchId } = req.body || {};
  const normalized = String(status || '').trim().toUpperCase();
  const actor = atBranch(req, branchId);
  if (!POS_ALLOWED_STATUSES.includes(normalized)) {
    const { ApiError } = require('../../../common/http/errors');
    throw new ApiError(403, 'Forbidden: POS can only Accept or Reject assigned orders. Dispatch and delivery lifecycle are managed by central Admin.');
  }
  const { order: current } = await onlineOrders.getOnlineOrderById(req.params.id, { user: actor, enforceBranchIsolation: false });
  assertPosCanActOnOrder(actor, current);
  const result = await onlineOrders.updateOrderStatus(req.params.id, { status: normalized, reason }, { actor, requestId: req.requestId, enforceBranchIsolation: true });
  await audit(req, 'POS_ORDER_STATUS', 'OnlineOrder', result.order.id, `POS updated order ${result.order.order_no} to ${result.order.order_status}`, { newValues: { order_status: result.order.order_status, reason } });
  return res.json({ success: true, ...result });
}));

router.post('/orders/:id/accept', can('canEdit'), handle(async (req, res) => {
  const actor = atBranch(req, req.body?.branchId);
  const { order: current } = await onlineOrders.getOnlineOrderById(req.params.id, { user: actor, enforceBranchIsolation: false });
  assertPosCanActOnOrder(actor, current);
  const result = await onlineOrders.updateOrderStatus(req.params.id, { status: 'ACCEPTED_BY_STORE' }, { actor, requestId: req.requestId, enforceBranchIsolation: true });
  await audit(req, 'POS_ORDER_ACCEPT', 'OnlineOrder', result.order.id, `POS store accepted order ${result.order.order_no}`);
  return res.json({ success: true, message: 'Order accepted successfully', ...result });
}));

router.post('/orders/:id/reject', can('canEdit'), handle(async (req, res) => {
  const actor = atBranch(req, req.body?.branchId);
  const reason = String(req.body?.reason || '').trim();
  if (!reason) {
    const { badRequest } = require('../../../common/http/errors');
    throw badRequest('Rejection reason is required.');
  }
  const { order: current } = await onlineOrders.getOnlineOrderById(req.params.id, { user: actor, enforceBranchIsolation: false });
  assertPosCanActOnOrder(actor, current);
  const result = await onlineOrders.updateOrderStatus(req.params.id, { status: 'REJECTED', reason }, { actor, requestId: req.requestId, enforceBranchIsolation: true });
  await audit(req, 'POS_ORDER_REJECT', 'OnlineOrder', result.order.id, `POS store rejected order ${result.order.order_no}: ${reason}`);
  return res.json({ success: true, message: 'Order rejected successfully', ...result });
}));

router.post('/online-orders/:id/handover', can('canEdit'), handle(async (_req, _res) => {
  const { ApiError } = require('../../../common/http/errors');
  throw new ApiError(403, 'Forbidden: POS cannot dispatch or hand over orders. Dispatch and delivery lifecycle are managed by central Admin.');
}));

/** Collects an outstanding balance on an existing online order without creating a duplicate POS invoice. */
router.post('/online-orders/:id/collect-payment', can('canEdit'), handle(async (req, res) => {
  const { crmTransaction } = require('../../../database');
  const { badRequest } = require('../../../common/http/errors');
  const actor = atBranch(req, req.body?.branchId);
  const mode = String(req.body?.payment_mode || req.body?.paymentMode || 'ONLINE').trim().toUpperCase();
  if (!['ONLINE', 'CASH', 'UPI', 'CARD'].includes(mode)) throw badRequest('Payment mode must be ONLINE, CASH, UPI, or CARD.');

  const result = await crmTransaction(async (tx) => {
    const order = await onlineOrders.lockOrder(tx, req.params.id);
    if (!onlineOrders.isUnrestrictedAdmin(actor) && actor.branchId && Number(order.assigned_branch_id) !== Number(actor.branchId)) {
      throw conflict('Not authorized to collect payment for an order assigned to another branch.');
    }
    const status = String(order.order_status || '').toUpperCase();
    if (status === 'CANCELLED' || status === 'REJECTED') {
      throw conflict(`Cannot collect payment for a ${status} order.`);
    }
    const totalP = Math.round((Number(order.grand_total) || 0) * 100);
    const paidP = Math.max(0, Math.round((Number(order.paid_amount) || 0) * 100));
    const dueP = Math.max(0, totalP - paidP);
    const idempotencyKey = String(req.body?.idempotencyKey || req.headers?.['x-idempotency-key'] || '').trim().slice(0, 120) || null;
    if (idempotencyKey) {
      const prior = await tx.onlineOrderAssignmentHistory.findFirst({
        where: { order_id: order.id, action: 'PAYMENT_COLLECTED', request_id: idempotencyKey },
      });
      if (prior) {
        return {
          duplicate: true,
          order,
          paymentSummary: {
            payment_mode: String(order.payment_mode || mode).toUpperCase(),
            payment_status: String(order.payment_status || 'PAID').toUpperCase(),
            is_already_paid: dueP <= 0 || String(order.payment_status || '').toUpperCase() === 'PAID',
            grand_total: totalP / 100,
            paid_amount: paidP / 100,
            due_amount: dueP / 100,
            payment_txn_id: order.payment_txn_id || null,
          },
        };
      }
    }
    if (dueP <= 0 || String(order.payment_status || '').toUpperCase() === 'PAID') {
      throw conflict(`Order ${order.order_no} is already fully paid.`);
    }

    const rawAmt = req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== ''
      ? Number(req.body.amount)
      : dueP / 100;
    const amtP = Math.round(rawAmt * 100);
    if (!Number.isFinite(rawAmt) || amtP <= 0) throw badRequest('Payment amount must be greater than zero.');
    if (amtP > dueP) throw badRequest(`Payment amount cannot exceed the outstanding balance of ₹${(dueP / 100).toFixed(2)}.`);

    const nextPaidP = paidP + amtP;
    const nextDueP = totalP - nextPaidP;
    const nextPaymentStatus = nextDueP <= 0 ? 'PAID' : 'PARTIAL';
    const txnRef = String(req.body?.paymentTxnId || req.body?.referenceNo || '').trim().slice(0, 120)
      || order.payment_txn_id
      || `POS-${order.order_no}-${Date.now().toString(36).toUpperCase()}`;

    const updated = await tx.onlineOrder.update({
      where: { id: order.id },
      data: {
        paid_amount: nextPaidP / 100,
        payment_status: nextPaymentStatus,
        payment_mode: mode,
        payment_txn_id: txnRef,
      },
    });
    const targetBranchId = order.assigned_branch_id || actor.branchId || null;
    const openReg = await tx.crmPosRegister.findFirst({
      where: { status: 'OPEN', ...(targetBranchId ? { branch_id: Number(targetBranchId) } : {}) },
      orderBy: { id: 'desc' },
    });
    if (openReg) {
      if (mode === 'CASH') {
        await tx.crmPosRegister.update({
          where: { id: openReg.id },
          data: { expected_cash: { increment: amtP / 100 } },
        });
      }
      await tx.crmCashControlLog.create({
        data: {
          register_id: openReg.id,
          type: 'ECOMMERCE_PAYMENT',
          amount: amtP / 100,
          notes: JSON.stringify({
            order_id: order.id,
            order_no: order.order_no,
            payment_mode: mode,
            payment_status: nextPaymentStatus,
            payment_txn_id: txnRef,
            branch_id: targetBranchId,
            collected_by_id: actor?.id ?? null,
            collected_by: actor?.name || 'Staff',
            collected_at: new Date().toISOString(),
          }),
        },
      });
    }
    await onlineOrders.recordHistory(tx, order, {
      action: 'PAYMENT_COLLECTED',
      newStatus: order.order_status, // Keep order status separate from payment status.
      reason: `Collected ₹${(amtP / 100).toFixed(2)} via ${mode} · Ref: ${txnRef} (payment status: ${nextPaymentStatus})`,
      actor,
      requestId: idempotencyKey || req.requestId,
    });
    await tx.crmNotification.create({
      data: {
        title: `Online Payment ${nextPaymentStatus}: ${order.order_no}`,
        message: `₹${(amtP / 100).toFixed(2)} confirmed via ${mode} (Ref: ${txnRef}). Outstanding: ₹${(nextDueP / 100).toFixed(2)}.`,
        type: 'ONLINE_ORDER_PAYMENT',
      },
    });
    return {
      duplicate: false,
      order: updated,
      paymentSummary: {
        payment_mode: mode,
        payment_status: nextPaymentStatus,
        is_already_paid: nextDueP <= 0,
        grand_total: totalP / 100,
        paid_amount: nextPaidP / 100,
        due_amount: nextDueP / 100,
        payment_txn_id: txnRef,
      },
    };
  });

  await audit(req, 'POS_COLLECT_ONLINE_PAYMENT', 'OnlineOrder', result.order.id, `Collected payment via ${mode} for online order ${result.order.order_no} (paid ₹${result.paymentSummary.paid_amount}, due ₹${result.paymentSummary.due_amount})`);
  return res.json({ success: true, ...result });
}));

module.exports = router;
