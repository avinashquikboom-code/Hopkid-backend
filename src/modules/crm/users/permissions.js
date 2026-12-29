const MODULES = [
  'dashboard', 'masters', 'inventory', 'contacts', 'purchase', 'stock_transfer', 'pos', 'sales', 'payments', 'reports', 'crm', 'gift_cards',
  'utilities', 'user_management', 'settings', 'manage', 'online_orders',
  'hr_staff', 'hr_attendance', 'hr_leave', 'hr_payroll', 'hr_commission', 'hr_tasks', 'hr_engagement', 'hr_settings',
  'accounting', 'audit_compliance',
];

const ACTIONS = { canView: 'can_view', canCreate: 'can_create', canEdit: 'can_edit', canDelete: 'can_delete' };

/** Complete hierarchical permission catalog (parent modules + submenu rights). */
const PERMISSION_TREE = [
  { key: 'dashboard', label: 'Dashboard', children: [
    { key: 'dashboard.summary', label: 'Dashboard Summary' },
    { key: 'dashboard.sales_chart', label: 'Sales Chart' },
    { key: 'dashboard.sales_stock_chart', label: 'Sales & Stock Chart' },
    { key: 'dashboard.inventory_analytics', label: 'Inventory Analytics' },
  ]},
  { key: 'masters', label: 'Masters', children: [
    { key: 'masters.branches', label: 'Branch List' },
    { key: 'masters.employees', label: 'Employee List' },
    { key: 'masters.tax_groups', label: 'Tax Group' },
    { key: 'masters.coupons', label: 'Coupon' },
    { key: 'masters.loyalty_rules', label: 'Loyalty Point' },
    { key: 'masters.expense_types', label: 'Expense Type' },
    { key: 'masters.additional_charges', label: 'Additional Charges' },
    { key: 'masters.banks', label: 'Bank List' },
  ]},
  { key: 'inventory', label: 'Inventory', children: [
    { key: 'inventory.brands', label: 'Brand List' },
    { key: 'inventory.departments', label: 'Department' },
    { key: 'inventory.colors', label: 'Color' },
    { key: 'inventory.sizes', label: 'Size' },
    { key: 'inventory.size_groups', label: 'Size Group List' },
    { key: 'inventory.categories', label: 'Category List' },
    { key: 'inventory.sub_categories', label: 'Sub Category' },
    { key: 'inventory.products', label: 'Product' },
  ]},
  { key: 'contacts', label: 'Contacts', children: [
    { key: 'contacts.suppliers', label: 'Suppliers' },
    { key: 'contacts.customers', label: 'Customer' },
  ]},
  { key: 'purchase', label: 'Purchase', children: [
    { key: 'purchase.add', label: 'Product Purchase' },
    { key: 'purchase.list', label: 'Purchase List' },
    { key: 'purchase.return', label: 'Purchase Return' },
    { key: 'purchase.return_list', label: 'Purchase Return List' },
  ]},
  { key: 'stock_transfer', label: 'Stock Transfer', children: [
    { key: 'stock_transfer.list', label: 'Stock Transfer List' },
    { key: 'stock_transfer.requests', label: 'Stock Request List' },
    { key: 'stock_transfer.approvals', label: 'Stock Request Approval' },
  ]},
  { key: 'manage', label: 'Stock Management', children: [
    { key: 'manage.stock_verification', label: 'Stock Verification' },
    { key: 'manage.not_found', label: 'Not Found Register' },
    { key: 'manage.manual_barcode', label: 'Manual Barcode Entry' },
    { key: 'manage.manual_product', label: 'Insert Manual Product' },
    { key: 'manage.mrp_change', label: 'Barcode MRP Change' },
    { key: 'manage.barcode_commission', label: 'Barcode Commission' },
  ]},
  { key: 'pos', label: 'POS', children: [
    { key: 'pos.billing', label: 'Add POS / Billing' },
    { key: 'pos.orders', label: 'Order List' },
    { key: 'pos.credit_notes', label: 'Credit Notes' },
    { key: 'pos.sales_register', label: 'Sales Register' },
    { key: 'pos.returns', label: 'Sale Return' },
    { key: 'pos.exchanges', label: 'Sales Exchange List' },
  ]},
  { key: 'sales', label: 'Sales', children: [
    { key: 'sales.invoices', label: 'Invoice' },
  ]},
  { key: 'payments', label: 'Payments', children: [
    { key: 'payments.add_money', label: 'Add Money' },
    { key: 'payments.take_money_out', label: 'Take Money Out' },
    { key: 'payments.advance', label: 'Advance Payment' },
    { key: 'payments.received', label: 'Payment Received' },
    { key: 'payments.opening_balance', label: 'Opening Balance' },
    { key: 'payments.expenses', label: 'Expenses' },
  ]},
  { key: 'reports', label: 'Reports', children: [
    { key: 'reports.sales_item', label: 'Sales and Item Register' },
    { key: 'reports.sales_return_item', label: 'Sales Return Item Register' },
    { key: 'reports.brand_wise', label: 'Brand Wise Sales Summary' },
    { key: 'reports.purchase', label: 'Purchase Reports' },
    { key: 'reports.inventory', label: 'Inventory Summary Reports' },
    { key: 'reports.gift_vouchers', label: 'Gift Voucher Report' },
    { key: 'reports.vasy', label: 'Vasy Reports' },
  ]},
  { key: 'crm', label: 'CRM', children: [
    { key: 'crm.variant_stock', label: 'Variant Stock Levels' },
    { key: 'crm.discounts', label: 'Discount' },
  ]},
  { key: 'gift_cards', label: 'Gift Cards', children: [
    { key: 'gift_cards.vouchers', label: 'Vouchers' },
    { key: 'gift_cards.styles', label: 'Voucher Styles' },
  ]},
  { key: 'utilities', label: 'Utilities', children: [
    { key: 'utilities.barcode', label: 'Barcode Utility' },
    { key: 'utilities.error_log', label: 'Error Log' },
  ]},
  { key: 'user_management', label: 'User Management', children: [
    { key: 'user_management.rights', label: 'User Rights & Roles' },
    { key: 'user_management.users', label: 'User Creation' },
  ]},
  { key: 'settings', label: 'Settings', children: [
    { key: 'settings.integration', label: 'Integration' },
    { key: 'settings.email', label: 'Email Configuration' },
    { key: 'settings.whatsapp', label: 'WhatsApp Configuration' },
    { key: 'settings.scheduler', label: 'Report Scheduler' },
    { key: 'settings.webhooks', label: 'Webhook List' },
    { key: 'settings.pos', label: 'POS Settings' },
    { key: 'settings.activity_logs', label: 'Activity Logs' },
  ]},
  { key: 'online_orders', label: 'HK E-Commerce', children: [
    { key: 'online_orders.orders', label: 'Orders' },
    { key: 'online_orders.live_products', label: 'Live Products' },
  ]},
  { key: 'hr_staff', label: 'HR: Employees', children: [] },
  { key: 'hr_attendance', label: 'HR: Attendance and Shifts', children: [] },
  { key: 'hr_leave', label: 'HR: Leave and Holidays', children: [] },
  { key: 'hr_payroll', label: 'HR: Payroll and Claims', children: [] },
  { key: 'hr_commission', label: 'HR: Commission', children: [] },
  { key: 'hr_tasks', label: 'HR: Tasks', children: [] },
  { key: 'hr_engagement', label: 'HR: Policies, Campaigns and Surveys', children: [] },
  { key: 'hr_settings', label: 'HR: Settings', children: [] },
  { key: 'accounting', label: 'Accountant Department (HQ)', children: [
    { key: 'accounting.dashboard', label: 'Accountant Dashboard' },
    { key: 'accounting.sales', label: 'Sales & Invoices' },
    { key: 'accounting.purchases', label: 'Purchase & Bills' },
    { key: 'accounting.payments', label: 'Payments & Receipts' },
    { key: 'accounting.receivables', label: 'Customer Receivables' },
    { key: 'accounting.payables', label: 'Supplier Payables' },
    { key: 'accounting.notes', label: 'Credit Notes / Debit Notes' },
    { key: 'accounting.expenses', label: 'Expenses' },
    { key: 'accounting.gst', label: 'GST & Taxation' },
    { key: 'accounting.bank_recon', label: 'Bank Reconciliation' },
    { key: 'accounting.reports', label: 'Financial Reports' },
    { key: 'accounting.audit', label: 'Audit Logs' },
    { key: 'accounting.approve_adjustments', label: 'Approve Financial Adjustments' },
  ]},
  { key: 'audit_compliance', label: 'Audit & Compliance', children: [
    { key: 'audit_compliance.internal', label: 'Internal Audit' },
    { key: 'audit_compliance.external_ca', label: 'External / CA Audit' },
    { key: 'audit_compliance.gst', label: 'GST Audit & Reconciliation' },
    { key: 'audit_compliance.purchase_sales', label: 'Purchase & Sales Audit' },
    { key: 'audit_compliance.payment_bank', label: 'Payment & Bank Audit' },
    { key: 'audit_compliance.expense', label: 'Expense Audit' },
    { key: 'audit_compliance.inventory_stock', label: 'Inventory & Stock Audit' },
    { key: 'audit_compliance.tax', label: 'Tax Audit & Compliance' },
    { key: 'audit_compliance.findings', label: 'Audit Observations & Findings' },
    { key: 'audit_compliance.documents', label: 'Audit Documents & Evidence' },
    { key: 'audit_compliance.trail', label: 'Audit Trail & Activity Logs' },
    { key: 'audit_compliance.reports', label: 'Audit Reports & Export' },
    { key: 'audit_compliance.ca_signoff', label: 'CA Review Sign-off' },
  ]},
];

