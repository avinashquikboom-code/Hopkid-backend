/**
 * Commission of the person who is signed in. It is read from the bills of the tills each time, so a
 * bill that is changed, cancelled or returned counts correctly at once.
 *
 * The old app calls a bill "Bill #134". That number is the id of the bill here, and opens it.
 */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { notFound } = require('../../common/http/errors');
const { money } = require('../../common/utils/documentNumber');
const commission = require('../hr/commission/commission.service');
const { can, findStaff, nameOf } = require('../hr/shared/access');
const { addDays, dayOf, momentOf, monthRange, readPeriod, weekdayOf } = require('../hr/shared/day');
const { MONTHS } = require('./payroll.service');
const { dayFrom, iso, mine, monthOf, pageOf, pagination, signedIn } = require('./shared');

const router = express.Router();
const FIRST_DAY = '2000-01-01';
const ever = () => ({ from: FIRST_DAY, to: dayOf(Date.now()) });
const mineOnly = mine('commission');

// Sums ------------------------------------------------------------------------------------------

const sumOf = (rows) => {
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  return { sales: money(sum('sales')), commission: money(sum('commission')), bills: sum('bills') };
};
const between = (days, from, to) => sumOf(days.filter(({ day }) => day >= from && day <= to));
const inPeriod = ({ sales, commission: earned, bills }) => ({ totalSales: sales, totalCommission: earned, billCount: bills });
const monthNames = (day) => ({ month: MONTHS[Number(day.slice(5, 7)) - 1], year: day.slice(0, 4) });

/** Commission is paid with the salary of its month. */
async function payoutsOf(employeeId) {
  const slips = await crm.hrPayslip.findMany({ where: { employee_id: employeeId }, select: { year: true, month: true, status: true, commission: true, net: true, paid_at: true }, orderBy: [{ year: 'asc' }, { month: 'asc' }] });
  const byMonth = new Map(slips.map((slip) => [monthRange(slip.year, slip.month).from.slice(0, 7), slip]));
  // Older months were settled before the salaries were made here.
  const since = [...byMonth.keys()][0] || addDays(`${dayOf(Date.now()).slice(0, 7)}-01`, -1).slice(0, 7);
  return {
    netSalary: slips.at(-1)?.net ?? 0,
    statusOf: (day) => ({ PAID: 'Paid', APPROVED: 'Approved' })[byMonth.get(day.slice(0, 7))?.status] || (day.slice(0, 7) < since ? 'Approved' : 'Pending'),
    paidOn: (day) => iso(byMonth.get(day.slice(0, 7))?.paid_at),
    paid: money(slips.filter((slip) => slip.status === 'PAID').reduce((sum, slip) => sum + slip.commission, 0)),
    pendingOf: (days) => sumOf(days.filter(({ day }) => day.slice(0, 7) >= since && byMonth.get(day.slice(0, 7))?.status !== 'PAID')).commission,
  };
}

async function earningsOf({ id }) {
  const [days, payouts] = await Promise.all([commission.daysOf(id, ever()), payoutsOf(id)]);
  const today = dayOf(Date.now());
  const monday = addDays(today, 1 - weekdayOf(today));
  const firstDay = `${today.slice(0, 7)}-01`;
  const lastMonth = addDays(firstDay, -1);
  return {
    days, payouts, today, monday, all: sumOf(days), pending: payouts.pendingOf(days), ofToday: between(days, today, today), ofYesterday: between(days, addDays(today, -1), addDays(today, -1)),
    ofWeek: between(days, monday, today), ofMonth: between(days, firstDay, today), ofLastMonth: between(days, `${lastMonth.slice(0, 7)}-01`, lastMonth),
  };
}
const statistics = ({ all, payouts, pending }) => ({
  totalBillsGenerated: all.bills, totalSalesAmount: all.sales, totalCommissionEarned: all.commission, paidCommission: payouts.paid, pendingCommission: pending, averageCommissionPerBill: all.bills ? money(all.commission / all.bills) : 0, totalCustomers: all.bills,
});

