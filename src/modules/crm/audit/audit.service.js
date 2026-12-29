/**
 * HQ Audit & Compliance Service
 * - Reuses existing Hopkid CRM, POS, Ecommerce, Purchase, Inventory, Expense, and Audit tables.
 * - Zero duplicate financial transaction records.
 * - NEVER silently modifies original invoices, payments, purchases, expenses, or stock levels.
 * - Audit plans, findings, stock counts, compliance checklists, and document metadata live in CrmMasterRecord.
 */
const { crm } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { documentNumber } = require('../../../common/utils/documentNumber');
const accounting = require('../accounting/accounting.service');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const safeNum = (n) => {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
};

const COLLECTIONS = {
  PLANS: 'audit_plans',
  FINDINGS: 'audit_findings',
  DOCUMENTS: 'audit_documents',
  STOCK_COUNTS: 'audit_stock_counts',
  COMPLIANCE: 'audit_compliance_items',
};

function currentFinancialYear() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const start = m >= 4 ? y : y - 1;
  return `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

function parseDateOnly(raw) {
  if (!raw) return null;
  const s = String(raw).trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function inDateRange(dateStr, from, to) {
  const d = parseDateOnly(dateStr);
  if (!d) return true;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

async function getMetaLookups() {
  const [branches, employeesRaw, users] = await Promise.all([
    crm.crmBranch.findMany({ select: { id: true, name: true, code: true, active: true }, orderBy: { name: 'asc' } }),
    crm.crmEmployee.findMany({ select: { id: true, firstName: true, lastName: true, designation: true }, orderBy: { firstName: 'asc' } }),
    crm.crmUser.findMany({ select: { id: true, name: true, email: true, role: { select: { name: true } } }, orderBy: { name: 'asc' } }),
  ]);
  const employees = employeesRaw.map((e) => ({
    id: e.id,
    name: [e.firstName, e.lastName].filter(Boolean).join(' ').trim() || `Employee #${e.id}`,
    designation: e.designation || '',
  }));
  return {
    branches,
    branchMap: new Map(branches.map((b) => [b.id, b])),
    employees,
    users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role?.name || '' })),
  };
}

// ---------------------------------------------------------------------------
// 1 & 2. Internal Audit & External / CA Audit Plans
// ---------------------------------------------------------------------------
async function listPlans({ auditType, financialYear, branchId, status, search }) {
  const records = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTIONS.PLANS },
    orderBy: { createdAt: 'desc' },
  });
  const q = String(search || '').trim().toLowerCase();
  const rows = records
    .map((r) => {
      const d = r.data && typeof r.data === 'object' ? r.data : {};
      return {
        id: r.id,
        code: r.code || `AUD-${r.id}`,
        title: r.name,
        auditType: String(d.auditType || 'INTERNAL').toUpperCase(),
        financialYear: d.financialYear || currentFinancialYear(),
        periodFrom: d.periodFrom || '',
        periodTo: d.periodTo || '',
        branchId: d.branchId ?? null,
        branchName: d.branchName || 'All Branches (Consolidated HQ)',
        leadAuditor: d.leadAuditor || 'Unassigned',
        assignedRole: d.assignedRole || (d.auditType === 'EXTERNAL_CA' ? 'CA Auditor' : 'Accountant'),
        scope: d.scope || '',
        status: String(d.status || 'PLANNED').toUpperCase(),
        signoffNotes: d.signoffNotes || '',
        submittedAt: d.submittedAt || null,
        completedAt: d.completedAt || null,
        completedBy: d.completedBy || null,
        createdBy: d.createdBy || 'System',
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    })
    .filter((r) => {
      if (auditType && auditType !== 'ALL' && r.auditType !== String(auditType).toUpperCase()) return false;
      if (financialYear && financialYear !== 'ALL' && r.financialYear !== financialYear) return false;
      if (branchId && String(r.branchId || '') !== String(branchId)) return false;
      if (status && status !== 'ALL' && r.status !== String(status).toUpperCase()) return false;
      if (q && !`${r.code} ${r.title} ${r.leadAuditor} ${r.branchName} ${r.scope}`.toLowerCase().includes(q)) return false;
      return true;
    });

  return {
    items: rows,
    summary: {
      total: rows.length,
      planned: rows.filter((r) => r.status === 'PLANNED').length,
      inProgress: rows.filter((r) => r.status === 'IN_PROGRESS').length,
      submitted: rows.filter((r) => r.status === 'SUBMITTED_FOR_CA').length,
      completed: rows.filter((r) => r.status === 'COMPLETED').length,
    },
  };
}

