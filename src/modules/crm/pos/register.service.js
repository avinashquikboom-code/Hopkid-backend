/** Cash registers: opening, summary, temporary close, closing and cash put in or taken out. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const { resolveBranch } = require('../../inventory/stock.service');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');

const DENOMINATIONS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 2000];
const toPaise = (value) => Math.round((Number(value) || 0) * 100);
const fromPaise = (paise) => Math.round(paise) / 100;
const PAY_LATER_MODES = ['CREDIT', 'PAY_LATER', 'PAY LATER'];
const ECOM_MODES = ['ONLINE', 'ECOMMERCE', 'RAZORPAY'];

const inBranch = (branch) => ({ OR: [{ branch_id: branch.id }, { branch_id: null, branch_name: branch.name }] });
const openRegister = (tx, branch) => tx.crmPosRegister.findFirst({ where: { status: 'OPEN', ...inBranch(branch) }, orderBy: { id: 'desc' } });

const canViewAllStores = (user) => {
  if (!user) return false;
  if (isUnrestrictedAdmin(user)) return true;
  const role = String(user.roleName || user.role || '').toLowerCase();
  return role.includes('warehouse') || role.includes('ho manager') || role.includes('ho_manager') || role.includes('head office');
};

function assertRegisterBranchAccess(register, user) {
  if (!user || isUnrestrictedAdmin(user)) return;
  if (!user.branchId || !register.branch_id || Number(register.branch_id) !== Number(user.branchId)) {
    throw forbidden('Not authorized to access or close a register from another branch.');
  }
}

function normalizeDenominations(raw) {
  const result = {};
  let total = 0;
  const input = raw && typeof raw === 'object' ? raw : {};
  for (const d of DENOMINATIONS) {
    const val = input[d] ?? input[String(d)] ?? 0;
    const count = val === '' || val === null || val === undefined ? 0 : Number(val);
    if (!Number.isInteger(count) || count < 0 || count > 1_000_000) {
      throw badRequest(`Invalid note count for ₹${d}. Must be a non-negative whole number.`);
    }
    result[String(d)] = count;
    total += d * count;
  }
  return { counts: result, total: money(total) };
}

function parseJsonSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function listActiveBanks(tx = crm) {
  const rows = await tx.crmMasterRecord.findMany({
    where: { collection: 'banks', active: 1 },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    account_number: b.data?.account_number || b.data?.accountNumber || null,
    ifsc: b.data?.ifsc || null,
    current_balance: money(Number(b.data?.current_balance || 0)),
  }));
}

/** Sales per payment type of each register (used by register list). */
async function salesOf(ids) {
  if (!ids.length) return new Map();
  const { rows } = await crmPool.query(
    `SELECT i.register_id AS id, UPPER(p->>'payment_mode') AS mode, SUM((p->>'amount')::float) AS amount
     FROM "CrmInvoice" i, jsonb_array_elements(COALESCE(i.adjustments->'payments', '[]')) p
     WHERE i.register_id = ANY($1::int[]) AND i.status = 'COMPLETED' GROUP BY 1, 2`,
    [ids]
  );
  const sales = new Map();
  for (const { id, mode, amount } of rows) sales.set(id, { ...sales.get(id), [mode]: money(amount) });
  return sales;
}

async function present(registers) {
  const sales = await salesOf(registers.map((r) => r.id));
  return registers.map((r) => {
    const s = sales.get(r.id) || {};
    const totalSales = money(Object.values(s).reduce((sum, v) => sum + (Number(v) || 0), 0));
    return {
      ...r,
      register_no: `REG-${String(r.id).padStart(4, '0')}`,
      cash_sales: s.CASH || 0,
      upi_sales: s.UPI || 0,
      card_sales: s.CARD || 0,
      total_sales: totalSales,
      cash_difference: r.actual_cash === null ? null : money(r.actual_cash - r.expected_cash),
    };
  });
}