// Bills -----------------------------------------------------------------------------------------

const EVENTS = { SALE: 'INVOICE_CREATED', RETURN: 'CREDIT_NOTE_CREATED', EXCHANGE: 'SALES_EXCHANGE' };
const rateOf = (rate, earned, sales) => rate ?? (sales ? money((earned / sales) * 100) : 0);
/** When a bill was made. Bills that were entered later count on their own day. */
const madeAt = (day, enteredAt) => iso(enteredAt && dayOf(enteredAt) === day ? enteredAt : momentOf(day, '12:00'));
/** All the names under which the screens of the old app look for these amounts. */
const amounts = (earned, rate) => ({
  commission: earned, commissionAmount: earned, commissionEarned: earned, totalCommission: earned, commissionRate: rate, commissionPercent: rate, commissionPercentage: rate, rateDisplay: null, commissionState: 'COMPLETE', commissionStatus: 'COMPLETE',
  hasMissingConfiguration: false, hasMissingInvoiceData: false, hasUnresolvedInvoiceItems: false,
});

function presentBill(row, payouts) {
  const note = { RETURN: `Return ${row.reference}`, EXCHANGE: `Exchange ${row.reference}` }[row.kind] || null;
  const madeOn = madeAt(row.day, row.entered_at);
  return {
    id: row.is_sale ? String(row.invoice_id) : `${row.invoice_id}-${row.reference}`, billId: row.invoice_id, billNumber: row.invoice_id, invoiceId: String(row.invoice_id), invoiceNumber: row.invoice_no, invoiceNo: row.invoice_no, customerName: row.customer_name || 'Walk-in Customer', storeName: row.branch_name,
    billAmount: row.sales, saleAmount: row.sales, amount: row.sales, ...amounts(row.commission, rateOf(row.rate, row.commission, row.sales)),
    eventType: EVENTS[row.kind], status: payouts.statusOf(row.day), generatedDate: madeOn, createdAt: madeOn, date: madeOn, paymentDate: payouts.paidOn(row.day), remarks: note, description: note,
  };
}
async function billsOf(employee, period, query, { limit, best } = {}) {
  const paging = pageOf(query, { limit });
  const [{ items, total }, payouts] = await Promise.all([
    commission.billsOf(employee.id, period, { limit: paging.limit, page: Math.floor(paging.offset / paging.limit) + 1 }, { best }), payoutsOf(employee.id),
  ]);
  return { bills: items.map((row) => presentBill(row, payouts)), pagination: pagination(paging, total) };
}
/** The period of a list. Everything when the app did not choose one. */
const periodOf = ({ startDate, endDate, month }) => {
  if (month) {
    const chosen = monthOf({ month });
    return monthRange(chosen.year, chosen.month);
  }
  return readPeriod({ from: dayFrom(startDate) || FIRST_DAY, to: dayFrom(endDate) || dayOf(Date.now()) }, { max: 40000 });
};

// Routes ----------------------------------------------------------------------------------------

router.get('/employee/commission/wallet', ...mineOnly, handle(async (req, res) => {
  const [earnings, { bills }] = await Promise.all([earningsOf(req.employee), billsOf(req.employee, ever(), {}, { limit: 50 })]);
  const { payouts, pending, today, monday, all, ofMonth, ofLastMonth } = earnings;
  const names = monthNames(today);
  return res.json({
    success: true,
    data: {
      netSalary: payouts.netSalary, unresolvedInvoiceCount: 0, totalsComplete: true, totalEarnings: money(payouts.netSalary + pending), totalCommissionBalance: pending, currentMonthCommission: ofMonth.commission, lastMonthCommission: ofLastMonth.commission, lifetimeCommission: all.commission, pendingCommission: pending,
      paidCommission: payouts.paid, recentTransactions: bills,
      today: { date: today, ...inPeriod(earnings.ofToday), label: "Today's Commission" },
      yesterday: { date: addDays(today, -1), ...inPeriod(earnings.ofYesterday), label: "Yesterday's Commission" },
      thisWeek: { from: monday, to: addDays(monday, 6), ...inPeriod(earnings.ofWeek), label: "This Week's Commission" },
      thisMonth: { month: today.slice(0, 7), monthName: names.month, year: names.year, ...inPeriod(ofMonth), pendingCommission: pending, paidCommission: payouts.paid, label: `${names.month} Commission` },
      monthlySummary: { ...names, totalBills: ofMonth.bills, totalSalesAmount: ofMonth.sales, totalCommissionEarned: ofMonth.commission, paidCommission: payouts.paid, pendingCommission: pending },
      statistics: statistics(earnings),
    },
  });
}));

