/** The wallet: salary advances, expense claims, RKD commission and bank details. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, notFound } = require('../../common/http/errors');
const { idOf } = require('../../common/validators/fields');
const { money } = require('../../common/utils/documentNumber');
const { hasCrmPermission } = require('../crm/middleware/crmAuth');
const claims = require('../hr/claims/claims.service');
const { openBank, requestBankChange, tellHr } = require('../hr/me/me.service');
const { can, nameOf, staffWhere } = require('../hr/shared/access');
const { sendFile } = require('../hr/shared/files.service');
const { getSettings } = require('../hr/shared/settings');
const { maskPrivate, readBox } = require('../hr/staff/staff.service');
const { categoryOf, label } = require('./payroll.service');
const { sendPdf } = require('./pdf');
const { pdfImage } = require('./pdfImage');
const { decision, decideOnce } = require('./reviews');
const { changes, dayFrom, fileUrl, iso, keepFile, listOf, mine, moment, reasonOf, requestsOf, signedIn } = require('./shared');

const router = express.Router();
const WITH_PERSON = { employee: { include: { branch: true, hrSalary: { select: { advance_limit: true } } } } };
const mineOnly = ({ employee }) => ({ employee_id: employee.id });

// Advances --------------------------------------------------------------------------------------

function presentAdvance(row) {
  const isRepaid = row.status === 'REPAID';
  const paidEmis = isRepaid ? row.months : Math.min(row.months, Math.floor((row.paid_amount + 0.01) / row.monthly_emi));
  return {
    id: row.id, employeeId: row.employee_id, amount: row.amount, months: row.months, monthlyEmi: row.monthly_emi, paidAmount: row.paid_amount, remainingAmount: money(row.amount - row.paid_amount), paidEmis, pendingEmis: row.months - paidEmis, reason: row.reason, status: isRepaid ? 'COMPLETED' : row.status,
    requestedOn: iso(row.createdAt), approvedAt: ['APPROVED', 'REPAID'].includes(row.status) ? iso(row.reviewed_at) : null, reviewedAt: iso(row.reviewed_at), reviewedBy: row.reviewed_by_name, reviewNote: row.review_note,
  };
}
const presentAdvanceForHr = ({ employee, ...row }) => ({ ...presentAdvance(row), employeeCode: employee.employeeCode, employeeName: nameOf(employee), designation: employee.designation || 'Staff', department: employee.department || 'General', advanceLimit: employee.hrSalary?.advance_limit ?? 0 });

router.get('/employee/wallet', ...mine('wallet'), handle(async (req, res) => {
  const where = mineOnly(req);
  const [{ limit, used, available }, { rows, pagination: page }, active, waiting, rkd] = await Promise.all([
    claims.advanceRoom(crm, req.employee.id), listOf('hrAdvance', req.query, { where, orderBy: { id: 'desc' } }), crm.hrAdvance.findMany({ where: { ...where, status: { in: ['PENDING', 'APPROVED'] } }, orderBy: { id: 'desc' } }),
    crm.hrExpense.aggregate({ where: { ...where, status: 'PENDING' }, _sum: { amount: true } }), crm.hrRkdRequest.findMany({ where: { ...where, status: 'APPROVED', payslip_id: null }, orderBy: { id: 'desc' }, take: 50 }),
  ]);
  const pendingAmount = money(active.filter((row) => row.status === 'PENDING').reduce((sum, row) => sum + row.amount, 0));
  const approvedAmount = money(used - pendingAmount);
  return res.json({
    success: true,
    wallet: {
      id: String(req.employee.id), availableBalance: 0, advanceLimit: limit, usedAmount: used, usedAdvance: used, pendingAmount, pendingAdvance: pendingAmount, approvedAmount, approvedAdvance: approvedAmount, remainingAmount: available, remainingAdvance: available, remainingAdvanceLimit: available, canApply: available > 0,
      pendingClaims: money(waiting._sum.amount || 0), cardNumber: `HK-${req.employee.employeeCode}`, isActive: true, activeAdvance: active.length ? presentAdvance(active[0]) : null, advances: rows.map(presentAdvance), transactions: [],
      rkdEarnings: rkd.map((row) => ({ id: `RKD-${row.id}`, requestId: row.id, reference: row.sale_reference || `RKD-${row.id}`, description: 'RKD Incentive', amount: row.commission_amount, approvedAt: iso(row.reviewed_at), status: 'APPROVED_EARNING', salaryMonth: row.salary_month, salaryYear: row.salary_year, payrollId: null, includedInPayslip: false, withdrawable: false })),
    },
    pagination: page,
  });
}));
router.post('/employee/wallet/advance', ...mine('wallet'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const row = await claims.askAdvance(employee, { amount: body.amount, months: body.months, reason: reasonOf(body.reason, 'Advance') });
  await tellHr(employee, 'payroll', 'Salary advance', `${row.amount} in ${row.months} instalments`);
  return res.status(201).json({ success: true, message: 'Salary advance request submitted successfully.', advance: presentAdvance(row) });
}));

router.get('/payroll/admin/advances', signedIn, can('payroll'), handle(async (req, res) => {
  const wanted = String(req.query.status || 'ALL').toUpperCase();
  const { rows, pagination: page } = await requestsOf('hrAdvance', { ...req.query, status: wanted === 'COMPLETED' ? 'REPAID' : wanted }, { where: { employee: staffWhere(req.crmUser) }, include: WITH_PERSON });
  return res.json({ success: true, advances: rows.map(presentAdvanceForHr), pagination: page });
}));
router.put('/payroll/admin/advances/:id/review', signedIn, can('payroll', 'canEdit'), handle(async (req, res) => {
  const { action, months, reviewNote } = req.body || {};
  const status = { APPROVE: 'APPROVED', REJECT: 'REJECTED' }[String(action).toUpperCase()] || action;
  const { id } = await decideOnce(req, 'advance', 'hrAdvance', req.params.id, { ...decision({ status, reviewNote: String(reviewNote || '').trim() || undefined }), ...(months ? { months } : {}) });
  const row = presentAdvanceForHr(await crm.hrAdvance.findUnique({ where: { id }, include: WITH_PERSON }));
  return res.json({ success: true, message: status === 'APPROVED' ? `Salary advance approved successfully with ${row.months} EMI months.` : 'Salary advance request rejected.', advance: row });
}));

// Expenses --------------------------------------------------------------------------------------

const CATEGORIES = { ACCOMMODATION: 'STAY', STATIONERY: 'SUPPLIES' };
const WITH_SLIP = { payslip: { select: { status: true } } };
function presentExpense(req, { payslip, ...row }, employee) {
  const receipt = fileUrl(req, row.receipt_file_id);
  return {
    id: String(row.id), employeeId: String(employee.id), employeeName: nameOf(employee), department: employee.department || 'Unassigned', category: categoryOf(row.category), amount: row.amount, description: row.description, date: moment(row.day), status: payslip?.status === 'PAID' ? 'reimbursed' : row.status.toLowerCase(),
    submittedOn: iso(row.createdAt), reviewedBy: row.reviewed_by_name, reviewNote: row.review_note, hasReceipt: Boolean(receipt), receiptUrl: receipt, receiptPdfUrl: receipt && `/api/expenses/${row.id}/receipt`,
  };
}
const presentExpenseForHr = (req, { employee, ...row }) => ({ ...presentExpense(req, row, employee), employeeId: employee.employeeCode });

router.get('/employee/expenses', ...mine('expenses'), handle(async (req, res) => {
  const { rows, pagination: page } = await listOf('hrExpense', req.query, { where: mineOnly(req), include: WITH_SLIP, orderBy: { id: 'desc' }, limit: 100 });
  return res.json({ success: true, expenses: rows.map((row) => presentExpense(req, row, req.employee)), pagination: page });
}));
router.post('/employee/expenses', ...mine('expenses'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const key = body.requestId ? String(body.requestId) : undefined;
  const sent = key && (await crm.hrExpense.findFirst({ where: { submission_key: key, employee_id: employee.id } }));
  // The app sends the form again when it got no answer.
  if (sent) return res.status(201).json({ success: true, replayed: true, message: 'Expense filed successfully!', expense: presentExpense(req, sent, employee) });
  const category = String(body.category || '').toUpperCase();
  const file = body.imageBase64 ? await keepFile(body.imageBase64, { employee, userId: req.crmUser.id, name: 'receipt' }) : undefined;
  const drop = () => file && crm.hrFile.deleteMany({ where: { id: file } });
  const row = await claims.addExpense(employee, { category: CATEGORIES[category] || category, amount: body.amount, day: dayFrom(body.date), description: body.description, receipt_file_id: file, submission_key: key }).catch(async (err) => {
    await drop();
    throw err;
  });
  if (file && row.receipt_file_id !== file) await drop();
  else await tellHr(employee, 'payroll', 'Expense claim', `${row.amount} for ${row.category.toLowerCase()}`);
  return res.status(201).json({ success: true, replayed: false, message: 'Expense filed successfully!', expense: presentExpense(req, row, employee) });
}));
/** The app opens a receipt as a PDF, whatever was photographed. */
router.get('/expenses/:id/receipt', signedIn, handle(async (req, res) => {
  const { crmUser } = req;
  const people = hasCrmPermission(crmUser, 'hr_payroll', 'canView') ? { OR: [{ userId: crmUser.id }, staffWhere(crmUser)] } : { userId: crmUser.id };
  const row = await crm.hrExpense.findFirst({ where: { id: idOf(req.params.id), employee: people }, include: WITH_PERSON });
  const file = row?.receipt_file_id && (await crm.hrFile.findUnique({ where: { id: row.receipt_file_id } }));
  if (!file) throw notFound('Receipt not found.');
  if (file.mime_type === 'application/pdf') return sendFile(res, file);
  const image = pdfImage(file);
  return sendPdf(res, `receipt-${row.id}`, {
    title: 'Expense receipt', lines: [`${nameOf(row.employee)} (${row.employee.employeeCode})`, row.employee.branch?.name || ''],
    sections: [{ figures: [['Amount', `₹${row.amount.toLocaleString('en-IN')}`], ['Category', label(categoryOf(row.category))], ['Day', row.day], ['Status', label(row.status)]] }, { heading: 'Receipt', note: row.description, ...(image ? { image } : {}) }, ...(image ? [] : [{ note: 'This photo cannot be shown here. Please open it in the CRM.' }])],
  });
}));