async function createPlan(body, actorName) {
  const title = String(body.title || '').trim();
  if (!title) throw badRequest('Audit title is required.');
  const auditType = body.auditType === 'EXTERNAL_CA' ? 'EXTERNAL_CA' : 'INTERNAL';
  const code = documentNumber(auditType === 'EXTERNAL_CA' ? 'CAA' : 'IAU');
  const { branchMap } = await getMetaLookups();
  const branchId = body.branchId ? Number(body.branchId) : null;
  const branchName = branchId ? branchMap.get(branchId)?.name || `Branch #${branchId}` : 'All Branches (Consolidated HQ)';

  return crm.crmMasterRecord.create({
    data: {
      collection: COLLECTIONS.PLANS,
      code,
      name: title,
      active: 1,
      data: {
        auditType,
        financialYear: body.financialYear || currentFinancialYear(),
        periodFrom: parseDateOnly(body.periodFrom) || '',
        periodTo: parseDateOnly(body.periodTo) || '',
        branchId,
        branchName,
        leadAuditor: String(body.leadAuditor || '').trim() || 'Unassigned',
        assignedRole: body.assignedRole || (auditType === 'EXTERNAL_CA' ? 'CA Auditor' : 'Accountant'),
        scope: String(body.scope || '').trim(),
        status: 'PLANNED',
        createdBy: actorName || 'System',
      },
    },
  });
}

async function updatePlan(id, body, actorName) {
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTIONS.PLANS } });
  if (!existing) throw notFound('Audit plan not found.');
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const nextStatus = body.status ? String(body.status).toUpperCase() : prev.status || 'PLANNED';
  const allowed = ['PLANNED', 'IN_PROGRESS', 'SUBMITTED_FOR_CA', 'COMPLETED'];
  if (!allowed.includes(nextStatus)) throw badRequest('Invalid audit plan status.');

  const data = {
    ...prev,
    ...(body.leadAuditor !== undefined ? { leadAuditor: String(body.leadAuditor || '').trim() } : {}),
    ...(body.scope !== undefined ? { scope: String(body.scope || '').trim() } : {}),
    ...(body.signoffNotes !== undefined ? { signoffNotes: String(body.signoffNotes || '').trim() } : {}),
    status: nextStatus,
    ...(nextStatus === 'SUBMITTED_FOR_CA' && !prev.submittedAt ? { submittedAt: new Date().toISOString() } : {}),
    ...(nextStatus === 'COMPLETED' ? { completedAt: new Date().toISOString(), completedBy: actorName || 'CA Auditor' } : {}),
  };

  return crm.crmMasterRecord.update({
    where: { id: existing.id },
    data: { name: body.title ? String(body.title).trim() : existing.name, data },
  });
}

