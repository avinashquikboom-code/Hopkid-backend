const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { forbidden } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { SUPER_ADMIN, authenticateCrm, hasCrmPermission, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems } = require('../shared/records');
const { runReport, withoutCommission, REPORTS, PERSONAL } = require('./reports.service');
const {
  getSalesItemRegister,
  getSalesItemRegisterSummary,
  getAllSalesItemRegisterRows,
} = require('./salesItemRegister.service');
const {
  getSalesReturnItemRegister,
  getAllSalesReturnItemRegisterRows,
  getBrandWiseSalesSummary,
  getAllBrandWiseSalesSummaryRows,
} = require('./salesReturnAndSummary.service');

const router = express.Router();
router.use(authenticateCrm, requireCrmPermission('reports', 'canView'));

const csvCell = (val) => {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Detailed Sales & Sales Item Register endpoints (shared by Normal & Brand Wise)
router.get('/sales/item-register', handle(async (req, res) => {
  const data = await getSalesItemRegister(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/sales/item-register/brand-wise', handle(async (req, res) => {
  const data = await getSalesItemRegister(req.query);
  return res.json({ success: true, ...data });
}));

router.get('/sales/item-register/summary', handle(async (req, res) => {
  const summary = await getSalesItemRegisterSummary(req.query);
  return res.json({ success: true, summary });
}));

router.get('/sales/item-register/brand-wise/summary', handle(async (req, res) => {
  const summary = await getSalesItemRegisterSummary(req.query);
  return res.json({ success: true, summary });
}));

const exportSalesItemRegisterHandler = (label, filePrefix) => handle(async (req, res) => {
  const rows = await getAllSalesItemRegisterRows(req.query);
  const headers = [
    ['sr_no', 'Sr No.'], ['date', 'Date'], ['invoice_no', 'Invoice No.'], ['sales_type', 'Sales Type'],
    ['branch', 'Branch'], ['party_name', 'Party Name'], ['mobile_no', 'Mobile No.'],
    ['department', 'Department'], ['category', 'Category'], ['subcategory', 'Subcategory'], ['brand', 'Brand'],
    ['hsn', 'HSN'], ['design_no', 'Design No.'], ['item_code', 'Item Code'], ['product_name', 'Product Name'],
    ['variant', 'Variant'], ['barcode_no', 'Barcode No.'], ['purchase_price', 'Purchase Price'],
    ['landing_cost', 'Landing Cost'], ['mrp', 'MRP'], ['qty', 'Qty'], ['basic_value', 'Basic Value'],
    ['discount', 'Discount'], ['other_discount', 'Other Discount'], ['discount_amount', 'Discount Amount'],
    ['discount_rate', 'Discount Rate (%)'], ['taxable_amount', 'Taxable Amount'], ['tax_rate', 'Tax Rate (%)'],
    ['tax_amount', 'Tax Amount'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'],
    ['net_amount', 'Net Amount'], ['salesman', 'Salesman'], ['total_mrp', 'Total MRP'],
    ['gross_profit', 'Gross Profit'], ['commission', 'Commission'], ['net_profit', 'Net Profit'],
    ['created_by', 'Created By'],
  ];
  const lines = [headers.map(([, h]) => csvCell(h)).join(',')];
  for (const r of rows) {
    lines.push(headers.map(([key]) => csvCell(r[key])).join(','));
  }
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Reports',
    entityType: 'SalesItemRegister',
    description: `Exported ${label} (${rows.length} rows)`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filePrefix}-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
});

router.get('/sales/item-register/export', exportSalesItemRegisterHandler('Sales & Sales Item Register', 'hopkid-sales-item-register'));
router.get('/sales/item-register/brand-wise/export', exportSalesItemRegisterHandler('Sales & Item Register Brand Wise', 'hopkid-sales-item-register-brand-wise'));

// Sales Return Item Register (Normal & Brand Wise)
router.get('/sales/return-item-register', handle(async (req, res) => {
  return res.json({ success: true, ...(await getSalesReturnItemRegister(req.query)) });
}));

router.get('/sales/return-item-register/brand-wise', handle(async (req, res) => {
  return res.json({ success: true, ...(await getSalesReturnItemRegister(req.query)) });
}));

router.get('/sales/return-item-register/summary', handle(async (req, res) => {
  const data = await getSalesReturnItemRegister({ ...req.query, page: 1, limit: 1 });
  return res.json({ success: true, summary: data.summary });
}));

const exportSalesReturnHandler = (label, filePrefix) => handle(async (req, res) => {
  const rows = await getAllSalesReturnItemRegisterRows(req.query);
  const headers = [
    ['sr_no', 'Sr No.'], ['date', 'Date'], ['time', 'Time'], ['invoice_no', 'Invoice No.'],
    ['sales_type', 'Sales Type'], ['branch', 'Branch'], ['party_name', 'Party Name'], ['mobile_no', 'Mobile No.'],
    ['department', 'Department'], ['category', 'Category'], ['subcategory', 'Subcategory'], ['brand', 'Brand'],
    ['hsn', 'HSN'], ['design_no', 'Design No.'], ['item_code', 'Item Code'], ['product_name', 'Product Name'],
    ['variant', 'Variant'], ['barcode_no', 'Barcode No.'], ['purchase_price', 'Purchase Price'],
    ['landing_cost', 'Landing Cost'], ['mrp', 'MRP'], ['qty', 'Qty'], ['basic_value', 'Basic Value'],
    ['discount', 'Discount'], ['other_discount', 'Other Discount'], ['discount_amount', 'Discount Amount'],
    ['discount_rate', 'Discount Rate (%)'], ['taxable_amount', 'Taxable Amount'], ['tax_rate', 'Tax Rate (%)'],
    ['tax_amount', 'Tax Amount'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'],
    ['net_amount', 'Net Amount'], ['salesman', 'Salesman'], ['total_mrp', 'Total MRP'],
    ['gross_profit', 'Gross Profit'], ['commission', 'Commission'], ['net_profit', 'Net Profit'],
    ['created_by', 'Created By'],
  ];
  const lines = [headers.map(([, h]) => csvCell(h)).join(',')];
  for (const r of rows) lines.push(headers.map(([k]) => csvCell(r[k])).join(','));
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Reports',
    entityType: 'SalesReturnItemRegister',
    description: `Exported ${label} (${rows.length} rows)`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filePrefix}-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
});

router.get('/sales/return-item-register/export', exportSalesReturnHandler('Sales & Sales Return Item Register', 'hopkid-sales-return-item-register'));
router.get('/sales/return-item-register/brand-wise/export', exportSalesReturnHandler('Sales & Sales Return Item Register Brand Wise', 'hopkid-sales-return-brand-wise'));

// Sales Summary Brand Wise
router.get('/sales/brand-wise-summary', handle(async (req, res) => {
  return res.json({ success: true, ...(await getBrandWiseSalesSummary(req.query)) });
}));

router.get('/sales/brand-wise-summary/export', handle(async (req, res) => {
  const rows = await getAllBrandWiseSalesSummaryRows(req.query);
  const headers = [
    ['sr_no', 'Sr No.'], ['branch_name', 'Branch Name'], ['brand', 'Brand'], ['qty', 'Qty'],
    ['taxable_amount', 'Taxable Amount'], ['tax_amount', 'Tax Amount'], ['cgst', 'CGST'],
    ['sgst', 'SGST'], ['igst', 'IGST'], ['total_amount', 'Total Amount'],
  ];
  const lines = [headers.map(([, h]) => csvCell(h)).join(',')];
  for (const r of rows) lines.push(headers.map(([k]) => csvCell(r[k])).join(','));
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Reports',
    entityType: 'BrandWiseSalesSummary',
    description: `Exported Sales Summary Brand Wise (${rows.length} rows)`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-sales-summary-brand-wise-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/', handle(async (req, res) =>
  res.json(await listItems(crm.crmInvoice, req.query, { where: { status: { not: 'HOLD' } }, defaultLimit: 100 }))
));

const seesCommission = (user) => hasCrmPermission(user, 'hr_commission', 'canView');
/** What people earned is only for those who may see commission, and in their own store. The same holds on the commission page. */
async function rowsFor({ crmUser: user, query }) {
  const own = user.roleName === SUPER_ADMIN ? null : user.branchId;
  const allowed = seesCommission(user) && (!own || Number(query.branchId) === own);
  if (!allowed && query.report === PERSONAL) throw forbidden(seesCommission(user) ? 'Choose your own store for this report.' : 'You may not see the commission of others.');
  const rows = await runReport(query);
  return allowed ? rows : withoutCommission(rows);
}
/** The sums over every page. The panel knows which columns make sense to add up. */
const totalsOf = (rows) => Object.fromEntries(Object.keys(rows[0] || {}).filter((key) => rows.some((row) => typeof row[key] === 'number'))
  .map((key) => [key, Math.round(rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) * 100) / 100]));

router.get('/catalog', handle(async (req, res) => res.json({ reports: Object.keys(REPORTS).filter((key) => key !== PERSONAL || seesCommission(req.crmUser)) })));

router.get('/run', handle(async (req, res) => {
  const allRows = await rowsFor(req);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || allRows.length || 50));
  const skip = (page - 1) * limit;
  const rows = req.query.page || req.query.limit ? allRows.slice(skip, skip + limit) : allRows;
  return res.json({
    success: true,
    rows,
    items: rows,
    total: allRows.length,
    totals: totalsOf(allRows),
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(allRows.length / limit)),
  });
}));

router.get('/export', handle(async (req, res) => {
  const rows = await rowsFor(req);
  const reportName = String(req.query.report || 'report');
  const headers = rows.length > 0 ? Object.keys(rows[0]) : ['message'];
  const lines = [headers.map((h) => csvCell(h.replace(/_/g, ' ').toUpperCase())).join(',')];
  if (rows.length === 0) {
    lines.push(csvCell('No records found for the selected filters.'));
  } else {
    for (const r of rows) {
      lines.push(headers.map((h) => csvCell(r[h])).join(','));
    }
  }
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Reports',
    entityType: 'Report',
    description: `Exported report "${reportName}" (${rows.length} rows)`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-${reportName}-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

module.exports = router;