router.get('/hr/expenses', signedIn, can('payroll'), handle(async (req, res) => {
  const { rows, pagination: page } = await requestsOf('hrExpense', req.query, { where: { employee: staffWhere(req.crmUser) }, include: { ...WITH_PERSON, ...WITH_SLIP } });
  return res.json({ success: true, expenses: rows.map((row) => presentExpenseForHr(req, row)), pagination: page });
}));
for (const [path, status] of [['approve', 'APPROVED'], ['reject', 'REJECTED']]) {
  router.post(`/hr/expenses/:id/${path}`, signedIn, can('payroll', 'canEdit'), handle(async (req, res) => {
    const { id } = await decideOnce(req, 'expense', 'hrExpense', req.params.id, decision({ status, reviewNote: req.body?.reviewNote }));
    return res.json({ success: true, message: `Expense ${status.toLowerCase()} successfully.`, expense: presentExpenseForHr(req, await crm.hrExpense.findUnique({ where: { id }, include: { ...WITH_PERSON, ...WITH_SLIP } })) });
  }));
}

// RKD -------------------------------------------------------------------------------------------

const adjustmentOf = (row) => (row.status !== 'APPROVED' ? row.status : row.payslip_id ? 'ADJUSTED_IN_PAYROLL' : 'APPROVED');
const presentRkd = (row) => ({
  id: row.id, employeeId: row.employee_id, productName: row.product_name, quantity: row.quantity, commissionAmount: row.commission_amount, saleReference: row.sale_reference, particulars: row.particulars, status: row.status, rejectionReason: row.status === 'REJECTED' ? row.review_note : null, reviewedByName: row.reviewed_by_name,
  reviewedAt: iso(row.reviewed_at), payrollId: row.payslip_id, salaryMonth: row.salary_month, salaryYear: row.salary_year, isSalaryCredited: Boolean(row.payslip_id), adjustmentStatus: adjustmentOf(row), createdAt: iso(row.createdAt),
});
router.get('/employee/rkd', ...mine('rkd'), handle(async (req, res) => {
  const status = String(req.query.status || 'ALL').toUpperCase();
  const { rows, pagination: page } = await listOf('hrRkdRequest', req.query, { where: { ...mineOnly(req), ...(status === 'ALL' ? {} : { status }) }, orderBy: { id: 'desc' }, limit: 100 });
  return res.json({ success: true, requests: rows.map(presentRkd), pagination: page });
}));
/** Only a first proposal for the form. HR decides on the amount that was sent. */
router.post('/employee/rkd/calculate', ...mine('rkd'), handle(async (req, res) => {
  const { productName, quantity, saleAmount } = req.body || {};
  const pieces = Math.min(100000, Math.max(1, Math.trunc(Number(quantity)) || 1));
  const sale = Math.max(0, Number(saleAmount) || 0);
  const rate = req.employee.commissionPercentage || (await getSettings()).payroll.default_commission_percent;
  const amount = rate ? ((sale || pieces * 500) * rate) / 100 : sale ? sale * 0.05 : pieces * 500;
  return res.json({ success: true, commissionAmount: money(amount), rate, productName: productName || 'Standard Product', quantity: pieces });
}));
router.get('/employee/rkd/:id', ...mine('rkd'), handle(async (req, res) => {
  const row = await crm.hrRkdRequest.findFirst({ where: { ...mineOnly(req), id: idOf(req.params.id) } });
  if (!row) throw notFound('RKD request not found.');
  return res.json({ success: true, rkd: presentRkd(row) });
}));
router.post('/employee/rkd', ...mine('rkd'), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  const reference = String(body.saleReference || '').trim().toUpperCase() || null;
  const key = body.requestId ? String(body.requestId) : undefined;
  const replayed = key && (await crm.hrRkdRequest.findFirst({ where: { ...mineOnly(req), submission_key: key } }));
  const same = !replayed && reference && (await crm.hrRkdRequest.findFirst({ where: { ...mineOnly(req), sale_reference: reference, status: { notIn: ['REJECTED', 'CANCELLED'] } } }));
  if (same) return res.status(400).json({ success: false, message: 'An RKD request already exists for this sale reference.', errorCode: 'rkd/duplicate-sale-reference', existingRequestId: String(same.id) });
  const row = replayed || (await claims.addRkd(employee, { product_name: body.productName, quantity: body.quantity, commission_amount: body.commissionAmount, sale_reference: reference, particulars: body.particulars, submission_key: key }));
  if (!replayed) await tellHr(employee, 'payroll', 'RKD commission', `${row.commission_amount} for ${row.product_name}`);
  return res.status(201).json({ success: true, message: replayed ? 'RKD Request retrieved (idempotent replay).' : 'RKD Request submitted successfully!', rkd: presentRkd(row) });
}));