// ---------------------------------------------------------------------------
// 3. GST Audit & Reconciliation (live read-only discrepancy detection)
// ---------------------------------------------------------------------------
async function getGstAudit({ branchId, from, to }) {
  const gst = await accounting.getGstSummary({ branchId, from, to });
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;

  const [invoices, purchases] = await Promise.all([
    crm.crmInvoice.findMany({ where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' } }),
    crm.crmPurchase.findMany({ orderBy: { createdAt: 'desc' } }),
  ]);

  const discrepancies = [];
  for (const inv of invoices) {
    if (!inDateRange(inv.invoice_date || inv.createdAt, f, t)) continue;
    if (bId && Number(inv.branch_id) !== bId) continue;
    const items = Array.isArray(inv.items) ? inv.items : [];
    const missingHsn = items.filter((it) => !String(it.hsn_code || it.hsnCode || it.hsn || '').trim()).length;
    const zeroTax = items.filter((it) => safeNum(it.tax_rate ?? it.gst_rate ?? 0) === 0).length;
    if (missingHsn > 0) {
      discrepancies.push({
        id: `INV-HSN-${inv.id}`,
        docType: 'SALE_INVOICE',
        reference: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        party: inv.customer_name,
        branch: inv.branch_name || '—',
        issue: `Missing HSN code on ${missingHsn} item line(s)`,
        severity: 'MEDIUM',
        amount: round2(inv.total_amount),
      });
    }
    if (zeroTax > 0 && safeNum(inv.total_amount) > 0) {
      discrepancies.push({
        id: `INV-TAX0-${inv.id}`,
        docType: 'SALE_INVOICE',
        reference: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        party: inv.customer_name,
        branch: inv.branch_name || '—',
        issue: `${zeroTax} item line(s) billed at 0% GST`,
        severity: 'LOW',
        amount: round2(inv.total_amount),
      });
    }
  }

  for (const p of purchases) {
    if (!inDateRange(p.purchase_date || p.createdAt, f, t)) continue;
    if (bId && Number(p.branch_id) !== bId) continue;
    const items = Array.isArray(p.items) ? p.items : [];
    const missingHsn = items.filter((it) => !String(it.hsn_code || it.hsnCode || it.hsn || '').trim()).length;
    if (missingHsn > 0) {
      discrepancies.push({
        id: `PUR-HSN-${p.id}`,
        docType: 'PURCHASE_BILL',
        reference: p.bill_no,
        date: parseDateOnly(p.purchase_date || p.createdAt),
        party: p.supplier_name,
        branch: p.branch_id ? `Branch #${p.branch_id}` : 'HQ',
        issue: `Missing HSN code on ${missingHsn} purchase line(s) (ITC risk)`,
        severity: 'HIGH',
        amount: round2(p.total_amount),
      });
    }
  }

  return {
    ...gst,
    discrepancyCount: discrepancies.length,
    discrepancies,
  };
}

// ---------------------------------------------------------------------------
// 4. Purchase & Sales Audit (live verification + discrepancy check)
// ---------------------------------------------------------------------------
async function getPurchaseSalesAudit({ branchId, from, to }) {
  const f = parseDateOnly(from);
  const t = parseDateOnly(to);
  const bId = branchId ? Number(branchId) : null;
  const { branchMap } = await getMetaLookups();

  const [invoices, purchases] = await Promise.all([
    crm.crmInvoice.findMany({ orderBy: { createdAt: 'desc' } }),
    crm.crmPurchase.findMany({ orderBy: { createdAt: 'desc' } }),
  ]);

  const findings = [];
  let invoicesChecked = 0;
  let purchasesChecked = 0;
  let cancelledInvoices = 0;

  for (const inv of invoices) {
    if (!inDateRange(inv.invoice_date || inv.createdAt, f, t)) continue;
    if (bId && Number(inv.branch_id) !== bId) continue;
    invoicesChecked += 1;
    const total = round2(inv.total_amount);
    const paid = round2(inv.paid_amount);
    const due = round2(inv.due_amount);

    if (String(inv.status || '').toUpperCase() === 'CANCELLED') {
      cancelledInvoices += 1;
      findings.push({
        id: `INV-CAN-${inv.id}`,
        docType: 'SALE_INVOICE',
        reference: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        branch: inv.branch_name || '—',
        party: inv.customer_name,
        amount: total,
        issue: `Cancelled invoice (${inv.cancel_reason || 'No reason recorded'})`,
        severity: inv.cancel_reason ? 'LOW' : 'MEDIUM',
      });
      continue;
    }

    if (Math.abs(paid + due - total) > 0.5) {
      findings.push({
        id: `INV-BAL-${inv.id}`,
        docType: 'SALE_INVOICE',
        reference: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        branch: inv.branch_name || '—',
        party: inv.customer_name,
        amount: total,
        issue: `Balance mismatch: Paid (₹${paid}) + Due (₹${due}) ≠ Total (₹${total})`,
        severity: 'CRITICAL',
      });
    }
    if (!inv.salesman_id && !inv.salesman_name) {
      findings.push({
        id: `INV-SM-${inv.id}`,
        docType: 'SALE_INVOICE',
        reference: inv.invoice_no,
        date: parseDateOnly(inv.invoice_date || inv.createdAt),
        branch: inv.branch_name || '—',
        party: inv.customer_name,
        amount: total,
        issue: 'Missing salesman attribution on completed invoice',
        severity: 'LOW',
      });
    }
  }

  for (const p of purchases) {
    if (!inDateRange(p.purchase_date || p.createdAt, f, t)) continue;
    if (bId && Number(p.branch_id) !== bId) continue;
    purchasesChecked += 1;
    const total = round2(p.total_amount);
    const paid = round2(p.paid_amount);
    const due = round2(p.due_amount);

    if (Math.abs(paid + due - total) > 0.5) {
      findings.push({
        id: `PUR-BAL-${p.id}`,
        docType: 'PURCHASE_BILL',
        reference: p.bill_no,
        date: parseDateOnly(p.purchase_date || p.createdAt),
        branch: p.branch_id ? branchMap.get(p.branch_id)?.name || `Branch #${p.branch_id}` : 'HQ',
        party: p.supplier_name,
        amount: total,
        issue: `Purchase balance mismatch: Paid (₹${paid}) + Due (₹${due}) ≠ Total (₹${total})`,
        severity: 'CRITICAL',
      });
    }
    if (!Array.isArray(p.items) || p.items.length === 0) {
      findings.push({
        id: `PUR-EMPTY-${p.id}`,
        docType: 'PURCHASE_BILL',
        reference: p.bill_no,
        date: parseDateOnly(p.purchase_date || p.createdAt),
        branch: p.branch_id ? branchMap.get(p.branch_id)?.name || `Branch #${p.branch_id}` : 'HQ',
        party: p.supplier_name,
        amount: total,
        issue: 'Purchase bill has no item lines recorded',
        severity: 'HIGH',
      });
    }
  }

  return {
    summary: {
      invoicesChecked,
      purchasesChecked,
      cancelledInvoices,
      discrepanciesFound: findings.length,
    },
    discrepancies: findings,
  };
}

// ---------------------------------------------------------------------------
// 5. Payment & Bank Audit
// ---------------------------------------------------------------------------
async function getPaymentBankAudit({ bankId }) {
  const recon = await accounting.listBankReconciliation({ bankId });
  const anomalies = [];
  for (const e of recon.entries) {
    if (e.paymentMode !== 'CASH' && (!e.referenceNo || e.referenceNo === '—')) {
      anomalies.push({
        id: `PAY-REF-${e.paymentId}`,
        paymentNo: e.paymentNo,
        date: e.date,
        party: e.partyName,
        mode: e.paymentMode,
        amount: e.amount,
        status: e.status,
        issue: `Non-cash payment (${e.paymentMode}) missing UTR / reference number`,
        severity: 'MEDIUM',
      });
    }
    if (e.status !== 'RECONCILED') {
      anomalies.push({
        id: `PAY-REC-${e.paymentId}`,
        paymentNo: e.paymentNo,
        date: e.date,
        party: e.partyName,
        mode: e.paymentMode,
        amount: e.amount,
        status: e.status,
        issue: 'Pending bank statement reconciliation match',
        severity: e.amount >= 10000 ? 'HIGH' : 'LOW',
      });
    }
  }

  return {
    banks: recon.banks,
    summary: {
      ...recon.summary,
      missingRefCount: recon.entries.filter((e) => e.paymentMode !== 'CASH' && (!e.referenceNo || e.referenceNo === '—')).length,
      anomaliesCount: anomalies.length,
    },
    entries: recon.entries,
    anomalies,
  };
}

// ---------------------------------------------------------------------------
// 6. Expense Audit
// ---------------------------------------------------------------------------
async function getExpenseAudit({ branchId, from, to }) {
  const res = await accounting.listExpenses({ branchId, from, to, page: 1, limit: 200 });
  const flags = [];
  const seenKey = new Map();

  for (const ex of res.items) {
    if (!ex.vendorName || ex.vendorName === '—') {
      flags.push({
        id: `EXP-VEND-${ex.id}`,
        expenseNo: ex.expenseNo,
        date: ex.date,
        category: ex.expenseType,
        branch: ex.branchName,
        amount: ex.amount,
        issue: 'Missing vendor / payee name',
        severity: 'LOW',
      });
    }
    if (!String(ex.notes || '').trim()) {
      flags.push({
        id: `EXP-NOTE-${ex.id}`,
        expenseNo: ex.expenseNo,
        date: ex.date,
        category: ex.expenseType,
        branch: ex.branchName,
        amount: ex.amount,
        issue: 'Missing supporting bill reference / remarks',
        severity: ex.amount >= 5000 ? 'MEDIUM' : 'LOW',
      });
    }
    const dupKey = `${ex.date}|${ex.expenseType}|${ex.amount}`;
    if (seenKey.has(dupKey)) {
      flags.push({
        id: `EXP-DUP-${ex.id}`,
        expenseNo: ex.expenseNo,
        date: ex.date,
        category: ex.expenseType,
        branch: ex.branchName,
        amount: ex.amount,
        issue: `Potential duplicate of ${seenKey.get(dupKey)} (same date, category & amount)`,
        severity: 'HIGH',
      });
    } else {
      seenKey.set(dupKey, ex.expenseNo);
    }
  }

  return {
    summary: {
      expensesReviewed: res.items.length,
      totalExpenseAmount: res.summary.totalAmount,
      flaggedCount: flags.length,
      highSeverityCount: flags.filter((f) => f.severity === 'HIGH').length,
    },
    items: res.items,
    flags,
  };
}

// ---------------------------------------------------------------------------
// 7. Inventory & Stock Audit (Physical vs System, NEVER mutates stock)
// ---------------------------------------------------------------------------
async function getInventoryStockAudit({ branchId, search }) {
  const bId = branchId ? Number(branchId) : null;
  const q = String(search || '').trim().toLowerCase();

  const [levels, counts, { branches, branchMap }] = await Promise.all([
    crm.crmInventoryLevel.findMany({
      where: bId ? { branch_id: bId } : undefined,
      include: {
        variant: {
          include: { product: { select: { name: true, hsn_code: true } } },
        },
      },
      take: 300,
    }),
    crm.crmMasterRecord.findMany({ where: { collection: COLLECTIONS.STOCK_COUNTS } }),
    getMetaLookups(),
  ]);

  const countMap = new Map();
  for (const c of counts) {
    const d = c.data && typeof c.data === 'object' ? c.data : {};
    countMap.set(`${d.branchId}:${d.variantId}`, { recordId: c.id, ...d });
  }

  let rows = levels.map((lv) => {
    const systemQty = safeNum(lv.on_hand);
    const saved = countMap.get(`${lv.branch_id}:${lv.variant_id}`);
    const physicalQty = saved?.physicalQty !== undefined ? safeNum(saved.physicalQty) : null;
    const variance = physicalQty !== null ? physicalQty - systemQty : 0;
    const unitCost = safeNum(lv.variant?.purchase_price ?? lv.variant?.selling_price ?? lv.variant?.mrp ?? 0);
    return {
      id: `${lv.branch_id}-${lv.variant_id}`,
      branchId: lv.branch_id,
      branchName: branchMap.get(lv.branch_id)?.name || `Branch #${lv.branch_id}`,
      variantId: lv.variant_id,
      sku: lv.variant?.item_code || lv.variant?.sku || `VAR-${lv.variant_id}`,
      barcode: lv.variant?.barcode || '—',
      productName: lv.variant?.product?.name || `Variant #${lv.variant_id}`,
      systemQty,
      reservedQty: safeNum(lv.reserved),
      physicalQty,
      variance,
      varianceValue: round2(variance * unitCost),
      status: physicalQty === null ? 'PENDING_COUNT' : variance === 0 ? 'MATCHED' : 'VARIANCE',
      countedBy: saved?.countedBy || null,
      countedAt: saved?.countedAt || null,
      remarks: saved?.remarks || '',
    };
  });

  if (q) {
    rows = rows.filter((r) => `${r.sku} ${r.barcode} ${r.productName} ${r.branchName}`.toLowerCase().includes(q));
  }

  return {
    branches,
    summary: {
      totalSkus: rows.length,
      counted: rows.filter((r) => r.physicalQty !== null).length,
      matched: rows.filter((r) => r.status === 'MATCHED').length,
      variances: rows.filter((r) => r.status === 'VARIANCE').length,
      netVarianceValue: round2(rows.reduce((s, r) => s + r.varianceValue, 0)),
    },
    items: rows,
  };
}

async function saveStockCount({ branchId, variantId, physicalQty, remarks, actorName }) {
  const bId = Number(branchId);
  const vId = Number(variantId);
  const qty = Number(physicalQty);
  if (!bId || !vId || !Number.isFinite(qty) || qty < 0) {
    throw badRequest('Valid branchId, variantId, and non-negative physicalQty are required.');
  }
  const code = `STK-${bId}-${vId}`;
  const existing = await crm.crmMasterRecord.findFirst({ where: { collection: COLLECTIONS.STOCK_COUNTS, code } });
  const data = {
    branchId: bId,
    variantId: vId,
    physicalQty: qty,
    remarks: String(remarks || '').trim(),
    countedBy: actorName || 'Auditor',
    countedAt: new Date().toISOString(),
  };
  if (existing) {
    return crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data } });
  }
  return crm.crmMasterRecord.create({
    data: { collection: COLLECTIONS.STOCK_COUNTS, code, name: `Stock Count ${code}`, active: 1, data },
  });
}