router.get('/employee/commission/history', ...mineOnly, handle(async (req, res) => {
  const { bills, pagination: page } = await billsOf(req.employee, periodOf(req.query), req.query, { limit: 20 });
  return res.json({ success: true, data: { transactions: bills, totalCount: page.total, currentPage: page.page, totalPages: page.totalPages } });
}));

router.get('/employee/commission/details', ...mineOnly, handle(async (req, res) => {
  const [earnings, { bills }] = await Promise.all([earningsOf(req.employee), billsOf(req.employee, ever(), { limit: 10 }, { best: true })]);
  const months = Map.groupBy(earnings.days, ({ day }) => day.slice(0, 7));
  return res.json({
    success: true,
    data: {
      employeeName: nameOf(req.employee), employeeId: req.employee.employeeCode, designation: req.employee.designation || 'Staff', performanceSummary: statistics(earnings),
      monthlyBreakdown: [...months].reverse().map(([month, days]) => {
        const { sales, commission: earned, bills: count } = sumOf(days);
        return { ...monthNames(month), commissionEarned: earned, salesAmount: sales, billCount: count };
      }),
      topPerformingBills: bills,
    },
  });
}));

router.get('/employee/commission/dashboard-widget', ...mineOnly, handle(async (req, res) => {
  const { ofToday, ofMonth, pending, all } = await earningsOf(req.employee);
  return res.json({ success: true, data: { todayCommission: ofToday.commission, currentMonthCommission: ofMonth.commission, pendingCommission: pending, lifetimeCommission: all.commission } });
}));

router.get('/mobile/commission/transactions', ...mineOnly, handle(async (req, res) => {
  const { bills, pagination: page } = await billsOf(req.employee, periodOf(req.query), req.query, { limit: 50 });
  return res.json({ success: true, data: { transactions: bills, pagination: page } });
}));

/** What happened at the tills: sales, returns and exchanges. The old backend heard of them by webhook. */
router.get('/mobile/commission/webhook-logs', ...mineOnly, handle(async (req, res) => {
  const { bills } = await billsOf(req.employee, ever(), req.query, { limit: 20 });
  return res.json({ success: true, data: bills.map((bill) => ({ ...bill, status: 'SUCCESS', deliveryStatus: 'SUCCESS', approvalStatus: bill.status.toUpperCase(), errorMessage: null })), total: bills.length });
}));