// Bank ------------------------------------------------------------------------------------------

/** Account numbers are only ever shown by their last digits. */
const presentBank = (d = {}, employee) => ({ bankName: d.bank_name || null, accountNumber: d.account_number || null, ifscCode: d.ifsc || null, accountType: d.account_type || 'Savings', branchName: d.bank_branch || null, accountHolder: d.account_holder || nameOf(employee) });
const bankIn = (body, employee) => ({
  bank_name: body.bankName, account_number: String(body.accountNumber || '').replace(/[\s-]/g, ''), ifsc: String(body.ifscCode || '').trim(), account_type: /current/i.test(body.accountType) ? 'Current' : 'Savings', bank_branch: body.branchName || null, account_holder: body.accountHolder || nameOf(employee), reason: body.reason || undefined,
});
router.get('/employee/wallet/bank-details', ...mine(), handle(async (req, res) => {
  const { employee } = req;
  const last = await crm.hrBankChangeRequest.findFirst({ where: mineOnly(req), orderBy: { id: 'desc' } });
  return res.json({
    success: true, bankDetails: presentBank(maskPrivate(readBox(employee.hrProfile?.private_box)), employee), latestRequest: last && { id: last.id, status: last.status, reason: last.reason, createdAt: iso(last.createdAt) },
    // The new details go to HR together with the request, so nobody has to ask for permission first.
    canEditDirectly: last?.status !== 'PENDING',
  });
}));
const changeBank = [...mine(), changes, handle(async (req, res) => {
  const { employee, body = {} } = req;
  if (!body.accountNumber) throw badRequest('Please enter the new bank details. HR then checks them.');
  const row = await requestBankChange(employee, bankIn(body, employee));
  await tellHr(employee, 'payroll', 'Bank change', 'new bank details');
  return res.json({ success: true, message: 'Your new bank details were sent to HR. They count as soon as HR approves them.', request: { id: row.id, status: row.status, createdAt: iso(row.createdAt) } });
})];
router.post('/employee/wallet/bank-details', ...changeBank);
router.post('/employee/wallet/bank-details/request', ...changeBank);

router.get('/admin/bank-edit-requests', signedIn, can('payroll'), handle(async (req, res) => {
  const { rows, pagination: page } = await requestsOf('hrBankChangeRequest', req.query, { where: { employee: staffWhere(req.crmUser) }, include: { employee: { include: { hrProfile: { select: { private_box: true } } } } } });
  const requests = rows.map(({ employee, ...row }) => ({
    id: row.id, employeeId: employee.id, employeeName: nameOf(employee), employeeCode: employee.employeeCode, department: employee.department || 'General', currentBank: presentBank(maskPrivate(readBox(employee.hrProfile?.private_box)), employee), requestedBank: presentBank(openBank(row).details, employee),
    reason: row.reason, status: row.status, createdAt: iso(row.createdAt),
  }));
  return res.json({ success: true, requests, pagination: page });
}));
router.post('/admin/bank-edit-requests/:id/action', signedIn, can('payroll', 'canEdit'), handle(async (req, res) => {
  const { id, status } = await decideOnce(req, 'bank', 'hrBankChangeRequest', req.params.id, decision({ status: String(req.body?.action || '').toUpperCase() }));
  return res.json({ success: true, message: `Bank edit request ${status.toLowerCase()} successfully.`, request: { id, status } });
}));

module.exports = router;