async function list(query = {}, take = 50, user = null) {
  const allowAll = !user || canViewAllStores(user);
  const requestedBranchId = Number(query.branchId ?? query.branch_id) || null;
  if (!allowAll && user?.branchId && requestedBranchId && requestedBranchId !== Number(user.branchId)) {
    throw forbidden('Not authorized to view registers from another store.');
  }
  const branchId = !allowAll && user?.branchId ? Number(user.branchId) : requestedBranchId;
  const and = [];
  if (branchId > 0) and.push({ branch_id: branchId });
  const status = String(query.status || '').trim().toUpperCase();
  if (status && status !== 'ALL') and.push({ status });
  const search = String(query.search || '').trim();
  if (search) {
    and.push({
      OR: [
        { register_name: { contains: search, mode: 'insensitive' } },
        { branch_name: { contains: search, mode: 'insensitive' } },
        { opened_by: { contains: search, mode: 'insensitive' } },
        { closed_by: { contains: search, mode: 'insensitive' } },
      ],
    });
  }
  const cashier = String(query.cashier || '').trim();
  if (cashier && cashier !== 'ALL') and.push({ opened_by: { contains: cashier, mode: 'insensitive' } });
  if (query.startDate) {
    const d = new Date(String(query.startDate));
    if (!Number.isNaN(d.getTime())) and.push({ opened_at: { gte: d } });
  }
  if (query.endDate) {
    const d = new Date(`${String(query.endDate)}T23:59:59.999Z`);
    if (!Number.isNaN(d.getTime())) and.push({ opened_at: { lte: d } });
  }
  const where = and.length > 0 ? { AND: and } : {};
  const limit = Math.min(200, Math.max(1, Number(query.limit) || take));
  return present(await crm.crmPosRegister.findMany({ where, orderBy: { id: 'desc' }, take: limit }));
}

async function findOpen(branchId) {
  const register = branchId
    ? await openRegister(crm, await resolveBranch(crm, branchId))
    : (await crm.crmPosRegister.findMany({ orderBy: { id: 'desc' }, take: 200 })).find((r) => r.status === 'OPEN');
  return register ? (await present([register]))[0] : null;
}

/** What the summaries of these registers are worked out from. One query per table, however many registers there are. */
async function loadSessions(tx, registers) {
  if (!registers.length) return new Map();
  const now = new Date();
  const sessions = registers.map((register) => ({ register, branchId: Number(register.branch_id) || null, since: register.opened_at, until: register.closed_at || now }));
  const ids = registers.map((r) => r.id);
  const branchIds = [...new Set(sessions.map((s) => s.branchId).filter(Boolean))];
  const period = {
    gte: new Date(Math.min(...sessions.map((s) => s.since))),
    lte: new Date(Math.max(...sessions.map((s) => s.until))),
  };

  const [invoices, cashLogs, expenses, payments, returnRecords] = await Promise.all([
    // Only the parts of `adjustments` that count: the rest of it is much larger.
    tx.$queryRaw`
      SELECT id, register_id, branch_id, status, payment_mode, total_amount, paid_amount, due_amount,
             jsonb_build_object('payments', adjustments->'payments', 'redeemedLoyalty', adjustments->'redeemedLoyalty', 'redeemedCredits', adjustments->'redeemedCredits') AS adjustments
      FROM "CrmInvoice" WHERE register_id = ANY(${ids}::int[])`,
    tx.crmCashControlLog.findMany({
      where: { register_id: { in: ids } },
      orderBy: { id: 'desc' },
    }),
    branchIds.length
      ? tx.crmExpense.findMany({
          where: { branch_id: { in: branchIds }, createdAt: period },
          select: { branch_id: true, createdAt: true, amount: true, payment_mode: true },
        })
      : [],
    branchIds.length
      ? tx.crmPayment.findMany({
          where: { branch_id: { in: branchIds }, createdAt: period },
          select: { branch_id: true, createdAt: true, party_type: true, txn_type: true, amount: true, payment_mode: true },
        })
      : [],
    tx.$queryRaw`
      SELECT id, collection, "createdAt", data - 'returned_items' - 'exchange_items' - 'new_items' - 'items' AS data
      FROM "CrmMasterRecord" WHERE collection IN ('sale_returns', 'exchanges') AND "createdAt" BETWEEN ${period.gte} AND ${period.lte} ORDER BY id`,
  ]);

  const during = ({ since, until }) => (row) => row.createdAt >= since && row.createdAt <= until;
  return new Map(
    sessions.map((session) => {
      const { register, branchId } = session;
      const inSession = during(session);
      const ofBranch = (row) => branchId && row.branch_id === branchId && inSession(row);
      return [register.id, {
        invoices: invoices.filter((i) => i.register_id === register.id && (!branchId || i.branch_id === branchId)),
        cashLogs: cashLogs.filter((log) => log.register_id === register.id),
        expenses: expenses.filter(ofBranch),
        payments: payments.filter(ofBranch),
        returnRecords: returnRecords.filter(inSession),
      }];
    })
  );
}