// ---------------------------------------------------------------------------
// 8. Tax Audit & Compliance Checklist
// ---------------------------------------------------------------------------
const DEFAULT_COMPLIANCE_ITEMS = [
  { code: 'CMP-GSTR1', title: 'GSTR-1 Monthly Outward Supplies Return', frequency: 'MONTHLY', authority: 'GSTN', category: 'GST' },
  { code: 'CMP-GSTR3B', title: 'GSTR-3B Monthly Summary & Tax Payment', frequency: 'MONTHLY', authority: 'GSTN', category: 'GST' },
  { code: 'CMP-GSTR2B', title: 'GSTR-2B ITC Reconciliation with Purchase Bills', frequency: 'MONTHLY', authority: 'GSTN', category: 'GST' },
  { code: 'CMP-GSTR9', title: 'GSTR-9 Annual GST Return', frequency: 'ANNUAL', authority: 'GSTN', category: 'GST' },
  { code: 'CMP-TDS', title: 'TDS Deduction & Quarterly Return (26Q)', frequency: 'QUARTERLY', authority: 'Income Tax', category: 'TAX' },
  { code: 'CMP-44AB', title: 'Tax Audit Report (Form 3CA/3CB-3CD)', frequency: 'ANNUAL', authority: 'Income Tax / CA', category: 'STATUTORY' },
  { code: 'CMP-BANK', title: 'Monthly HQ & Store Bank Reconciliation', frequency: 'MONTHLY', authority: 'Internal Finance', category: 'CONTROL' },
  { code: 'CMP-STOCK', title: 'Quarterly Physical Stock Verification', frequency: 'QUARTERLY', authority: 'Internal Audit', category: 'INVENTORY' },
];

