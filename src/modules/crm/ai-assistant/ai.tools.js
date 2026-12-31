/**
 * Tools the HopKid AI can call. Read tools only query data. Propose tools only describe an add
 * that the user must confirm. Nothing here deletes, cancels, refunds or edits a record.
 */
const { crm } = require('../../../database');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOr = (value, fallback) => (DATE.test(String(value || '')) ? String(value) : fallback);
const limitOf = (value, max = 50, fallback = 10) => Math.min(Math.max(Number(value) || fallback, 1), max);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function monthRange(args) {
  const now = new Date();
  const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  return { from: dateOr(args.from, first), to: dateOr(args.to, now.toISOString().slice(0, 10)) };
}

/** Trims and caps text from the model before it is used. */
function cleanText(value, max) {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : '';
}

const READ_TOOLS = [
  {
    name: 'get_sales_summary',
    description: 'Invoice sales for a date range (YYYY-MM-DD). Excludes cancelled invoices. Returns count, total, paid and due amounts, and payment-mode split. Defaults to the current month.',
    parameters: {
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' }, branch_id: { type: 'integer' } },
    },
    async run(args) {
      const { from, to } = monthRange(args);
      const where = { invoice_date: { gte: from, lte: to }, NOT: { status: { contains: 'cancel', mode: 'insensitive' } } };
      if (Number(args.branch_id) > 0) where.branch_id = Number(args.branch_id);
      const rows = await crm.crmInvoice.findMany({ where, select: { total_amount: true, paid_amount: true, due_amount: true, payment_mode: true } });
      const byMode = {};
      for (const r of rows) byMode[r.payment_mode || 'Other'] = round2((byMode[r.payment_mode || 'Other'] || 0) + Number(r.total_amount || 0));
      return {
        from,
        to,
        invoice_count: rows.length,
        total_sales: round2(rows.reduce((s, r) => s + Number(r.total_amount || 0), 0)),
        paid: round2(rows.reduce((s, r) => s + Number(r.paid_amount || 0), 0)),
        due: round2(rows.reduce((s, r) => s + Number(r.due_amount || 0), 0)),
        by_payment_mode: byMode,
      };
    },
  },
  {
    name: 'get_online_order_summary',
    description: 'Online (ecommerce) orders for a date range (YYYY-MM-DD), grouped by order status, with revenue. Defaults to the current month.',
    parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
    async run(args) {
      const { from, to } = monthRange(args);
      const rows = await crm.onlineOrder.findMany({
        where: { createdAt: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T23:59:59Z`) } },
        select: { order_status: true, grand_total: true },
      });
      const byStatus = {};
      for (const r of rows) byStatus[r.order_status] = (byStatus[r.order_status] || 0) + 1;
      return {
        from,
        to,
        order_count: rows.length,
        revenue: round2(rows.filter((r) => !/cancel|reject/i.test(r.order_status)).reduce((s, r) => s + Number(r.grand_total || 0), 0)),
        by_status: byStatus,
      };
    },
  },
  {
    name: 'get_low_stock',
    description: 'Variants whose on-hand stock is at or below their low-stock threshold, per branch.',
    parameters: { type: 'object', properties: { limit: { type: 'integer' } } },
    async run(args) {
      const rows = await crm.crmInventoryLevel.findMany({
        select: { variant_id: true, branch: { select: { name: true } }, on_hand: true, low_stock_threshold: true },
        take: 5000,
      });
      const low = rows
        .filter((r) => r.on_hand <= r.low_stock_threshold)
        .sort((a, b) => a.on_hand - b.on_hand)
        .slice(0, limitOf(args.limit));
      return { count: low.length, items: low.map((r) => ({ variant_id: r.variant_id, branch: r.branch?.name, on_hand: r.on_hand, threshold: r.low_stock_threshold })) };
    },
  },
  {
    name: 'search_products',
    description: 'Find products by name, SKU or category. Returns price, stock and status.',
    parameters: { type: 'object', properties: { search: { type: 'string' }, limit: { type: 'integer' } } },
    async run(args) {
      const term = cleanText(args.search, 100);
      const where = term ? { OR: [{ name: { contains: term, mode: 'insensitive' } }, { sku: { contains: term, mode: 'insensitive' } }, { category_name: { contains: term, mode: 'insensitive' } }] } : {};
      const rows = await crm.crmProduct.findMany({
        where,
        take: limitOf(args.limit),
        orderBy: { name: 'asc' },
        select: { id: true, name: true, sku: true, category_name: true, selling_price: true, total_stock: true, active: true },
      });
      return { count: rows.length, items: rows };
    },
  },
  {
    name: 'get_customer_summary',
    description: 'Customer totals: number of customers, outstanding due amount, and the top customers by lifetime purchase.',
    parameters: { type: 'object', properties: {} },
    async run() {
      const [count, due, top] = await Promise.all([
        crm.crmCustomer.count(),
        crm.crmCustomer.aggregate({ _sum: { due_payment: true } }),
        crm.crmCustomer.findMany({ orderBy: { total_purchase: 'desc' }, take: 5, select: { name: true, city: true, total_purchase: true, due_payment: true } }),
      ]);
      return { customer_count: count, total_due: round2(due._sum.due_payment), top_customers: top };
    },
  },
];

const PROPOSE_TOOLS = [
  {
    name: 'propose_create_category',
    description: 'Propose adding a new product category. The user confirms before it is saved.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
    proposal: 'create_category',
    async run(args) {
      const name = cleanText(args.name, 150);
      if (!name) throw new Error('Category name is required.');
      const payload = { name };
      return { payload, summary: `Add category "${name}"`, result: { status: 'proposed', summary: `Add category "${name}"`, note: 'Waiting for the user to confirm.' } };
    },
  },
  {
    name: 'propose_create_product',
    description: 'Propose adding a new product. Required: name, category_name, selling_price. The user confirms before it is saved.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        category_name: { type: 'string' },
        brand_name: { type: 'string' },
        mrp: { type: 'number' },
        selling_price: { type: 'number' },
        purchase_price: { type: 'number' },
        alert_stock: { type: 'integer' },
        description: { type: 'string' },
      },
      required: ['name', 'category_name', 'selling_price'],
    },
    proposal: 'create_product',
    async run(args) {
      const name = cleanText(args.name, 200);
      const category = cleanText(args.category_name, 150);
      const sellingPrice = Number(args.selling_price);
      if (!name || !category) throw new Error('Product name and category are required.');
      if (!(sellingPrice >= 0)) throw new Error('Selling price must be a number.');
      const payload = {
        name,
        category_name: category,
        brand_name: cleanText(args.brand_name, 150) || undefined,
        mrp: Number(args.mrp) >= 0 ? Number(args.mrp) : sellingPrice,
        selling_price: sellingPrice,
        purchase_price: Number(args.purchase_price) >= 0 ? Number(args.purchase_price) : 0,
        alert_stock: Number(args.alert_stock) >= 0 ? Math.floor(Number(args.alert_stock)) : 0,
        description: cleanText(args.description, 5000) || undefined,
      };
      const summary = `Add product "${name}" in ${category} at ${sellingPrice}`;
      return { payload, summary, result: { status: 'proposed', summary, note: 'Waiting for the user to confirm.' } };
    },
  },
];

/** The CRM permission each tool needs. The chat only offers tools the signed-in user may use. */
const NEEDS = {
  get_sales_summary: ['reports', 'canView'],
  get_online_order_summary: ['crm', 'canView'],
  get_low_stock: ['inventory', 'canView'],
  search_products: ['inventory', 'canView'],
  get_customer_summary: ['contacts', 'canView'],
  propose_create_category: ['masters', 'canCreate'],
  propose_create_product: ['inventory', 'canCreate'],
};
const TOOLS = [...READ_TOOLS, ...PROPOSE_TOOLS].map((tool) => ({ ...tool, permission: NEEDS[tool.name] }));

/** The only actions the confirm endpoint will run. Each maps to an existing add route. */
const ACTIONS = {
  create_category: { method: 'POST', path: '/api/v1/crm/masters/categories', fields: ['name'] },
  create_product: {
    method: 'POST',
    path: '/api/v1/crm/products',
    fields: ['name', 'category_name', 'brand_name', 'mrp', 'selling_price', 'purchase_price', 'alert_stock', 'description'],
  },
};

module.exports = { TOOLS, ACTIONS };