const computeSummary = async (tx, register) => summarise(register, (await loadSessions(tx, [register])).get(register.id));

/** Authoritative payment & cash calculation for a register session from real PostgreSQL records. */
function summarise(register, { invoices, cashLogs, expenses, payments, returnRecords }) {
  const branchId = Number(register.branch_id) || null;

  let grossSalesP = 0;
  let cashPaymentP = 0;
  let cardPaymentP = 0;
  let upiPaymentP = 0;
  let ecommercePaymentP = 0;
  let walletPaymentP = 0;
  let payLaterP = 0;
  let salesReturnP = 0;
  let cashRefundP = 0;
  let bankRefundP = 0;
  let upiRefundP = 0;
  let storeCreditRefundP = 0;
  let pointsRedeemedP = 0;
  let creditNoteRedeemedP = 0;

  for (const inv of invoices) {
    const status = String(inv.status || '').toUpperCase();
    const adj = inv.adjustments && typeof inv.adjustments === 'object' ? inv.adjustments : {};
    const totalP = toPaise(inv.total_amount);
    const paidP = Math.max(0, toPaise(inv.paid_amount));
    const dueP = Math.max(0, toPaise(inv.due_amount));
    const splitPayments = Array.isArray(adj.payments) ? adj.payments : [];

    if (status === 'CANCELLED') {
      salesReturnP += totalP;
      // Only refund actually paid amounts (never treat unpaid due/pay-later as cash refunded).
      if (splitPayments.length > 0) {
        for (const p of splitPayments) {
          const mode = String(p?.payment_mode || '').toUpperCase();
          const amtP = Math.max(0, toPaise(p?.amount));
          if (amtP <= 0) continue;
          if (mode === 'CASH') cashRefundP += amtP;
          else if (mode === 'UPI') upiRefundP += amtP;
          else if (mode === 'WALLET' || mode === 'STORE_CREDIT') storeCreditRefundP += amtP;
          else if (!PAY_LATER_MODES.includes(mode)) bankRefundP += amtP;
        }
      } else if (paidP > 0) {
        const mode = String(inv.payment_mode || '').toUpperCase();
        if (mode === 'CASH') cashRefundP += paidP;
        else if (mode === 'UPI') upiRefundP += paidP;
        else if (mode === 'WALLET' || mode === 'STORE_CREDIT') storeCreditRefundP += paidP;
        else if (!PAY_LATER_MODES.includes(mode)) bankRefundP += paidP;
      }
      continue;
    }
    if (status !== 'COMPLETED') continue;

    grossSalesP += totalP;
    pointsRedeemedP += Math.max(0, toPaise(adj.redeemedLoyalty));
    creditNoteRedeemedP += Math.max(0, toPaise(adj.redeemedCredits));

    if (splitPayments.length > 0) {
      let splitPayLaterAdded = 0;
      for (const p of splitPayments) {
        const mode = String(p?.payment_mode || '').toUpperCase();
        const amtP = Math.max(0, toPaise(p?.amount));
        if (amtP <= 0) continue;
        if (mode === 'CASH') cashPaymentP += amtP;
        else if (mode === 'CARD') cardPaymentP += amtP;
        else if (mode === 'UPI') upiPaymentP += amtP;
        else if (mode === 'WALLET') walletPaymentP += amtP;
        else if (ECOM_MODES.includes(mode)) ecommercePaymentP += amtP;
        else if (PAY_LATER_MODES.includes(mode)) {
          payLaterP += amtP;
          splitPayLaterAdded += amtP;
        }
      }
      // Capture any remaining unpaid balance on partially paid split invoices without double counting.
      if (dueP > 0 && splitPayLaterAdded === 0) {
        payLaterP += dueP;
      }
    } else {
      const mode = String(inv.payment_mode || 'CASH').toUpperCase();
      if (mode === 'CASH') cashPaymentP += paidP;
      else if (mode === 'CARD') cardPaymentP += paidP;
      else if (mode === 'UPI') upiPaymentP += paidP;
      else if (mode === 'WALLET') walletPaymentP += paidP;
      else if (ECOM_MODES.includes(mode)) ecommercePaymentP += paidP;
      else if (PAY_LATER_MODES.includes(mode)) payLaterP += Math.max(0, totalP - paidP);
      if (dueP > 0 && !PAY_LATER_MODES.includes(mode)) payLaterP += dueP;
    }
  }

  // Include completed Walk-in Sale Returns & Sales Exchanges belonging to this branch/register session.
  // Track seen return refs to guarantee no duplicate counting.
  const seenReturnRefs = new Set();
  for (const rec of returnRecords) {
    const d = rec.data && typeof rec.data === 'object' ? rec.data : {};
    const status = String(d.status || '').toUpperCase();
    const refundStatus = String(d.refund_status || '').toUpperCase();

    // Exclude draft, cancelled, rejected, pending-approval, or failed records
    if (['DRAFT', 'CANCELLED', 'REJECTED', 'PENDING_APPROVAL', 'FAILED'].includes(status)) continue;
    if (['CANCELLED', 'FAILED'].includes(refundStatus)) continue;

    // Match register session directly if recorded (and same branch when known); otherwise strictly require matching branch_id
    const matchesRegister =
      d.register_id &&
      Number(d.register_id) === Number(register.id) &&
      (!branchId || !d.branch_id || Number(d.branch_id) === Number(branchId));
    const matchesBranch = !d.register_id && !!branchId && Number(d.branch_id) === Number(branchId);
    if (!matchesRegister && !matchesBranch) continue;

    const refKey = `${rec.collection}:${d.return_no || d.return_id || rec.id}`;
    if (seenReturnRefs.has(refKey)) continue;
    seenReturnRefs.add(refKey);

    if (rec.collection === 'sale_returns') {
      // Only count posted/refunded walk-in returns
      if (!['COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(status) && !['REFUNDED', 'PARTIALLY_REFUNDED'].includes(refundStatus)) {
        continue;
      }
      const retAmtP = Math.max(0, toPaise(d.refund_amount || d.eligible_refund_amount || 0));
      salesReturnP += retAmtP;
      const rMethod = String(d.refund_method || '').toUpperCase();
      if (rMethod === 'CASH') cashRefundP += retAmtP;
      else if (rMethod === 'UPI') upiRefundP += retAmtP;
      else if (rMethod === 'STORE_CREDIT' || rMethod === 'WALLET') storeCreditRefundP += retAmtP;
      else if (rMethod) bankRefundP += retAmtP;
    } else if (rec.collection === 'exchanges') {
      const retAmtP = Math.max(0, toPaise(d.return_amount || 0));
      salesReturnP += retAmtP;
      const refundAmtP = Math.max(0, toPaise(d.refund_amount || 0));
      if (refundAmtP > 0 && ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(refundStatus)) {
        const rMethod = String(d.refund_method || '').toUpperCase();
        if (rMethod === 'CASH') cashRefundP += refundAmtP;
        else if (rMethod === 'UPI') upiRefundP += refundAmtP;
        else if (rMethod === 'STORE_CREDIT' || rMethod === 'WALLET') storeCreditRefundP += refundAmtP;
        else if (rMethod) bankRefundP += refundAmtP;
      }
      // If exchange generated additional payment, record it in Gross Sales & payment mode
      const addPayP = Math.max(0, toPaise(d.additional_payment || 0));
      if (addPayP > 0) {
        grossSalesP += addPayP;
        const pMode = String(d.payment_mode || 'CASH').toUpperCase();
        if (pMode === 'CASH') cashPaymentP += addPayP;
        else if (pMode === 'UPI') upiPaymentP += addPayP;
        else if (pMode === 'CARD') cardPaymentP += addPayP;
      }
    }
  }

  let addedCashP = 0;
  let withdrawalP = 0;
  let savedDraft = null;
  for (const log of cashLogs) {
    if (log.type === 'CASH_IN') addedCashP += Math.max(0, toPaise(log.amount));
    else if (log.type === 'CASH_OUT') {
      // Avoid double counting Walk-in Sale Return cash refunds that are already in cashRefundP
      const meta = parseJsonSafe(log.notes);
      if (meta && String(meta.source || '').toUpperCase() === 'WALKIN_SALE_RETURN') continue;
      withdrawalP += Math.max(0, toPaise(log.amount));
    }
    else if (log.type === 'ECOMMERCE_PAYMENT') {
      // Online order payments collected during this register session:
      // counted in Ecommerce Payment and Gross Sales, NEVER in physical Cash in Drawer unless paid in CASH.
      const amtP = Math.max(0, toPaise(log.amount));
      const meta = parseJsonSafe(log.notes);
      ecommercePaymentP += amtP;
      grossSalesP += amtP;
      if (meta && String(meta.payment_mode || '').toUpperCase() === 'CASH') {
        cashPaymentP += amtP;
      }
    }
    else if (log.type === 'TEMP_CLOSE' && !savedDraft) savedDraft = parseJsonSafe(log.notes);
  }

  let expenseP = 0;
  let cashExpenseP = 0;
  for (const exp of expenses) {
    const amtP = Math.max(0, toPaise(exp.amount));
    expenseP += amtP;
    if (String(exp.payment_mode || '').toUpperCase() === 'CASH') cashExpenseP += amtP;
  }

  let payLaterReceivedP = 0;
  let cashPayLaterReceivedP = 0;
  let purchasePaymentP = 0;
  let cashPurchasePaymentP = 0;
  for (const p of payments) {
    const amtP = Math.max(0, toPaise(p.amount));
    const isCash = String(p.payment_mode || '').toUpperCase() === 'CASH';
    if (p.party_type === 'CUSTOMER' && p.txn_type === 'RECEIPT') {
      payLaterReceivedP += amtP;
      if (isCash) cashPayLaterReceivedP += amtP;
    } else if (p.party_type === 'SUPPLIER' && p.txn_type === 'PAYMENT') {
      purchasePaymentP += amtP;
      if (isCash) cashPurchasePaymentP += amtP;
    }
  }

  const openingCashP = toPaise(register.opening_cash);
  // Authoritative decimal-safe System Cash (physical drawer cash movements only):
  // Opening Cash + Cash Sales + Cash Added + Cash PayLater Receipts
  // - Cash Refunds - Cash Withdrawals - Cash Expenses - Cash Purchase Payments
  const systemCashP =
    openingCashP +
    cashPaymentP +
    addedCashP +
    cashPayLaterReceivedP -
    cashRefundP -
    withdrawalP -
    cashExpenseP -
    cashPurchasePaymentP;

  const netSalesP = Math.max(0, grossSalesP - salesReturnP);

  return {
    opening_cash: fromPaise(openingCashP),
    added_cash: fromPaise(addedCashP),
    cash_payment: fromPaise(cashPaymentP),
    card_payment: fromPaise(cardPaymentP),
    upi_payment: fromPaise(upiPaymentP),
    ecommerce_payment: fromPaise(ecommercePaymentP),
    wallet_payment: fromPaise(walletPaymentP),
    sales_return: fromPaise(salesReturnP),
    cash_refund: fromPaise(cashRefundP),
    bank_refund: fromPaise(bankRefundP),
    upi_refund: fromPaise(upiRefundP),
    store_credit_refund: fromPaise(storeCreditRefundP),
    points_redeemed: fromPaise(pointsRedeemedP),
    credit_note_redeemed: fromPaise(creditNoteRedeemedP),
    credit_note_given: 0,
    pay_later: fromPaise(payLaterP),
    pay_later_received: fromPaise(payLaterReceivedP),
    cash_pay_later_received: fromPaise(cashPayLaterReceivedP),
    expense: fromPaise(expenseP),
    cash_expense: fromPaise(cashExpenseP),
    purchase_payment: fromPaise(purchasePaymentP),
    cash_purchase_payment: fromPaise(cashPurchasePaymentP),
    withdrawal: fromPaise(withdrawalP),
    gross_sales: fromPaise(grossSalesP),
    net_sales: fromPaise(netSalesP),
    total_sales: fromPaise(netSalesP),
    system_cash: fromPaise(systemCashP),
    savedDraft,
  };
}

async function getSummary(id, user) {
  const register = await crm.crmPosRegister.findUnique({ where: { id } });
  if (!register) throw notFound('Register not found');
  assertRegisterBranchAccess(register, user);

  const [{ savedDraft, ...paymentSummary }, banks] = await Promise.all([
    computeSummary(crm, register),
    listActiveBanks(crm),
  ]);

  const registerView = {
    ...register,
    register_no: `REG-${String(register.id).padStart(4, '0')}`,
    expected_cash: paymentSummary.system_cash,
  };

  return {
    register: registerView,
    paymentSummary,
    banks,
    savedDraft,
  };
}

const open = (body, user) =>
  crmTransaction(async (tx) => {
    const input = parseFields(body, {
      register_name: f.string({ max: 80, default: 'Main Till' }),
      branch_id: f.int({ min: 1 }),
      branch_name: f.string({ max: 150 }),
      opening_cash: f.number({ required: true, min: 0 }),
      remarks: f.string({ max: 500, nullable: true }),
      notes: f.string({ max: 500, nullable: true }),
    });
    const unrestricted = isUnrestrictedAdmin(user);
    const trustedBranchId = !unrestricted && user?.branchId ? Number(user.branchId) : input.branch_id || user?.branchId;
    const named = unrestricted && !input.branch_id && input.branch_name
      ? await tx.crmBranch.findFirst({ where: { name: { equals: input.branch_name, mode: 'insensitive' } } })
      : null;
    const branch = named || (await resolveBranch(tx, trustedBranchId));
    await tx.$queryRaw`SELECT id FROM "CrmBranch" WHERE id = ${branch.id} FOR UPDATE`;
    if (await openRegister(tx, branch)) throw conflict(`${branch.name} already has an open register. Close it first.`);
    const openingCash = money(input.opening_cash);
    const remarks = String(input.remarks ?? input.notes ?? '').trim() || null;
    const created = await tx.crmPosRegister.create({
      data: {
        register_name: input.register_name,
        branch_id: branch.id,
        branch_name: branch.name,
        opened_by: user.name,
        opening_cash: openingCash,
        expected_cash: openingCash,
      },
    });
    await tx.crmCashControlLog.create({
      data: {
        register_id: created.id,
        type: 'OPENING_CASH',
        amount: openingCash,
        notes: remarks,
      },
    });
    return created;
  });

async function lockOpen(tx, id, user) {
  await tx.$queryRaw`SELECT id FROM "CrmPosRegister" WHERE id = ${id} FOR UPDATE`;
  const register = await tx.crmPosRegister.findUnique({ where: { id } });
  if (!register) throw notFound('Register not found');
  assertRegisterBranchAccess(register, user);
  if (register.status !== 'OPEN') throw conflict('This register is already closed.');
  return register;
}

const saveTempClose = (id, body, user) =>
  crmTransaction(async (tx) => {
    const register = await lockOpen(tx, id, user);
    const { counts: denominations, total: countedCash } = normalizeDenominations(body?.denominations);
    const physicalAmount = body?.physical_drawer_amount !== undefined && body?.physical_drawer_amount !== ''
      ? money(Math.max(0, Number(body.physical_drawer_amount) || 0))
      : countedCash;
    const bankId = Number(body?.bank_id) > 0 ? Number(body.bank_id) : null;
    const bankTransferAmount = Math.max(0, money(Number(body?.bank_transfer_amount || 0)));
    const closingNote = String(body?.closing_note || '').trim().slice(0, 1000) || null;

    const draft = {
      denominations,
      counted_cash: countedCash,
      physical_drawer_amount: physicalAmount,
      bank_id: bankId,
      bank_transfer_amount: bankTransferAmount,
      closing_note: closingNote,
      saved_by: user.name,
      saved_at: new Date().toISOString(),
    };

    await tx.crmCashControlLog.create({
      data: {
        register_id: register.id,
        type: 'TEMP_CLOSE',
        amount: physicalAmount,
        notes: JSON.stringify(draft),
      },
    });

    return { register_id: register.id, status: register.status, draft };
  });

const close = (id, body, user) =>
  crmTransaction(async (tx) => {
    const register = await lockOpen(tx, id, user);
    const rawActual = body?.physical_drawer_amount ?? body?.actual_cash;
    const actualCash = Number(rawActual);
    if (rawActual === undefined || rawActual === null || rawActual === '' || !Number.isFinite(actualCash) || actualCash < 0) {
      throw badRequest('Physical drawer amount is required and must be non-negative.');
    }
    if (body?.confirm_close === false) {
      throw badRequest('Please confirm register close before submitting.');
    }

    const { counts: denominations, total: countedFromDenoms } = body?.denominations
      ? normalizeDenominations(body.denominations)
      : { counts: null, total: money(actualCash) };

    const bankTransferAmount = money(Math.max(0, Number(body?.bank_transfer_amount || 0)));
    const bankId = Number(body?.bank_id) > 0 ? Number(body.bank_id) : null;
    if (bankTransferAmount > 0 && !bankId) {
      throw badRequest('Please select a bank account for the bank transfer amount.');
    }

    let transferredBank = null;
    if (bankTransferAmount > 0 && bankId) {
      await tx.$queryRaw`SELECT id FROM "CrmMasterRecord" WHERE id = ${bankId} FOR UPDATE`;
      const bank = await tx.crmMasterRecord.findFirst({ where: { id: bankId, collection: 'banks', active: 1 } });
      if (!bank) throw badRequest('Selected bank account is inactive or does not exist.');
      await tx.crmMasterRecord.update({
        where: { id: bank.id },
        data: { data: { ...bank.data, current_balance: money(Number(bank.data?.current_balance || 0) + bankTransferAmount) } },
      });
      transferredBank = { id: bank.id, name: bank.name, amount: bankTransferAmount };
    }

    const { savedDraft: _ignored, ...summary } = await computeSummary(tx, register);
    const systemCash = summary.system_cash;
    const finalActual = fromPaise(toPaise(actualCash));
    const difference = fromPaise(toPaise(finalActual) - toPaise(systemCash));
    const closingNote = String(body?.closing_note || body?.notes || '').trim().slice(0, 1000) || null;
    const closedAt = new Date();

    const updated = await tx.crmPosRegister.update({
      where: { id },
      data: {
        status: 'CLOSED',
        actual_cash: finalActual,
        expected_cash: systemCash,
        closed_by: user.name,
        closed_at: closedAt,
      },
    });

    // Archive active held bills belonging to this closed register session so they
    // never leak into the next day's fresh session (historical rows are preserved).
    await tx.crmInvoice.updateMany({
      where: {
        status: 'HOLD',
        ...(register.branch_id ? { branch_id: register.branch_id } : {}),
        createdAt: { gte: register.opened_at },
      },
      data: {
        status: 'EXPIRED_HOLD',
        notes: `Archived on register close #${register.id} at ${closedAt.toISOString()}`,
      },
    });

    await tx.crmCashControlLog.create({
      data: {
        register_id: register.id,
        type: 'CLOSE_REGISTER',
        amount: finalActual,
        notes: JSON.stringify({
          system_cash: systemCash,
          counted_cash: countedFromDenoms,
          physical_drawer_amount: finalActual,
          difference,
          denominations,
          bank_transfer: transferredBank,
          closing_note: closingNote,
          closed_by_id: user.id ?? null,
          closed_by: user.name,
          branch_id: register.branch_id,
          closed_at: closedAt.toISOString(),
        }),
      },
    });

    return {
      ...updated,
      register_no: `REG-${String(updated.id).padStart(4, '0')}`,
      system_cash: systemCash,
      counted_cash: countedFromDenoms,
      cash_difference: difference,
      bank_transfer: transferredBank,
      summary,
    };
  });

const cashControl = (id, body, user) =>
  crmTransaction(async (tx) => {
    const input = parseFields(body, {
      type: f.oneOf(['CASH_IN', 'CASH_OUT'], { required: true }),
      amount: f.number({ required: true, min: 0.01 }),
      notes: f.string({ max: 1000, nullable: true }),
    });
    const register = await lockOpen(tx, id, user);
    const change = input.type === 'CASH_IN' ? input.amount : -input.amount;
    if (register.expected_cash + change < 0) throw badRequest(`Only ₹${money(register.expected_cash)} is in the register.`);
    await tx.crmPosRegister.update({ where: { id }, data: { expected_cash: money(register.expected_cash + change) } });
    return tx.crmCashControlLog.create({ data: { ...input, register_id: id } });
  });

async function getConsolidatedSummary(query = {}, user = null) {
  const allowAll = !user || canViewAllStores(user);
  const requestedBranchId = Number(query.branchId ?? query.branch_id) || null;
  if (!allowAll && user?.branchId && requestedBranchId && requestedBranchId !== Number(user.branchId)) {
    throw forbidden('Not authorized to access financial data from another store.');
  }
  const scopedBranchId = !allowAll && user?.branchId ? Number(user.branchId) : requestedBranchId;

  const and = [];
  if (scopedBranchId > 0) and.push({ branch_id: scopedBranchId });
  if (query.status && String(query.status).toUpperCase() !== 'ALL') {
    and.push({ status: String(query.status).toUpperCase() });
  }
  if (query.startDate) {
    const d = new Date(String(query.startDate));
    if (!Number.isNaN(d.getTime())) and.push({ opened_at: { gte: d } });
  }
  if (query.endDate) {
    const d = new Date(`${String(query.endDate)}T23:59:59.999Z`);
    if (!Number.isNaN(d.getTime())) and.push({ opened_at: { lte: d } });
  }

  const registers = await crm.crmPosRegister.findMany({
    where: and.length > 0 ? { AND: and } : {},
    orderBy: { id: 'desc' },
    take: 200,
  });

  const totals = {
    register_count: registers.length,
    open_registers: registers.filter((r) => r.status === 'OPEN').length,
    opening_cash: 0,
    added_cash: 0,
    cash_payment: 0,
    card_payment: 0,
    upi_payment: 0,
    ecommerce_payment: 0,
    wallet_payment: 0,
    sales_return: 0,
    cash_refund: 0,
    bank_refund: 0,
    upi_refund: 0,
    store_credit_refund: 0,
    pay_later: 0,
    pay_later_received: 0,
    withdrawal: 0,
    gross_sales: 0,
    net_sales: 0,
    system_cash: 0,
    counted_cash: 0,
    cash_difference: 0,
  };

  const sessions = await loadSessions(crm, registers);
  for (const reg of registers) {
    const { savedDraft: _ignored, ...s } = summarise(reg, sessions.get(reg.id));
    for (const k of [
      'opening_cash', 'added_cash', 'cash_payment', 'card_payment', 'upi_payment',
      'ecommerce_payment', 'wallet_payment', 'sales_return', 'cash_refund', 'bank_refund',
      'upi_refund', 'store_credit_refund', 'pay_later', 'pay_later_received', 'withdrawal',
      'gross_sales', 'net_sales', 'system_cash',
    ]) {
      totals[k] = money(totals[k] + (Number(s[k]) || 0));
    }
    if (reg.actual_cash !== null && reg.actual_cash !== undefined) {
      totals.counted_cash = money(totals.counted_cash + Number(reg.actual_cash || 0));
      totals.cash_difference = money(totals.cash_difference + (Number(reg.actual_cash || 0) - Number(s.system_cash || 0)));
    }
  }

  return {
    scope: scopedBranchId ? 'SINGLE_STORE' : 'ALL_STORES',
    branch_id: scopedBranchId,
    can_view_all_stores: allowAll,
    totals,
  };
}

module.exports = {
  DENOMINATIONS,
  canViewAllStores,
  openRegister,
  list,
  listActiveBanks,
  findOpen,
  computeSummary,
  getSummary,
  getConsolidatedSummary,
  open,
  saveTempClose,
  close,
  cashControl,
};