async function listComplianceItems({ financialYear }) {
  const fy = financialYear || currentFinancialYear();
  let rows = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTIONS.COMPLIANCE },
    orderBy: { code: 'asc' },
  });

  if (rows.length === 0) {
    await Promise.all(
      DEFAULT_COMPLIANCE_ITEMS.map((item) =>
        crm.crmMasterRecord.create({
          data: {
            collection: COLLECTIONS.COMPLIANCE,
            code: item.code,
            name: item.title,
            active: 1,
            data: { ...item, financialYear: fy, status: 'PENDING', dueDate: '', owner: 'Accountant', remarks: '' },
          },
        }),
      ),
    );
    rows = await crm.crmMasterRecord.findMany({
      where: { collection: COLLECTIONS.COMPLIANCE },
      orderBy: { code: 'asc' },
    });
  }

  const items = rows.map((r) => {
    const d = r.data && typeof r.data === 'object' ? r.data : {};
    return {
      id: r.id,
      code: r.code,
      title: r.name,
      category: d.category || 'TAX',
      authority: d.authority || '—',
      frequency: d.frequency || 'MONTHLY',
      financialYear: d.financialYear || fy,
      dueDate: d.dueDate || '',
      owner: d.owner || 'Accountant',
      status: String(d.status || 'PENDING').toUpperCase(),
      remarks: d.remarks || '',
      updatedAt: r.updatedAt,
    };
  });

  return {
    items,
    summary: {
      total: items.length,
      completed: items.filter((i) => i.status === 'COMPLIANT' || i.status === 'FILED').length,
      pending: items.filter((i) => i.status === 'PENDING').length,
      inProgress: items.filter((i) => i.status === 'IN_PROGRESS').length,
      overdue: items.filter((i) => i.status === 'OVERDUE').length,
    },
  };
}

