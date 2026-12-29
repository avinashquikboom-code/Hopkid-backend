/**
 * HQ Accountant Department Service
 * Reads and aggregates live financial data across ALL branches/stores from existing
 * Hopkid CRM, POS, Purchase, Expense, Customer, Supplier, Ecommerce, and Audit tables.
 * Zero duplicate financial records are created.
 */
const { crm } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { documentNumber } = require('../../../common/utils/documentNumber');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const safeNum = (n) => {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
};

function parseDateOnly(raw) {
  if (!raw) return null;
  const s = String(raw).trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function inDateRange(dateStr, from, to) {
  const d = parseDateOnly(dateStr);
  if (!d) return true;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

function daysBetween(fromStr, toDate = new Date()) {
  const d = new Date(fromStr);
  if (Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((toDate.getTime() - d.getTime()) / (1000 * 60 * 60 * 24)));
}

async function getBranchMaps() {
  const branches = await crm.crmBranch.findMany({
    select: { id: true, name: true, code: true, city: true, state: true, active: true },
    orderBy: { name: 'asc' },
  });
  const byId = new Map(branches.map((b) => [b.id, b]));
  const byName = new Map(branches.map((b) => [String(b.name || '').toLowerCase(), b]));
  return { branches, byId, byName };
}

function resolveBranchId(row, byName) {
  if (row.branch_id) return Number(row.branch_id);
  if (row.branch_name) {
    const b = byName.get(String(row.branch_name).toLowerCase());
    if (b) return b.id;
  }
  return null;
}

function extractGstFromItems(items) {
  const arr = Array.isArray(items) ? items : [];
  let taxable = 0;
  let tax = 0;
  const byRate = new Map();
  const byHsn = new Map();

  for (const it of arr) {
    const qty = safeNum(it.qty ?? it.quantity ?? 1);
    const rate = safeNum(it.tax_rate ?? it.gst_rate ?? it.gstPercent ?? 0);
    const lineNet = safeNum(
      it.net_amount ??
        it.total ??
        it.lineTotal ??
        qty * safeNum(it.unit_cost ?? it.unitPrice ?? it.mrp ?? 0),
    );
    const explicitTax = it.tax_amount ?? it.gst_amount;
    let lineTax = 0;
    let lineTaxable = lineNet;
    if (explicitTax != null && Number.isFinite(Number(explicitTax))) {
      lineTax = safeNum(explicitTax);
      lineTaxable = Math.max(0, lineNet - lineTax);
    } else if (rate > 0) {
      // POS/retail amounts are GST-inclusive by default
      lineTaxable = lineNet / (1 + rate / 100);
      lineTax = lineNet - lineTaxable;
    }

    taxable += lineTaxable;
    tax += lineTax;

    const rKey = `${rate}`;
    const rPrev = byRate.get(rKey) || { rate, taxable: 0, tax: 0, total: 0, lines: 0 };
    rPrev.taxable += lineTaxable;
    rPrev.tax += lineTax;
    rPrev.total += lineNet;
    rPrev.lines += 1;
    byRate.set(rKey, rPrev);

    const hsn = String(it.hsn_code ?? it.hsnCode ?? it.hsn ?? 'UNSPECIFIED').trim() || 'UNSPECIFIED';
    const hPrev = byHsn.get(hsn) || { hsn, rate, qty: 0, taxable: 0, tax: 0, total: 0 };
    hPrev.qty += qty;
    hPrev.taxable += lineTaxable;
    hPrev.tax += lineTax;
    hPrev.total += lineNet;
    byHsn.set(hsn, hPrev);
  }

  return {
    taxable: round2(taxable),
    tax: round2(tax),
    byRate,
    byHsn,
  };
}

function paginate(items, page = 1, limit = 25) {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(200, Math.max(1, Number(limit) || 25));
  const total = items.length;
  const start = (p - 1) * l;
  return {
    items: items.slice(start, start + l),
    pagination: {
      page: p,
      limit: l,
      total,
      totalPages: Math.max(1, Math.ceil(total / l)),
    },
  };
}

async function listBranches() {
  const { branches } = await getBranchMaps();
  return branches;
}

async function getDashboard({ branchId, from, to }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const { branches, byId, byName } = await getBranchMaps();

  const [invoices, onlineOrders, purchases, payments, expenses, customers, suppliers, masterNotes] =
    await Promise.all([
      crm.crmInvoice.findMany({ orderBy: { createdAt: 'desc' } }),
      crm.onlineOrder.findMany({
        select: {
          id: true,
          order_no: true,
          grand_total: true,
          tax_amount: true,
          payment_status: true,
          payment_mode: true,
          order_status: true,
          assigned_branch_id: true,
          assigned_branch_name: true,
          createdAt: true,
          customer_name: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      crm.crmPurchase.findMany({ orderBy: { createdAt: 'desc' } }),
      crm.crmPayment.findMany({ orderBy: { createdAt: 'desc' } }),
      crm.crmExpense.findMany({ orderBy: { createdAt: 'desc' } }),
      crm.crmCustomer.findMany({ select: { id: true, name: true, due_payment: true, total_purchase: true } }),
      crm.crmSupplier.findMany({ select: { id: true, name: true, payable_balance: true, total_purchased: true } }),
      crm.crmMasterRecord.findMany({
        where: { collection: { in: ['credit_notes', 'sales_returns', 'purchase_returns', 'purchase-returns'] } },
      }),
    ]);

  const branchSummary = new Map();
  for (const b of branches) {
    branchSummary.set(b.id, {
      branchId: b.id,
      branchName: b.name,
      branchCode: b.code,
      sales: 0,
      onlineSales: 0,
      purchases: 0,
      expenses: 0,
      receipts: 0,
      paymentsOut: 0,
      receivables: 0,
      outputGst: 0,
      invoiceCount: 0,
    });
  }
  const ensureBucket = (id, fallbackName) => {
    const key = id ?? 0;
    if (!branchSummary.has(key)) {
      branchSummary.set(key, {
        branchId: id ?? null,
        branchName: fallbackName || (id ? byId.get(id)?.name || `Branch #${id}` : 'Head Office / Unassigned'),
        branchCode: id ? byId.get(id)?.code || '' : 'HQ',
        sales: 0,
        onlineSales: 0,
        purchases: 0,
        expenses: 0,
        receipts: 0,
        paymentsOut: 0,
        receivables: 0,
        outputGst: 0,
        invoiceCount: 0,
      });
    }
    return branchSummary.get(key);
  };

  let totalSales = 0;
  let totalOnlineSales = 0;
  let totalOutputGst = 0;
  let invoiceCount = 0;
  let invoiceDueTotal = 0;
  const monthly = new Map();
  const bumpMonth = (dateStr, field, amount) => {
    const d = parseDateOnly(dateStr);
    if (!d) return;
    const key = d.slice(0, 7);
    const cur = monthly.get(key) || { month: key, sales: 0, purchases: 0, expenses: 0 };
    cur[field] += safeNum(amount);
    monthly.set(key, cur);
  };

  for (const inv of invoices) {
    if (String(inv.status || '').toUpperCase() === 'CANCELLED') continue;
    if (!inDateRange(inv.invoice_date || inv.createdAt, f, t)) continue;
    const bid = resolveBranchId(inv, byName);
    if (bId && bid !== bId) continue;

    const amt = safeNum(inv.total_amount);
    const due = safeNum(inv.due_amount);
    const gst = extractGstFromItems(inv.items);

    totalSales += amt;
    totalOutputGst += gst.tax;
    invoiceDueTotal += due;
    invoiceCount += 1;

    const bucket = ensureBucket(bid, inv.branch_name);
    bucket.sales += amt;
    bucket.receivables += due;
    bucket.outputGst += gst.tax;
    bucket.invoiceCount += 1;
    bumpMonth(inv.invoice_date || inv.createdAt, 'sales', amt);
  }

  for (const ord of onlineOrders) {
    if (String(ord.order_status || '').toUpperCase() === 'CANCELLED') continue;
    if (!inDateRange(ord.createdAt, f, t)) continue;
    const bid = ord.assigned_branch_id ? Number(ord.assigned_branch_id) : null;
    if (bId && bid !== bId) continue;

    const amt = safeNum(ord.grand_total);
    const tax = safeNum(ord.tax_amount);
    totalOnlineSales += amt;
    totalSales += amt;
    totalOutputGst += tax;

    const bucket = ensureBucket(bid, ord.assigned_branch_name || 'Ecommerce / HQ');
    bucket.onlineSales += amt;
    bucket.sales += amt;
    bucket.outputGst += tax;
    bucket.invoiceCount += 1;
    bumpMonth(ord.createdAt, 'sales', amt);
  }

  let totalPurchases = 0;
  let purchaseDueTotal = 0;
  let totalInputGst = 0;
  for (const p of purchases) {
    if (!inDateRange(p.purchase_date || p.createdAt, f, t)) continue;
    const bid = p.branch_id ? Number(p.branch_id) : null;
    if (bId && bid !== bId) continue;
    const amt = safeNum(p.total_amount);
    const due = safeNum(p.due_amount);
    const gst = extractGstFromItems(p.items);
    totalPurchases += amt;
    purchaseDueTotal += due;
    totalInputGst += gst.tax;
    const bucket = ensureBucket(bid);
    bucket.purchases += amt;
    bumpMonth(p.purchase_date || p.createdAt, 'purchases', amt);
  }

  let totalExpenses = 0;
  for (const ex of expenses) {
    if (!inDateRange(ex.expense_date || ex.createdAt, f, t)) continue;
    const bid = ex.branch_id ? Number(ex.branch_id) : null;
    if (bId && bid !== bId) continue;
    const amt = safeNum(ex.amount);
    totalExpenses += amt;
    const bucket = ensureBucket(bid);
    bucket.expenses += amt;
    bumpMonth(ex.expense_date || ex.createdAt, 'expenses', amt);
  }

  let totalReceipts = 0;
  let totalPayouts = 0;
  for (const pay of payments) {
    if (!inDateRange(pay.payment_date || pay.createdAt, f, t)) continue;
    const bid = pay.branch_id ? Number(pay.branch_id) : null;
    if (bId && bid !== bId) continue;
    const amt = safeNum(pay.amount);
    const tt = String(pay.txn_type || '').toUpperCase();
    const isOut = ['TAKE_MONEY_OUT', 'PAYMENT_PAID', 'SUPPLIER_PAYMENT', 'PAYOUT', 'EXPENSE'].includes(tt)
      || String(pay.party_type || '').toUpperCase() === 'SUPPLIER';
    const bucket = ensureBucket(bid);
    if (isOut) {
      totalPayouts += amt;
      bucket.paymentsOut += amt;
    } else {
      totalReceipts += amt;
      bucket.receipts += amt;
    }
  }

  const customerDueFromLedger = customers.reduce((sum, c) => sum + safeNum(c.due_payment), 0);
  const supplierDueFromLedger = suppliers.reduce((sum, s) => sum + safeNum(s.payable_balance), 0);
  const customerReceivables = Math.max(invoiceDueTotal, customerDueFromLedger);
  const supplierPayables = Math.max(purchaseDueTotal, supplierDueFromLedger);

  const creditNotesCount = masterNotes.filter((n) => n.collection !== 'purchase_returns' && n.collection !== 'purchase-returns').length;
  const debitNotesCount = masterNotes.filter((n) => n.collection === 'purchase_returns' || n.collection === 'purchase-returns').length;

  const recentTransactions = [
    ...invoices.slice(0, 8).map((inv) => ({
      id: `INV-${inv.id}`,
      type: 'SALE_INVOICE',
      reference: inv.invoice_no,
      party: inv.customer_name,
      branch: inv.branch_name || '—',
      date: parseDateOnly(inv.invoice_date || inv.createdAt),
      amount: round2(inv.total_amount),
      direction: 'IN',
      status: inv.payment_status,
      mode: inv.payment_mode,
    })),
    ...onlineOrders.slice(0, 6).map((o) => ({
      id: `ORD-${o.id}`,
      type: 'ONLINE_ORDER',
      reference: o.order_no,
      party: o.customer_name || 'Online Customer',
      branch: o.assigned_branch_name || (o.assigned_branch_id ? byId.get(o.assigned_branch_id)?.name || `Branch #${o.assigned_branch_id}` : 'Ecommerce'),
      date: parseDateOnly(o.createdAt),
      amount: round2(o.grand_total),
      direction: 'IN',
      status: o.payment_status,
      mode: o.payment_mode,
    })),
    ...purchases.slice(0, 6).map((p) => ({
      id: `PUR-${p.id}`,
      type: 'PURCHASE_BILL',
      reference: p.bill_no,
      party: p.supplier_name,
      branch: p.branch_id ? byId.get(p.branch_id)?.name || `Branch #${p.branch_id}` : 'HQ',
      date: parseDateOnly(p.purchase_date || p.createdAt),
      amount: round2(p.total_amount),
      direction: 'OUT',
      status: p.payment_status,
      mode: 'BILL',
    })),
    ...expenses.slice(0, 6).map((ex) => ({
      id: `EXP-${ex.id}`,
      type: 'EXPENSE',
      reference: ex.expense_no,
      party: ex.vendor_name || ex.expense_type,
      branch: ex.branch_id ? byId.get(ex.branch_id)?.name || `Branch #${ex.branch_id}` : 'HQ',
      date: parseDateOnly(ex.expense_date || ex.createdAt),
      amount: round2(ex.amount),
      direction: 'OUT',
      status: 'RECORDED',
      mode: ex.payment_mode,
    })),
    ...payments.slice(0, 6).map((pay) => ({
      id: `PAY-${pay.id}`,
      type: pay.txn_type || 'PAYMENT',
      reference: pay.payment_no,
      party: pay.party_name,
      branch: pay.branch_id ? byId.get(pay.branch_id)?.name || `Branch #${pay.branch_id}` : 'HQ',
      date: parseDateOnly(pay.payment_date || pay.createdAt),
      amount: round2(pay.amount),
      direction: String(pay.party_type || '').toUpperCase() === 'SUPPLIER' ? 'OUT' : 'IN',
      status: 'SETTLED',
      mode: pay.payment_mode,
    })),
  ]
    .filter((row) => inDateRange(row.date, f, t))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 15);

  return {
    kpis: {
      totalSales: round2(totalSales),
      totalOnlineSales: round2(totalOnlineSales),
      totalPurchases: round2(totalPurchases),
      totalExpenses: round2(totalExpenses),
      totalReceipts: round2(totalReceipts),
      totalPayouts: round2(totalPayouts),
      netCashFlow: round2(totalReceipts + totalSales - (totalPayouts + totalPurchases + totalExpenses)),
      netProfit: round2(totalSales - totalPurchases - totalExpenses),
      customerReceivables: round2(customerReceivables),
      supplierPayables: round2(supplierPayables),
      outputGst: round2(totalOutputGst),
      inputGst: round2(totalInputGst),
      netGstPayable: round2(Math.max(0, totalOutputGst - totalInputGst)),
      invoiceCount,
      creditNotesCount,
      debitNotesCount,
      activeBranches: branches.filter((b) => b.active === 1).length,
    },
    branchBreakdown: Array.from(branchSummary.values()).map((b) => ({
      ...b,
      sales: round2(b.sales),
      onlineSales: round2(b.onlineSales),
      purchases: round2(b.purchases),
      expenses: round2(b.expenses),
      receipts: round2(b.receipts),
      paymentsOut: round2(b.paymentsOut),
      receivables: round2(b.receivables),
      outputGst: round2(b.outputGst),
      netProfit: round2(b.sales - b.purchases - b.expenses),
    })),
    monthlyTrend: Array.from(monthly.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((m) => ({
        ...m,
        sales: round2(m.sales),
        purchases: round2(m.purchases),
        expenses: round2(m.expenses),
        profit: round2(m.sales - m.purchases - m.expenses),
      })),
    recentTransactions,
  };
}

async function listSalesAndInvoices({ branchId, from, to, search, channel, paymentStatus, page, limit }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();
  const ch = String(channel || '').trim().toUpperCase();
  const ps = String(paymentStatus || '').trim().toUpperCase();
  const { byId, byName } = await getBranchMaps();

  const [invoices, orders] = await Promise.all([
    crm.crmInvoice.findMany({ orderBy: { createdAt: 'desc' } }),
    crm.onlineOrder.findMany({
      select: {
        id: true,
        order_no: true,
        customer_name: true,
        customer_mobile: true,
        grand_total: true,
        tax_amount: true,
        paid_amount: true,
        payment_status: true,
        payment_mode: true,
        order_status: true,
        assigned_branch_id: true,
        assigned_branch_name: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  let rows = [
    ...invoices.map((inv) => {
      const bid = resolveBranchId(inv, byName);
      const gst = extractGstFromItems(inv.items);
      return {
        id: `INV-${inv.id}`,
        rawId: inv.id,
        channel: inv.register_id ? 'POS' : 'CRM',
        invoiceNo: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        branchId: bid,
        branchName: inv.branch_name || (bid ? byId.get(bid)?.name : 'HQ'),
        customerName: inv.customer_name,
        customerMobile: inv.customer_mobile || '—',
        taxableAmount: gst.taxable,
        taxAmount: gst.tax,
        totalAmount: round2(inv.total_amount),
        paidAmount: round2(inv.paid_amount),
        dueAmount: round2(inv.due_amount),
        paymentMode: inv.payment_mode,
        paymentStatus: String(inv.payment_status || '').toUpperCase(),
        status: String(inv.status || '').toUpperCase(),
      };
    }),
    ...orders.map((ord) => {
      const bid = ord.assigned_branch_id ? Number(ord.assigned_branch_id) : null;
      const total = safeNum(ord.grand_total);
      const tax = safeNum(ord.tax_amount);
      const paid = ord.paid_amount != null
        ? safeNum(ord.paid_amount)
        : String(ord.payment_status || '').toUpperCase() === 'PAID'
          ? total
          : 0;
      return {
        id: `ORD-${ord.id}`,
        rawId: ord.id,
        channel: 'ECOMMERCE',
        invoiceNo: ord.order_no,
        date: parseDateOnly(ord.createdAt),
        branchId: bid,
        branchName: ord.assigned_branch_name || (bid ? byId.get(bid)?.name || `Branch #${bid}` : 'Ecommerce HQ'),
        customerName: ord.customer_name || 'Online Customer',
        customerMobile: ord.customer_mobile || '—',
        taxableAmount: round2(Math.max(0, total - tax)),
        taxAmount: round2(tax),
        totalAmount: round2(total),
        paidAmount: round2(paid),
        dueAmount: round2(Math.max(0, total - paid)),
        paymentMode: ord.payment_mode || 'ONLINE',
        paymentStatus: String(ord.payment_status || 'PENDING').toUpperCase(),
        status: String(ord.order_status || '').toUpperCase(),
      };
    }),
  ];

  rows = rows.filter((r) => {
    if (!inDateRange(r.date, f, t)) return false;
    if (bId && r.branchId !== bId) return false;
    if (ch && ch !== 'ALL' && r.channel !== ch) return false;
    if (ps && ps !== 'ALL' && r.paymentStatus !== ps) return false;
    if (q) {
      const hay = `${r.invoiceNo} ${r.customerName} ${r.customerMobile} ${r.branchName} ${r.paymentMode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const summary = rows.reduce(
    (acc, r) => {
      acc.totalAmount += r.totalAmount;
      acc.taxAmount += r.taxAmount;
      acc.paidAmount += r.paidAmount;
      acc.dueAmount += r.dueAmount;
      return acc;
    },
    { totalAmount: 0, taxAmount: 0, paidAmount: 0, dueAmount: 0, count: rows.length },
  );

  return {
    summary: {
      count: summary.count,
      totalAmount: round2(summary.totalAmount),
      taxAmount: round2(summary.taxAmount),
      paidAmount: round2(summary.paidAmount),
      dueAmount: round2(summary.dueAmount),
    },
    ...paginate(rows, page, limit),
  };
}

async function listPurchasesAndBills({ branchId, from, to, search, paymentStatus, page, limit }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();
  const ps = String(paymentStatus || '').trim().toUpperCase();
  const { byId } = await getBranchMaps();

  const purchases = await crm.crmPurchase.findMany({ orderBy: { createdAt: 'desc' } });
  let rows = purchases.map((p) => {
    const gst = extractGstFromItems(p.items);
    return {
      id: p.id,
      billNo: p.bill_no,
      date: parseDateOnly(p.purchase_date || p.createdAt),
      supplierId: p.supplier_id,
      supplierName: p.supplier_name,
      branchId: p.branch_id,
      branchName: p.branch_id ? byId.get(p.branch_id)?.name || `Branch #${p.branch_id}` : 'Head Office',
      itemCount: Array.isArray(p.items) ? p.items.length : 0,
      taxableAmount: gst.taxable,
      taxAmount: gst.tax,
      totalAmount: round2(p.total_amount),
      paidAmount: round2(p.paid_amount),
      dueAmount: round2(p.due_amount),
      paymentStatus: String(p.payment_status || 'PENDING').toUpperCase(),
      financialYear: p.financial_year || '—',
    };
  });

  rows = rows.filter((r) => {
    if (!inDateRange(r.date, f, t)) return false;
    if (bId && r.branchId !== bId) return false;
    if (ps && ps !== 'ALL' && r.paymentStatus !== ps) return false;
    if (q) {
      const hay = `${r.billNo} ${r.supplierName} ${r.branchName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const summary = rows.reduce(
    (acc, r) => {
      acc.totalAmount += r.totalAmount;
      acc.paidAmount += r.paidAmount;
      acc.dueAmount += r.dueAmount;
      acc.taxAmount += r.taxAmount;
      return acc;
    },
    { count: rows.length, totalAmount: 0, paidAmount: 0, dueAmount: 0, taxAmount: 0 },
  );

  return {
    summary: {
      count: summary.count,
      totalAmount: round2(summary.totalAmount),
      paidAmount: round2(summary.paidAmount),
      dueAmount: round2(summary.dueAmount),
      taxAmount: round2(summary.taxAmount),
    },
    ...paginate(rows, page, limit),
  };
}

async function listPaymentsAndReceipts({ branchId, from, to, search, txnType, mode, page, limit }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();
  const tt = String(txnType || '').trim().toUpperCase();
  const md = String(mode || '').trim().toUpperCase();
  const { byId } = await getBranchMaps();

  const payments = await crm.crmPayment.findMany({ orderBy: { createdAt: 'desc' } });
  let rows = payments.map((p) => ({
    id: p.id,
    paymentNo: p.payment_no,
    date: parseDateOnly(p.payment_date || p.createdAt),
    partyType: String(p.party_type || 'CUSTOMER').toUpperCase(),
    partyName: p.party_name,
    txnType: String(p.txn_type || 'RECEIPT').toUpperCase(),
    paymentMode: String(p.payment_mode || 'CASH').toUpperCase(),
    amount: round2(p.amount),
    referenceNo: p.reference_no || '—',
    invoiceId: p.invoice_id,
    branchId: p.branch_id,
    branchName: p.branch_id ? byId.get(p.branch_id)?.name || `Branch #${p.branch_id}` : 'Head Office',
    notes: p.notes || '',
  }));

  rows = rows.filter((r) => {
    if (!inDateRange(r.date, f, t)) return false;
    if (bId && r.branchId !== bId) return false;
    if (tt && tt !== 'ALL' && r.txnType !== tt) return false;
    if (md && md !== 'ALL' && r.paymentMode !== md) return false;
    if (q) {
      const hay = `${r.paymentNo} ${r.partyName} ${r.referenceNo} ${r.notes} ${r.branchName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const summary = rows.reduce(
    (acc, r) => {
      const isOut = r.partyType === 'SUPPLIER' || ['TAKE_MONEY_OUT', 'PAYMENT_PAID', 'SUPPLIER_PAYMENT', 'PAYOUT'].includes(r.txnType);
      if (isOut) acc.totalOut += r.amount;
      else acc.totalIn += r.amount;
      return acc;
    },
    { count: rows.length, totalIn: 0, totalOut: 0 },
  );

  return {
    summary: {
      count: summary.count,
      totalIn: round2(summary.totalIn),
      totalOut: round2(summary.totalOut),
      net: round2(summary.totalIn - summary.totalOut),
    },
    ...paginate(rows, page, limit),
  };
}

async function listCustomerReceivables({ branchId, search, page, limit }) {
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();
  const { byName } = await getBranchMaps();

  const [customers, invoices] = await Promise.all([
    crm.crmCustomer.findMany({ orderBy: { due_payment: 'desc' } }),
    crm.crmInvoice.findMany({
      where: { due_amount: { gt: 0 }, status: { not: 'CANCELLED' } },
      orderBy: { invoice_date: 'asc' },
    }),
  ]);

  const byCustomer = new Map();
  for (const inv of invoices) {
    const bid = resolveBranchId(inv, byName);
    if (bId && bid !== bId) continue;
    const key = inv.customer_id || `NAME:${inv.customer_name}`;
    const list = byCustomer.get(key) || [];
    list.push({
      id: inv.id,
      invoiceNo: inv.invoice_no,
      date: parseDateOnly(inv.invoice_date || inv.createdAt),
      totalAmount: round2(inv.total_amount),
      paidAmount: round2(inv.paid_amount),
      dueAmount: round2(inv.due_amount),
      branchName: inv.branch_name || '—',
      ageDays: daysBetween(inv.invoice_date || inv.createdAt),
    });
    byCustomer.set(key, list);
  }

  let rows = customers
    .map((c) => {
      const openInvoices = byCustomer.get(c.id) || [];
      const invDue = openInvoices.reduce((s, i) => s + i.dueAmount, 0);
      const ledgerDue = safeNum(c.due_payment);
      const effectiveDue = bId ? invDue : Math.max(invDue, ledgerDue);
      if (effectiveDue <= 0 && openInvoices.length === 0) return null;

      let bucket0_30 = 0;
      let bucket31_60 = 0;
      let bucket61_90 = 0;
      let bucket90p = 0;
      for (const inv of openInvoices) {
        if (inv.ageDays <= 30) bucket0_30 += inv.dueAmount;
        else if (inv.ageDays <= 60) bucket31_60 += inv.dueAmount;
        else if (inv.ageDays <= 90) bucket61_90 += inv.dueAmount;
        else bucket90p += inv.dueAmount;
      }

      return {
        customerId: c.id,
        name: c.name,
        mobile: c.mobile,
        email: c.email || '—',
        gstin: c.gstin || '—',
        totalPurchase: round2(c.total_purchase),
        dueAmount: round2(effectiveDue),
        openInvoiceCount: openInvoices.length,
        oldestAgeDays: openInvoices.length ? Math.max(...openInvoices.map((i) => i.ageDays)) : 0,
        aging: {
          d0_30: round2(bucket0_30),
          d31_60: round2(bucket31_60),
          d61_90: round2(bucket61_90),
          d90p: round2(bucket90p),
        },
        openInvoices,
      };
    })
    .filter(Boolean);

  if (q) {
    rows = rows.filter((r) => `${r.name} ${r.mobile} ${r.gstin}`.toLowerCase().includes(q));
  }

  const summary = rows.reduce(
    (acc, r) => {
      acc.totalReceivable += r.dueAmount;
      acc.d0_30 += r.aging.d0_30;
      acc.d31_60 += r.aging.d31_60;
      acc.d61_90 += r.aging.d61_90;
      acc.d90p += r.aging.d90p;
      return acc;
    },
    { count: rows.length, totalReceivable: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90p: 0 },
  );

  return {
    summary: {
      count: summary.count,
      totalReceivable: round2(summary.totalReceivable),
      d0_30: round2(summary.d0_30),
      d31_60: round2(summary.d31_60),
      d61_90: round2(summary.d61_90),
      d90p: round2(summary.d90p),
    },
    ...paginate(rows, page, limit),
  };
}

async function collectCustomerReceivable({ customerId, invoiceId, amount, paymentMode, referenceNo, notes, branchId, paymentDate }) {
  const amt = round2(amount);
  if (!amt || amt <= 0) throw badRequest('Enter a valid positive amount.');
  const customer = await crm.crmCustomer.findUnique({ where: { id: Number(customerId) } });
  if (!customer) throw notFound('Customer not found');

  return crm.$transaction(async (tx) => {
    const paymentNo = documentNumber('REC');
    const payment = await tx.crmPayment.create({
      data: {
        payment_no: paymentNo,
        party_type: 'CUSTOMER',
        party_name: customer.name,
        payment_mode: String(paymentMode || 'UPI').toUpperCase(),
        amount: amt,
        payment_date: parseDateOnly(paymentDate) || new Date().toISOString().slice(0, 10),
        reference_no: referenceNo || null,
        notes: notes || 'HQ Accountant receivable collection',
        txn_type: 'PAYMENT_RECEIVED',
        branch_id: branchId ? Number(branchId) : null,
        invoice_id: invoiceId ? Number(invoiceId) : null,
      },
    });

    if (invoiceId) {
      const inv = await tx.crmInvoice.findUnique({ where: { id: Number(invoiceId) } });
      if (inv) {
        const nextPaid = round2(safeNum(inv.paid_amount) + amt);
        const nextDue = round2(Math.max(0, safeNum(inv.total_amount) - nextPaid));
        await tx.crmInvoice.update({
          where: { id: inv.id },
          data: {
            paid_amount: nextPaid,
            due_amount: nextDue,
            payment_status: nextDue <= 0 ? 'PAID' : 'PARTIAL',
          },
        });
      }
    }

    await tx.crmCustomer.update({
      where: { id: customer.id },
      data: { due_payment: round2(Math.max(0, safeNum(customer.due_payment) - amt)) },
    });

    return { payment };
  });
}

async function listSupplierPayables({ branchId, search, page, limit }) {
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();

  const [suppliers, purchases] = await Promise.all([
    crm.crmSupplier.findMany({ orderBy: { payable_balance: 'desc' } }),
    crm.crmPurchase.findMany({
      where: { due_amount: { gt: 0 } },
      orderBy: { purchase_date: 'asc' },
    }),
  ]);

  const bySupplier = new Map();
  for (const p of purchases) {
    if (bId && p.branch_id !== bId) continue;
    const key = p.supplier_id || `NAME:${p.supplier_name}`;
    const list = bySupplier.get(key) || [];
    list.push({
      id: p.id,
      billNo: p.bill_no,
      date: parseDateOnly(p.purchase_date || p.createdAt),
      totalAmount: round2(p.total_amount),
      paidAmount: round2(p.paid_amount),
      dueAmount: round2(p.due_amount),
      ageDays: daysBetween(p.purchase_date || p.createdAt),
    });
    bySupplier.set(key, list);
  }

  let rows = suppliers
    .map((s) => {
      const openBills = bySupplier.get(s.id) || [];
      const billDue = openBills.reduce((sum, b) => sum + b.dueAmount, 0);
      const ledgerDue = safeNum(s.payable_balance);
      const effectiveDue = bId ? billDue : Math.max(billDue, ledgerDue);
      if (effectiveDue <= 0 && openBills.length === 0) return null;
      return {
        supplierId: s.id,
        name: s.name,
        companyName: s.company_name || '—',
        phone: s.phone,
        gstin: s.gstin || '—',
        totalPurchased: round2(s.total_purchased),
        payableAmount: round2(effectiveDue),
        openBillCount: openBills.length,
        oldestAgeDays: openBills.length ? Math.max(...openBills.map((b) => b.ageDays)) : 0,
        openBills,
      };
    })
    .filter(Boolean);

  if (q) {
    rows = rows.filter((r) => `${r.name} ${r.companyName} ${r.phone} ${r.gstin}`.toLowerCase().includes(q));
  }

  const totalPayable = round2(rows.reduce((sum, r) => sum + r.payableAmount, 0));
  return {
    summary: { count: rows.length, totalPayable },
    ...paginate(rows, page, limit),
  };
}

async function paySupplierBill({ supplierId, purchaseId, amount, paymentMode, referenceNo, notes, branchId, paymentDate }) {
  const amt = round2(amount);
  if (!amt || amt <= 0) throw badRequest('Enter a valid positive amount.');
  const supplier = await crm.crmSupplier.findUnique({ where: { id: Number(supplierId) } });
  if (!supplier) throw notFound('Supplier not found');

  return crm.$transaction(async (tx) => {
    const paymentNo = documentNumber('PAY');
    const payment = await tx.crmPayment.create({
      data: {
        payment_no: paymentNo,
        party_type: 'SUPPLIER',
        party_name: supplier.name,
        payment_mode: String(paymentMode || 'BANK_TRANSFER').toUpperCase(),
        amount: amt,
        payment_date: parseDateOnly(paymentDate) || new Date().toISOString().slice(0, 10),
        reference_no: referenceNo || null,
        notes: notes || 'HQ Accountant supplier payout',
        txn_type: 'SUPPLIER_PAYMENT',
        branch_id: branchId ? Number(branchId) : null,
      },
    });

    if (purchaseId) {
      const bill = await tx.crmPurchase.findUnique({ where: { id: Number(purchaseId) } });
      if (bill) {
        const nextPaid = round2(safeNum(bill.paid_amount) + amt);
        const nextDue = round2(Math.max(0, safeNum(bill.total_amount) - nextPaid));
        await tx.crmPurchase.update({
          where: { id: bill.id },
          data: {
            paid_amount: nextPaid,
            due_amount: nextDue,
            payment_status: nextDue <= 0 ? 'PAID' : 'PARTIAL',
          },
        });
      }
    }

    await tx.crmSupplier.update({
      where: { id: supplier.id },
      data: { payable_balance: round2(Math.max(0, safeNum(supplier.payable_balance) - amt)) },
    });

    return { payment };
  });
}

async function listCreditDebitNotes({ noteType, search, from, to, page, limit }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const q = String(search || '').trim().toLowerCase();
  const nt = String(noteType || '').trim().toUpperCase();

  const [records, refunds] = await Promise.all([
    crm.crmMasterRecord.findMany({
      where: { collection: { in: ['credit_notes', 'sales_returns', 'purchase_returns', 'purchase-returns'] } },
      orderBy: { createdAt: 'desc' },
    }),
    crm.onlineOrderRefund.findMany({ orderBy: { createdAt: 'desc' } }),
  ]);

  let rows = [
    ...records.map((r) => {
      const d = r.data && typeof r.data === 'object' ? r.data : {};
      const isDebit = r.collection === 'purchase_returns' || r.collection === 'purchase-returns';
      return {
        id: `REC-${r.id}`,
        noteNo: d.debit_note_no || d.credit_note_no || d.return_no || r.code || `NOTE-${r.id}`,
        noteType: isDebit ? 'DEBIT_NOTE' : 'CREDIT_NOTE',
        source: isDebit ? 'PURCHASE_RETURN' : r.collection === 'sales_returns' ? 'SALES_RETURN' : 'CREDIT_NOTE',
        partyName: d.supplier_name || d.customer_name || r.name || '—',
        referenceNo: d.supplier_bill_no || d.invoice_no || d.reference_no || '—',
        date: parseDateOnly(d.return_date || d.date || r.createdAt),
        amount: round2(d.total_amount ?? d.amount ?? d.refund_amount ?? 0),
        reason: d.reason || d.notes || '—',
        status: String(d.status || (r.active ? 'ACTIVE' : 'CANCELLED')).toUpperCase(),
      };
    }),
    ...refunds.map((rf) => ({
      id: `RF-${rf.id}`,
      noteNo: rf.gateway_refund_id || `RF-${rf.id}`,
      noteType: 'CREDIT_NOTE',
      source: 'ECOM_REFUND',
      partyName: 'Ecommerce Customer',
      referenceNo: String(rf.order_id || '—'),
      date: parseDateOnly(rf.createdAt),
      amount: round2(rf.amount),
      reason: rf.notes || 'Online order refund',
      status: String(rf.status || 'PENDING').toUpperCase(),
    })),
  ];

  rows = rows.filter((r) => {
    if (!inDateRange(r.date, f, t)) return false;
    if (nt && nt !== 'ALL' && r.noteType !== nt) return false;
    if (q) {
      const hay = `${r.noteNo} ${r.partyName} ${r.referenceNo} ${r.reason} ${r.source}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const summary = rows.reduce(
    (acc, r) => {
      if (r.noteType === 'DEBIT_NOTE') acc.debitTotal += r.amount;
      else acc.creditTotal += r.amount;
      return acc;
    },
    { count: rows.length, creditTotal: 0, debitTotal: 0 },
  );

  return {
    summary: {
      count: summary.count,
      creditTotal: round2(summary.creditTotal),
      debitTotal: round2(summary.debitTotal),
    },
    ...paginate(rows, page, limit),
  };
}

async function listExpenses({ branchId, from, to, search, expenseType, page, limit }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();
  const et = String(expenseType || '').trim().toLowerCase();
  const { byId } = await getBranchMaps();

  const expenses = await crm.crmExpense.findMany({ orderBy: { createdAt: 'desc' } });
  let rows = expenses.map((ex) => ({
    id: ex.id,
    expenseNo: ex.expense_no,
    date: parseDateOnly(ex.expense_date || ex.createdAt),
    expenseType: ex.expense_type,
    vendorName: ex.vendor_name || '—',
    paymentMode: String(ex.payment_mode || 'CASH').toUpperCase(),
    amount: round2(ex.amount),
    branchId: ex.branch_id,
    branchName: ex.branch_id ? byId.get(ex.branch_id)?.name || `Branch #${ex.branch_id}` : 'Head Office',
    notes: ex.notes || '',
  }));

  rows = rows.filter((r) => {
    if (!inDateRange(r.date, f, t)) return false;
    if (bId && r.branchId !== bId) return false;
    if (et && et !== 'all' && r.expenseType.toLowerCase() !== et) return false;
    if (q) {
      const hay = `${r.expenseNo} ${r.expenseType} ${r.vendorName} ${r.notes} ${r.branchName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const byCategory = new Map();
  let totalAmount = 0;
  for (const r of rows) {
    totalAmount += r.amount;
    byCategory.set(r.expenseType, round2((byCategory.get(r.expenseType) || 0) + r.amount));
  }

  return {
    summary: {
      count: rows.length,
      totalAmount: round2(totalAmount),
      byCategory: Array.from(byCategory.entries()).map(([category, amount]) => ({ category, amount })),
    },
    ...paginate(rows, page, limit),
  };
}

async function getGstSummary({ branchId, from, to }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const { byId, byName } = await getBranchMaps();

  const [invoices, onlineOrders, purchases] = await Promise.all([
    crm.crmInvoice.findMany({ where: { status: { not: 'CANCELLED' } } }),
    crm.onlineOrder.findMany({
      where: { order_status: { not: 'CANCELLED' } },
      select: { grand_total: true, tax_amount: true, assigned_branch_id: true, assigned_branch_name: true, createdAt: true },
    }),
    crm.crmPurchase.findMany(),
  ]);

  let outputTaxable = 0;
  let outputGst = 0;
  let inputTaxable = 0;
  let inputGst = 0;
  const slabMap = new Map();
  const hsnMap = new Map();
  const branchGstMap = new Map();

  const mergeBranch = (bid, fallbackName, outTax, inTax) => {
    const k = bid ?? 0;
    const prev = branchGstMap.get(k) || {
      branchId: bid ?? null,
      branchName: fallbackName || (bid ? byId.get(bid)?.name || `Branch #${bid}` : 'Head Office / Ecommerce'),
      outputGst: 0,
      inputGst: 0,
    };
    prev.outputGst += outTax;
    prev.inputGst += inTax;
    branchGstMap.set(k, prev);
  };

  for (const inv of invoices) {
    if (!inDateRange(inv.invoice_date || inv.createdAt, f, t)) continue;
    const bid = resolveBranchId(inv, byName);
    if (bId && bid !== bId) continue;
    const g = extractGstFromItems(inv.items);
    outputTaxable += g.taxable;
    outputGst += g.tax;
    mergeBranch(bid, inv.branch_name, g.tax, 0);

    for (const [k, v] of g.byRate.entries()) {
      const cur = slabMap.get(k) || { rate: v.rate, outputTaxable: 0, outputGst: 0, inputTaxable: 0, inputGst: 0 };
      cur.outputTaxable += v.taxable;
      cur.outputGst += v.tax;
      slabMap.set(k, cur);
    }
    for (const [hsn, v] of g.byHsn.entries()) {
      const cur = hsnMap.get(hsn) || { hsn, rate: v.rate, qty: 0, taxable: 0, gst: 0, total: 0 };
      cur.qty += v.qty;
      cur.taxable += v.taxable;
      cur.gst += v.tax;
      cur.total += v.total;
      hsnMap.set(hsn, cur);
    }
  }

  for (const ord of onlineOrders) {
    if (!inDateRange(ord.createdAt, f, t)) continue;
    const bid = ord.assigned_branch_id ? Number(ord.assigned_branch_id) : null;
    if (bId && bid !== bId) continue;
    const total = safeNum(ord.grand_total);
    const tax = safeNum(ord.tax_amount);
    outputTaxable += Math.max(0, total - tax);
    outputGst += tax;
    mergeBranch(bid, ord.assigned_branch_name || 'Ecommerce HQ', tax, 0);
  }

  for (const p of purchases) {
    if (!inDateRange(p.purchase_date || p.createdAt, f, t)) continue;
    const bid = p.branch_id ? Number(p.branch_id) : null;
    if (bId && bid !== bId) continue;
    const g = extractGstFromItems(p.items);
    inputTaxable += g.taxable;
    inputGst += g.tax;
    mergeBranch(bid, null, 0, g.tax);

    for (const [k, v] of g.byRate.entries()) {
      const cur = slabMap.get(k) || { rate: v.rate, outputTaxable: 0, outputGst: 0, inputTaxable: 0, inputGst: 0 };
      cur.inputTaxable += v.taxable;
      cur.inputGst += v.tax;
      slabMap.set(k, cur);
    }
  }

  return {
    summary: {
      outputTaxable: round2(outputTaxable),
      outputGst: round2(outputGst),
      cgstOutput: round2(outputGst / 2),
      sgstOutput: round2(outputGst / 2),
      inputTaxable: round2(inputTaxable),
      inputGst: round2(inputGst),
      cgstInput: round2(inputGst / 2),
      sgstInput: round2(inputGst / 2),
      netGstPayable: round2(Math.max(0, outputGst - inputGst)),
      itcCarryForward: round2(Math.max(0, inputGst - outputGst)),
    },
    slabs: Array.from(slabMap.values())
      .sort((a, b) => a.rate - b.rate)
      .map((s) => ({
        rate: s.rate,
        outputTaxable: round2(s.outputTaxable),
        outputGst: round2(s.outputGst),
        inputTaxable: round2(s.inputTaxable),
        inputGst: round2(s.inputGst),
        netGst: round2(s.outputGst - s.inputGst),
      })),
    hsnSummary: Array.from(hsnMap.values())
      .map((h) => ({
        ...h,
        taxable: round2(h.taxable),
        gst: round2(h.gst),
        total: round2(h.total),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 50),
    branchSummary: Array.from(branchGstMap.values()).map((b) => ({
      ...b,
      outputGst: round2(b.outputGst),
      inputGst: round2(b.inputGst),
      netGst: round2(b.outputGst - b.inputGst),
    })),
  };
}

async function listBankReconciliation({ bankId, status }) {
  const [banks, reconRecords, payments] = await Promise.all([
    crm.crmMasterRecord.findMany({ where: { collection: 'banks', active: 1 }, orderBy: { name: 'asc' } }),
    crm.crmMasterRecord.findMany({ where: { collection: 'bank_reconciliation' }, orderBy: { createdAt: 'desc' } }),
    crm.crmPayment.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
  ]);

  const reconMap = new Map();
  for (const rec of reconRecords) {
    const d = rec.data && typeof rec.data === 'object' ? rec.data : {};
    if (d.paymentId) reconMap.set(Number(d.paymentId), { recordId: rec.id, ...d });
  }

  const bankAccounts = banks.map((b) => {
    const d = b.data && typeof b.data === 'object' ? b.data : {};
    return {
      id: b.id,
      name: b.name,
      accountNo: d.account_no || d.accountNumber || '—',
      ifsc: d.ifsc_code || d.ifsc || '—',
      branch: d.branch || '—',
      openingBalance: round2(d.opening_balance || 0),
    };
  });

  let entries = payments.map((p) => {
    const recon = reconMap.get(p.id);
    const st = recon?.status || 'PENDING';
    return {
      paymentId: p.id,
      paymentNo: p.payment_no,
      date: parseDateOnly(p.payment_date || p.createdAt),
      partyName: p.party_name,
      partyType: p.party_type,
      paymentMode: p.payment_mode,
      referenceNo: p.reference_no || '—',
      amount: round2(p.amount),
      bankId: recon?.bankId || p.account_id || null,
      bankName: bankAccounts.find((b) => b.id === (recon?.bankId || p.account_id))?.name || 'Primary Bank',
      status: st,
      reconciledAt: recon?.reconciledAt || null,
      remarks: recon?.remarks || '',
    };
  });

  if (bankId) entries = entries.filter((e) => Number(e.bankId) === Number(bankId));
  if (status && status !== 'ALL') entries = entries.filter((e) => e.status === status.toUpperCase());

  const reconciledAmount = round2(entries.filter((e) => e.status === 'RECONCILED').reduce((s, e) => s + e.amount, 0));
  const pendingAmount = round2(entries.filter((e) => e.status !== 'RECONCILED').reduce((s, e) => s + e.amount, 0));

  return {
    banks: bankAccounts,
    summary: {
      totalEntries: entries.length,
      reconciledCount: entries.filter((e) => e.status === 'RECONCILED').length,
      pendingCount: entries.filter((e) => e.status !== 'RECONCILED').length,
      reconciledAmount,
      pendingAmount,
    },
    entries,
  };
}

async function setBankReconciliationStatus({ paymentId, bankId, status, remarks, actorName }) {
  const pid = Number(paymentId);
  if (!pid) throw badRequest('Valid paymentId is required.');
  const payment = await crm.crmPayment.findUnique({ where: { id: pid } });
  if (!payment) throw notFound('Payment record not found');

  const nextStatus = status === 'PENDING' ? 'PENDING' : 'RECONCILED';
  const existing = await crm.crmMasterRecord.findFirst({
    where: { collection: 'bank_reconciliation', code: `PAY-${pid}` },
  });
  const payload = {
    paymentId: pid,
    bankId: bankId ? Number(bankId) : payment.account_id || null,
    status: nextStatus,
    remarks: remarks || '',
    reconciledBy: actorName || 'Accountant',
    reconciledAt: nextStatus === 'RECONCILED' ? new Date().toISOString() : null,
  };

  if (existing) {
    return crm.crmMasterRecord.update({
      where: { id: existing.id },
      data: { name: `${payment.payment_no} (${nextStatus})`, data: payload },
    });
  }
  return crm.crmMasterRecord.create({
    data: {
      collection: 'bank_reconciliation',
      code: `PAY-${pid}`,
      name: `${payment.payment_no} (${nextStatus})`,
      data: payload,
      active: 1,
    },
  });
}

async function getFinancialReports({ branchId, from, to }) {
  const dashboard = await getDashboard({ branchId, from, to });
  const gst = await getGstSummary({ branchId, from, to });

  return {
    profitAndLoss: {
      revenueFromPosAndCrm: round2(dashboard.kpis.totalSales - dashboard.kpis.totalOnlineSales),
      revenueFromEcommerce: dashboard.kpis.totalOnlineSales,
      totalRevenue: dashboard.kpis.totalSales,
      costOfPurchases: dashboard.kpis.totalPurchases,
      grossProfit: round2(dashboard.kpis.totalSales - dashboard.kpis.totalPurchases),
      operatingExpenses: dashboard.kpis.totalExpenses,
      netProfit: dashboard.kpis.netProfit,
    },
    cashFlow: {
      totalInflows: round2(dashboard.kpis.totalReceipts + dashboard.kpis.totalSales),
      totalOutflows: round2(dashboard.kpis.totalPayouts + dashboard.kpis.totalPurchases + dashboard.kpis.totalExpenses),
      netCashFlow: dashboard.kpis.netCashFlow,
      customerReceivables: dashboard.kpis.customerReceivables,
      supplierPayables: dashboard.kpis.supplierPayables,
    },
    taxLiability: gst.summary,
    storeProfitability: dashboard.branchBreakdown,
  };
}

async function listAuditLogs({ search, module, page, limit }) {
  const q = String(search || '').trim().toLowerCase();
  const mod = String(module || '').trim().toLowerCase();

  const logs = await crm.crmAuditLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 500,
  });

  const financialKeywords = ['account', 'payment', 'purchase', 'invoice', 'sale', 'expense', 'pos', 'tax', 'gst', 'bank', 'credit', 'debit', 'voucher', 'branch'];
  let rows = logs.filter((l) => {
    const m = String(l.module || '').toLowerCase();
    const isFin = financialKeywords.some((kw) => m.includes(kw));
    if (!isFin) return false;
    if (mod && mod !== 'all' && !m.includes(mod)) return false;
    if (q) {
      const hay = `${l.action} ${l.module} ${l.description} ${l.actorName || ''} ${l.entityId || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return paginate(
    rows.map((l) => ({
      id: l.id,
      action: l.action,
      module: l.module,
      entityType: l.entityType,
      entityId: l.entityId,
      actorName: l.actorName || 'System',
      description: l.description,
      createdAt: l.createdAt,
    })),
    page,
    limit,
  );
}

module.exports = {
  listBranches,
  getDashboard,
  listSalesAndInvoices,
  listPurchasesAndBills,
  listPaymentsAndReceipts,
  listCustomerReceivables,
  collectCustomerReceivable,
  listSupplierPayables,
  paySupplierBill,
  listCreditDebitNotes,
  listExpenses,
  getGstSummary,
  listBankReconciliation,
  setBankReconciliationStatus,
  getFinancialReports,
  listAuditLogs,
};