const ALL_CHILD_KEYS = new Set(PERMISSION_TREE.flatMap((g) => g.children.map((c) => c.key)));

function cleanActionObj(given) {
  const obj = Object.fromEntries(
    Object.entries(ACTIONS).map(([camel, snake]) => [camel, [true, 1, '1', 'true'].includes(given?.[camel] ?? given?.[snake])]),
  );
  const bd = Number(given?.backdays ?? given?.backDays ?? 0);
  obj.backdays = Number.isFinite(bd) && bd >= 0 ? Math.min(3650, Math.floor(bd)) : 0;
  return obj;
}

/**
 * Roles are stored as { module: { canView, canCreate, canEdit, canDelete, backdays }, __meta?: { code, description, isDefault, rights } }.
 * Preserves 100% compatibility with requireCrmPermission() middleware checks.
 */
function toPermissionMap(input) {
  const rows = Array.isArray(input) ? input.map((row) => [row?.module, row]) : Object.entries(input && typeof input === 'object' ? input : {});
  const map = {};
  for (const [module, given] of rows) {
    if (!MODULES.includes(module) || !given || typeof given !== 'object') continue;
    map[module] = cleanActionObj(given);
  }
  return map;
}

function toChildRightsMap(input) {
  if (!input || typeof input !== 'object') return {};
  const rights = {};
  for (const [key, given] of Object.entries(input)) {
    if (!ALL_CHILD_KEYS.has(key) || !given || typeof given !== 'object') continue;
    rights[key] = cleanActionObj(given);
  }
  return rights;
}

module.exports = { MODULES, PERMISSION_TREE, toPermissionMap, toChildRightsMap };