async function updateComplianceItem(id, body, actorName) {
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTIONS.COMPLIANCE } });
  if (!existing) throw notFound('Compliance item not found.');
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const data = {
    ...prev,
    ...(body.status ? { status: String(body.status).toUpperCase() } : {}),
    ...(body.dueDate !== undefined ? { dueDate: parseDateOnly(body.dueDate) || '' } : {}),
    ...(body.owner !== undefined ? { owner: String(body.owner || '').trim() } : {}),
    ...(body.remarks !== undefined ? { remarks: String(body.remarks || '').trim() } : {}),
    updatedBy: actorName || 'Accountant',
    updatedAtIso: new Date().toISOString(),
  };
  return crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data } });
}

// ---------------------------------------------------------------------------
// 9. Audit Observations & Findings (does NOT modify original transactions)
// ---------------------------------------------------------------------------
async function listFindings({ status, severity, category, search }) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTIONS.FINDINGS },
    orderBy: { createdAt: 'desc' },
  });
  const q = String(search || '').trim().toLowerCase();

  const items = rows
    .map((r) => {
      const d = r.data && typeof r.data === 'object' ? r.data : {};
      return {
        id: r.id,
        code: r.code || `FND-${r.id}`,
        title: r.name,
        category: d.category || 'GENERAL',
        severity: String(d.severity || 'MEDIUM').toUpperCase(),
        status: String(d.status || 'OPEN').toUpperCase(),
        branchName: d.branchName || 'All Branches (HQ)',
        linkedRef: d.linkedRef || '—',
        description: d.description || '',
        correctiveAction: d.correctiveAction || '',
        assignedTo: d.assignedTo || 'Unassigned',
        dueDate: d.dueDate || '',
        comments: Array.isArray(d.comments) ? d.comments : [],
        createdBy: d.createdBy || 'Auditor',
        approvedBy: d.approvedBy || null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    })
    .filter((f) => {
      if (status && status !== 'ALL' && f.status !== String(status).toUpperCase()) return false;
      if (severity && severity !== 'ALL' && f.severity !== String(severity).toUpperCase()) return false;
      if (category && category !== 'ALL' && f.category !== String(category).toUpperCase()) return false;
      if (q && !`${f.code} ${f.title} ${f.linkedRef} ${f.assignedTo} ${f.description}`.toLowerCase().includes(q)) return false;
      return true;
    });

  return {
    items,
    summary: {
      total: items.length,
      open: items.filter((i) => i.status === 'OPEN').length,
      inProgress: items.filter((i) => i.status === 'IN_PROGRESS').length,
      resolved: items.filter((i) => i.status === 'RESOLVED').length,
      closed: items.filter((i) => i.status === 'CLOSED').length,
      critical: items.filter((i) => i.severity === 'CRITICAL' && i.status !== 'CLOSED').length,
    },
  };
}