/** The screens open a bill by its number, and some by the invoice number, which the app shows with HWM- in front. */
async function billIdOf(text) {
  if (/^\d{1,9}$/.test(text)) return Number(text);
  const bill = await crm.crmInvoice.findFirst({ where: { invoice_no: { in: [text, text.replace(/^HWM-/, '')] } }, select: { id: true } });
  if (!bill) throw notFound('Bill not found');
  return bill.id;
}
const isBack = (line) => line.kind === 'RETURN' || line.kind === 'EXCHANGE_RETURN';
const KINDS = { RETURN: 'Returned: ', EXCHANGE_RETURN: 'Returned in an exchange: ', EXCHANGE_SALE: 'Given in an exchange: ' };
router.get('/mobile/commission/bill/:billId', ...mineOnly, handle(async (req, res) => {
  const [{ invoice, lines }, payouts] = await Promise.all([billIdOf(req.params.billId).then((id) => commission.billOf(req.employee.id, id)), payoutsOf(req.employee.id)]);
  const sum = (rows, key) => money(rows.reduce((total, row) => total + row[key], 0));
  const [sales, earned] = [sum(lines, 'amount'), sum(lines, 'commission')];
  const rates = new Set(lines.map((line) => `${line.rate_type} ${line.rate}`));
  const rate = rateOf(rates.size === 1 && lines[0].rate_type === 'PERCENT' ? lines[0].rate : null, earned, sales);
  const status = payouts.statusOf(invoice.invoice_date).toUpperCase();
  const madeOn = madeAt(invoice.invoice_date, invoice.createdAt);
  const priceOf = (line) => (line.quantity ? money(line.amount / line.quantity) : line.amount);
  const name = nameOf(req.employee);
  return res.json({
    success: true,
    data: {
      id: String(invoice.id), billId: invoice.id, billNumber: invoice.id, invoiceNumber: invoice.invoice_no, invoiceNo: invoice.invoice_no, saleAmount: sales, billAmount: sales, eligibleSaleAmount: sales, grossSale: sum(lines.filter((line) => !isBack(line)), 'amount'),
      ...amounts(earned, rate), commissionSource: 'BILL', recordedCommissionAmount: earned, reconciliationMessage: null, oldAmount: 0, newAmount: sales, oldCommission: 0, newCommission: earned, status, approvalStatus: status,
      description: lines.some(isBack) ? 'Goods of this bill came back.' : null, date: madeOn, createdAt: madeOn, customerName: invoice.customer_name, customerPhone: null, paymentMode: invoice.payment_mode, storeName: invoice.branch_name, employee: { name, code: req.employee.employeeCode },
      products: lines.filter((line) => !isBack(line)).map((line) => ({ name: line.product_name, productName: line.product_name, quantity: line.quantity, price: priceOf(line), lineTotal: line.amount, salesmanName: name })),
      productCommissionBreakdown: lines.map((line) => ({
        productName: `${KINDS[line.kind] || ''}${line.product_name}`, category: line.sub_category, subcategoryName: line.sub_category, quantity: line.quantity, unitPrice: priceOf(line), totalAmount: line.amount, saleAmount: line.amount, eligibleSaleAmount: line.amount, commissionType: line.rate_type === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
        fixedBasis: 'UNIT', commissionRate: line.rate, commissionAmount: line.commission, commissionState: 'COMPLETE', configurationMessage: line.before_tax ? 'Counted on the price without GST.' : null,
      })),
    },
  });
}));

/** Sales and commission by day, week or month: of an employee for HR, otherwise one's own. */
const startOf = { day: (day) => day, week: (day) => addDays(day, 1 - weekdayOf(day)), month: (day) => `${day.slice(0, 7)}-01` };
const endOf = { day: (day) => day, week: (day) => addDays(day, 6), month: (day) => monthRange(Number(day.slice(0, 4)), Number(day.slice(5, 7))).to };
async function sendReport(req, res, employee) {
  const by = Object.hasOwn(startOf, req.query.groupBy) ? req.query.groupBy : 'day';
  const days = await commission.daysOf(employee.id, readPeriod({ from: dayFrom(req.query.from), to: dayFrom(req.query.to) }, { max: 3700 }));
  const groups = Map.groupBy(days, ({ day }) => startOf[by](day));
  return res.json({
    success: true,
    data: [...groups].reverse().map(([start, rows]) => {
      const { sales, commission: earned, bills } = sumOf(rows);
      return { periodStart: start, periodEnd: endOf[by](start), employeeId: employee.id, employeeName: nameOf(employee), employeeCode: employee.employeeCode, netSales: sales, billCount: bills, commissionRate: rateOf(null, earned, sales), commissionAmount: earned };
    }),
  });
}
router.get('/commission/report', signedIn, (req, _res, next) => next(req.query.employeeId ? undefined : 'route'), can('commission'), handle(async (req, res) => sendReport(req, res, await findStaff(req.crmUser, req.query.employeeId))));
router.get('/commission/report', ...mineOnly, handle((req, res) => sendReport(req, res, req.employee)));

module.exports = router;