async function createFinding(body, actorName) {
  const title = String(body.title || '').trim();
  if (!title) throw badRequest('Observation title is required.');
  const code = documentNumber('FND');
  const comments = body.comment
    ? [{ by: actorName || 'Auditor', text: String(body.comment).trim(), at: new Date().toISOString() }]
    : [];

  return crm.crmMasterRecord.create({
    data: {
      collection: COLLECTIONS.FINDINGS,
      code,
      name: title,
      active: 1,
      data: {
        category: String(body.category || 'GENERAL').toUpperCase(),
        severity: String(body.severity || 'MEDIUM').toUpperCase(),
        status: 'OPEN',
        branchName: body.branchName || 'All Branches (HQ)',
        linkedRef: String(body.linkedRef || '').trim() || '—',
        description: String(body.description || '').trim(),
        correctiveAction: String(body.correctiveAction || '').trim(),
        assignedTo: String(body.assignedTo || '').trim() || 'Unassigned',
        dueDate: parseDateOnly(body.dueDate) || '',
        comments,
        createdBy: actorName || 'Auditor',
        approvedBy: null,
      },
    },
  });
}

async function updateFinding(id, body, actorName) {
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTIONS.FINDINGS } });
  if (!existing) throw notFound('Audit finding not found.');
  const prev = existing.data && typeof existing.data === 'object' ? existing.data : {};
  const nextStatus = body.status ? String(body.status).toUpperCase() : prev.status || 'OPEN';
  const allowed = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
  if (!allowed.includes(nextStatus)) throw badRequest('Invalid finding status.');

  const comments = Array.isArray(prev.comments) ? [...prev.comments] : [];
  if (body.comment && String(body.comment).trim()) {
    comments.push({ by: actorName || 'User', text: String(body.comment).trim(), at: new Date().toISOString() });
  }

  const data = {
    ...prev,
    status: nextStatus,
    ...(body.assignedTo !== undefined ? { assignedTo: String(body.assignedTo || '').trim() || 'Unassigned' } : {}),
    ...(body.correctiveAction !== undefined ? { correctiveAction: String(body.correctiveAction || '').trim() } : {}),
    ...(body.severity ? { severity: String(body.severity).toUpperCase() } : {}),
    ...(nextStatus === 'CLOSED' && !prev.approvedBy ? { approvedBy: actorName || 'CA Auditor' } : {}),
    comments,
  };

  return crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data } });
}

// ---------------------------------------------------------------------------
// 10. Audit Documents & Evidence Vault
// ---------------------------------------------------------------------------
async function listDocuments({ category, accessLevel, search }) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTIONS.DOCUMENTS },
    orderBy: { createdAt: 'desc' },
  });
  const q = String(search || '').trim().toLowerCase();

  const items = rows
    .map((r) => {
      const d = r.data && typeof r.data === 'object' ? r.data : {};
      return {
        id: r.id,
        code: r.code || `DOC-${r.id}`,
        title: r.name,
        category: d.category || 'EVIDENCE',
        financialYear: d.financialYear || currentFinancialYear(),
        accessLevel: String(d.accessLevel || 'CA_REVIEW').toUpperCase(),
        linkedRef: d.linkedRef || '—',
        fileUrl: d.fileUrl || '',
        uploadedBy: d.uploadedBy || 'Accountant',
        notes: d.notes || '',
        createdAt: r.createdAt,
      };
    })
    .filter((doc) => {
      if (category && category !== 'ALL' && doc.category !== String(category).toUpperCase()) return false;
      if (accessLevel && accessLevel !== 'ALL' && doc.accessLevel !== String(accessLevel).toUpperCase()) return false;
      if (q && !`${doc.code} ${doc.title} ${doc.linkedRef} ${doc.notes}`.toLowerCase().includes(q)) return false;
      return true;
    });

  return { items };
}

async function createDocument(body, actorName) {
  const title = String(body.title || '').trim();
  if (!title) throw badRequest('Document title is required.');
  const code = documentNumber('EVD');
  return crm.crmMasterRecord.create({
    data: {
      collection: COLLECTIONS.DOCUMENTS,
      code,
      name: title,
      active: 1,
      data: {
        category: String(body.category || 'EVIDENCE').toUpperCase(),
        financialYear: body.financialYear || currentFinancialYear(),
        accessLevel: String(body.accessLevel || 'CA_REVIEW').toUpperCase(),
        linkedRef: String(body.linkedRef || '').trim() || '—',
        fileUrl: String(body.fileUrl || '').trim(),
        notes: String(body.notes || '').trim(),
        uploadedBy: actorName || 'Accountant',
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 11. Immutable Audit Trail & Activity Logs
// ---------------------------------------------------------------------------
async function getAuditTrail({ search, action, page = 1, limit = 30 }) {
  const q = String(search || '').trim().toLowerCase();
  const act = String(action || '').trim().toUpperCase();
  const logs = await crm.crmAuditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 500 });

  const filtered = logs.filter((l) => {
    if (act && act !== 'ALL' && String(l.action || '').toUpperCase() !== act) return false;
    if (q) {
      const hay = `${l.action} ${l.module} ${l.entityType} ${l.entityId || ''} ${l.actorName || ''} ${l.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(200, Math.max(1, Number(limit) || 30));
  const start = (p - 1) * l;
  return {
    items: filtered.slice(start, start + l).map((row) => ({
      id: row.id,
      action: row.action,
      module: row.module,
      entityType: row.entityType,
      entityId: row.entityId,
      actorName: row.actorName || 'System',
      description: row.description,
      createdAt: row.createdAt,
    })),
    pagination: { page: p, limit: l, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / l)) },
  };
}

// ---------------------------------------------------------------------------
// 12. Consolidated Audit Report & Export Payload
// ---------------------------------------------------------------------------
async function getConsolidatedReport({ branchId, from, to, financialYear }) {
  const [fin, gstAudit, psAudit, payAudit, expAudit, stockAudit, findings, compliance, plans] = await Promise.all([
    accounting.getFinancialReports({ branchId, from, to }),
    getGstAudit({ branchId, from, to }),
    getPurchaseSalesAudit({ branchId, from, to }),
    getPaymentBankAudit({}),
    getExpenseAudit({ branchId, from, to }),
    getInventoryStockAudit({ branchId }),
    listFindings({}),
    listComplianceItems({ financialYear }),
    listPlans({ financialYear }),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    financialYear: financialYear || currentFinancialYear(),
    profitAndLoss: fin.profitAndLoss,
    gstSummary: gstAudit.summary,
    gstDiscrepancies: gstAudit.discrepancies,
    purchaseSalesSummary: psAudit.summary,
    purchaseSalesDiscrepancies: psAudit.discrepancies,
    paymentBankSummary: payAudit.summary,
    expenseSummary: expAudit.summary,
    expenseFlags: expAudit.flags,
    stockAuditSummary: stockAudit.summary,
    stockVariances: stockAudit.items.filter((i) => i.status === 'VARIANCE'),
    findingsSummary: findings.summary,
    findings: findings.items,
    complianceSummary: compliance.summary,
    compliance: compliance.items,
    auditPlansSummary: plans.summary,
  };
}

module.exports = {
  getMetaLookups,
  listPlans,
  createPlan,
  updatePlan,
  getGstAudit,
  getPurchaseSalesAudit,
  getPaymentBankAudit,
  getExpenseAudit,
  getInventoryStockAudit,
  saveStockCount,
  listComplianceItems,
  updateComplianceItem,
  listFindings,
  createFinding,
  updateFinding,
  listDocuments,
  createDocument,
  getAuditTrail,
  getConsolidatedReport,
};
