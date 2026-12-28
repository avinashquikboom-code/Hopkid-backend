/** Sales Return Item Register (Normal + Brand Wise) & Sales Summary Brand Wise SQL engine. */
const { crmPool } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { BILLS, items, inPeriod, variantIdOf } = require('../dashboard/dashboard.service');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INDIA_DAY = (col) => `to_char(${col} + INTERVAL '330 minutes', 'YYYY-MM-DD')`;
const INDIA_TIME = (col) => `to_char(${col} + INTERVAL '330 minutes', 'HH24:MI:SS')`;
const r2 = (sql) => `ROUND((${sql})::numeric, 2)::float`;

const dayOf = (val, fallback) => {
  if (!val) return fallback;
  if (!DAY.test(String(val))) throw badRequest('Dates must look like YYYY-MM-DD.');
  return String(val);
};

// Sales Return Item Register CTE — combines OnlineOrderReturn rows with POS Exchange return rows
const RETURN_CTE = `WITH raw_returns AS (
  SELECT
    ${INDIA_DAY('r."createdAt"')} AS date,
    ${INDIA_TIME('r."createdAt"')} AS time,
    COALESCE(o.order_no, r.id::text) AS invoice_no,
    'ONLINE_RETURN' AS sales_type,
    COALESCE(o.assigned_branch_name, 'Main Branch') AS branch,
    o.assigned_branch_id AS branch_id,
    COALESCE(o.customer_name, 'Customer') AS party_name,
    COALESCE(o.customer_mobile, '') AS mobile_no,
    COALESCE(dept.name, '') AS department,
    COALESCE(p.category_name, '') AS category,
    COALESCE(p.sub_category_name, '') AS subcategory,
    p.brand_id,
    COALESCE(p.brand_name, 'No Brand') AS brand,
    COALESCE(p.hsn_code, '') AS hsn,
    COALESCE(p.pattern_code, '') AS design_no,
    COALESCE(v.item_code, e->>'sku', '') AS item_code,
    COALESCE(v.product_name, e->>'product_name', 'Item') AS product_name,
    NULLIF(TRIM(CONCAT(COALESCE(v.size_name, e->>'size', ''), CASE WHEN COALESCE(v.color_name, e->>'color', '') <> '' THEN CONCAT(' / ', COALESCE(v.color_name, e->>'color', '')) ELSE '' END)), '') AS variant,
    COALESCE(v.barcode, v.item_code, '') AS barcode_no,
    COALESCE(v.purchase_price, p.purchase_price, 0) AS purchase_price,
    COALESCE(v.purchase_price, p.purchase_price, 0) AS landing_cost,
    COALESCE((e->>'mrp')::float, v.mrp, p.mrp, 0) AS mrp,
    COALESCE((e->>'qty')::float, (e->>'quantity')::float, 1) AS qty,
    COALESCE((e->>'discount')::float, 0) AS line_discount,
    0::float AS other_discount,
    COALESCE(v.tax_rate, p.tax_rate, 0) AS tax_rate,
    COALESCE((e->>'qty')::float, (e->>'quantity')::float, 1) * COALESCE((e->>'unit_price')::float, (e->>'unitPrice')::float, v.selling_price, 0) AS net_amount,
    '' AS salesman,
    COALESCE(v.commission_percent, p.commission_percent, 0) AS comm_pct,
    COALESCE(r.status, 'RETURNED') AS created_by
  FROM "OnlineOrderReturn" r
  JOIN "OnlineOrder" o ON o.id = r.order_id
  CROSS JOIN LATERAL ${items('r.items')} e
  LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("COALESCE(e->>'variant_id', e->>'variantId')")}
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmMasterRecord" dept ON dept.id = p.department_id AND dept.collection = 'departments'
  WHERE r.status NOT IN ('REJECTED', 'CANCELLED')
    AND ($1::int IS NULL OR o.assigned_branch_id = $1)
    AND ${inPeriod(INDIA_DAY('r."createdAt"'))}

  UNION ALL

  SELECT
    COALESCE(m.data->>'exchange_date', ${INDIA_DAY('m."createdAt"')}) AS date,
    ${INDIA_TIME('m."createdAt"')} AS time,
    COALESCE(m.code, m.data->>'exchange_no', m.name) AS invoice_no,
    'POS_RETURN' AS sales_type,
    COALESCE(m.data->>'branch_name', 'Main Branch') AS branch,
    NULLIF(m.data->>'branch_id', '')::int AS branch_id,
    COALESCE(m.data->>'customer_name', 'Walk-in Customer') AS party_name,
    COALESCE(m.data->>'customer_mobile', '') AS mobile_no,
    COALESCE(dept.name, '') AS department,
    COALESCE(p.category_name, '') AS category,
    COALESCE(p.sub_category_name, '') AS subcategory,
    p.brand_id,
    COALESCE(p.brand_name, 'No Brand') AS brand,
    COALESCE(p.hsn_code, '') AS hsn,
    COALESCE(p.pattern_code, '') AS design_no,
    COALESCE(v.item_code, e->>'item_code', '') AS item_code,
    COALESCE(v.product_name, e->>'product_name', 'Item') AS product_name,
    NULLIF(TRIM(CONCAT(COALESCE(v.size_name, e->>'size_name', ''), CASE WHEN COALESCE(v.color_name, e->>'color_name', '') <> '' THEN CONCAT(' / ', COALESCE(v.color_name, e->>'color_name', '')) ELSE '' END)), '') AS variant,
    COALESCE(v.barcode, v.item_code, '') AS barcode_no,
    COALESCE(v.purchase_price, p.purchase_price, 0) AS purchase_price,
    COALESCE(v.purchase_price, p.purchase_price, 0) AS landing_cost,
    COALESCE((e->>'mrp')::float, v.mrp, p.mrp, 0) AS mrp,
    COALESCE((e->>'qty')::float, 1) AS qty,
    COALESCE((e->>'discount_amount')::float, 0) AS line_discount,
    0::float AS other_discount,
    COALESCE(v.tax_rate, p.tax_rate, 0) AS tax_rate,
    COALESCE((e->>'net_amount')::float, (e->>'refund_amount')::float, COALESCE((e->>'qty')::float, 1) * COALESCE((e->>'unit_price')::float, v.selling_price, 0)) AS net_amount,
    '' AS salesman,
    COALESCE(v.commission_percent, p.commission_percent, 0) AS comm_pct,
    COALESCE(m.data->>'created_by', 'POS') AS created_by
  FROM "CrmMasterRecord" m
  CROSS JOIN LATERAL ${items("m.data->'returned_items'")} e
  LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("e->>'variant_id'")}
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmMasterRecord" dept ON dept.id = p.department_id AND dept.collection = 'departments'
  WHERE m.collection = 'exchanges'
    AND ($1::int IS NULL OR NULLIF(m.data->>'branch_id', '')::int = $1)
    AND ${inPeriod(`COALESCE(m.data->>'exchange_date', ${INDIA_DAY('m."createdAt"')})`)}
), calc AS (
  SELECT
    date, time, invoice_no, sales_type, branch, party_name, mobile_no,
    department, category, subcategory, brand_id, brand, hsn, design_no,
    item_code, product_name, COALESCE(variant, 'Standard') AS variant, barcode_no,
    ${r2('purchase_price')} AS purchase_price,
    ${r2('landing_cost')} AS landing_cost,
    ${r2('mrp')} AS mrp,
    qty,
    ${r2('mrp * qty')} AS basic_value,
    ${r2('line_discount')} AS discount,
    ${r2('other_discount')} AS other_discount,
    ${r2('line_discount + other_discount')} AS discount_amount,
    ${r2('CASE WHEN mrp * qty > 0 THEN ((line_discount + other_discount) / (mrp * qty)) * 100 ELSE 0 END')} AS discount_rate,
    ${r2('CASE WHEN tax_rate > 0 THEN net_amount / (1 + tax_rate / 100) ELSE net_amount END')} AS taxable_amount,
    tax_rate,
    ${r2('CASE WHEN tax_rate > 0 THEN net_amount - (net_amount / (1 + tax_rate / 100)) ELSE 0 END')} AS tax_amount,
    ${r2('CASE WHEN tax_rate > 0 THEN (net_amount - (net_amount / (1 + tax_rate / 100))) / 2 ELSE 0 END')} AS cgst,
    ${r2('CASE WHEN tax_rate > 0 THEN (net_amount - (net_amount / (1 + tax_rate / 100))) / 2 ELSE 0 END')} AS sgst,
    0::float AS igst,
    ${r2('net_amount')} AS net_amount,
    salesman,
    ${r2('mrp * qty')} AS total_mrp,
    ${r2('net_amount - (landing_cost * qty)')} AS gross_profit,
    ${r2('CASE WHEN comm_pct > 0 THEN (net_amount * comm_pct) / 100 ELSE 0 END')} AS commission,
    ${r2('(net_amount - (landing_cost * qty)) - (CASE WHEN comm_pct > 0 THEN (net_amount * comm_pct) / 100 ELSE 0 END)')} AS net_profit,
    created_by
  FROM raw_returns
)`;

const RETURN_SORT_MAP = {
  date: 'date',
  invoice_no: 'invoice_no',
  party_name: 'party_name',
  brand: 'brand',
  item_code: 'item_code',
  product_name: 'product_name',
  qty: 'qty',
  taxable_amount: 'taxable_amount',
  net_amount: 'net_amount',
  gross_profit: 'gross_profit',
  net_profit: 'net_profit',
};

const parseBrandIds = (raw) => {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
};

const buildReturnFilters = (query = {}) => {
  const from = dayOf(query.startDate || query.fromDate, '2000-01-01');
  const to = dayOf(query.endDate || query.toDate, todayIso());
  const branchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const brandIds = parseBrandIds(query.brandId ?? query.brandIds);
  const search = String(query.search || '').trim();
  const params = [branchId, from, to];
  const clauses = [];
  if (brandIds.length > 0) {
    params.push(brandIds);
    clauses.push(`brand_id = ANY($${params.length}::int[])`);
  }
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(`(invoice_no ILIKE ${p} OR party_name ILIKE ${p} OR brand ILIKE ${p} OR item_code ILIKE ${p} OR product_name ILIKE ${p})`);
  }
  return { params, whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '' };
};

async function getSalesReturnItemRegister(query = {}) {
  const { params, whereSql } = buildReturnFilters(query);
  const sortCol = RETURN_SORT_MAP[query.sortBy] || 'date';
  const sortDir = String(query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 25));
  const offset = (page - 1) * limit;

  const [sumRes, rowsRes] = await Promise.all([
    crmPool.query(
      `${RETURN_CTE}
       SELECT COUNT(*)::int AS records,
              COALESCE(SUM(qty), 0)::float AS qty,
              ${r2('COALESCE(SUM(taxable_amount), 0)')} AS taxable,
              ${r2('COALESCE(SUM(net_amount), 0)')} AS net_amount,
              ${r2('COALESCE(SUM(gross_profit), 0)')} AS gross_profit,
              ${r2('COALESCE(SUM(net_profit), 0)')} AS net_profit
       FROM calc ${whereSql}`,
      params
    ),
    crmPool.query(
      `${RETURN_CTE}
       SELECT * FROM calc ${whereSql}
       ORDER BY ${sortCol} ${sortDir}, invoice_no DESC, item_code, product_name, net_amount
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
  ]);
  const s = sumRes.rows[0] || {};
  const total = Number(s.records || 0);
  return {
    items: rowsRes.rows.map((r, i) => ({ sr_no: offset + i + 1, ...r })),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    summary: {
      records: total,
      qty: Number(s.qty || 0),
      taxable: Number(s.taxable || 0),
      netAmount: Number(s.net_amount || 0),
      grossProfit: Number(s.gross_profit || 0),
      netProfit: Number(s.net_profit || 0),
    },
  };
}

async function getAllSalesReturnItemRegisterRows(query = {}) {
  const { params, whereSql } = buildReturnFilters(query);
  const { rows } = await crmPool.query(
    `${RETURN_CTE} SELECT * FROM calc ${whereSql} ORDER BY date DESC, invoice_no DESC, item_code, product_name, net_amount LIMIT 10000`,
    params
  );
  return rows.map((r, i) => ({ sr_no: i + 1, ...r }));
}

// Brand Wise Sales Summary — grouped by (branch_name, brand)
const BRAND_SUMMARY_CTE = `WITH ${BILLS}, lines AS (
  SELECT
    COALESCE(b.branch_name, 'Main Branch') AS branch_name,
    p.brand_id,
    COALESCE(p.brand_name, 'No Brand') AS brand,
    COALESCE((e->>'qty')::float, 1) AS qty,
    COALESCE((e->>'tax_rate')::float, v.tax_rate, p.tax_rate, 0) AS tax_rate,
    COALESCE((e->>'net_amount')::float, (e->>'total')::float, COALESCE((e->>'qty')::float, 1) * COALESCE((e->>'unit_cost')::float, (e->>'selling_price')::float, v.selling_price, 0)) AS net_amount
  FROM bills b
  CROSS JOIN LATERAL ${items('b.items')} e
  LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("e->>'variant_id'")}
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
), grouped AS (
  SELECT
    branch_name,
    brand_id,
    brand,
    COALESCE(SUM(qty), 0)::float AS qty,
    ${r2('SUM(CASE WHEN tax_rate > 0 THEN net_amount / (1 + tax_rate / 100) ELSE net_amount END)')} AS taxable_amount,
    ${r2('SUM(CASE WHEN tax_rate > 0 THEN net_amount - (net_amount / (1 + tax_rate / 100)) ELSE 0 END)')} AS tax_amount,
    ${r2('SUM(CASE WHEN tax_rate > 0 THEN (net_amount - (net_amount / (1 + tax_rate / 100))) / 2 ELSE 0 END)')} AS cgst,
    ${r2('SUM(CASE WHEN tax_rate > 0 THEN (net_amount - (net_amount / (1 + tax_rate / 100))) / 2 ELSE 0 END)')} AS sgst,
    0::float AS igst,
    ${r2('SUM(net_amount)')} AS total_amount
  FROM lines
  GROUP BY branch_name, brand_id, brand
)`;

const buildBrandSummaryFilters = (query = {}) => {
  const from = dayOf(query.startDate || query.fromDate, '2000-01-01');
  const to = dayOf(query.endDate || query.toDate, todayIso());
  const branchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const brandIds = parseBrandIds(query.brandId ?? query.brandIds);
  const search = String(query.search || '').trim();
  const params = [branchId, from, to];
  const clauses = [];
  if (brandIds.length > 0) {
    params.push(brandIds);
    clauses.push(`brand_id = ANY($${params.length}::int[])`);
  }
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(`(branch_name ILIKE ${p} OR brand ILIKE ${p})`);
  }
  return { params, whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '' };
};

async function getBrandWiseSalesSummary(query = {}) {
  const { params, whereSql } = buildBrandSummaryFilters(query);
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 25));
  const offset = (page - 1) * limit;

  const [sumRes, rowsRes] = await Promise.all([
    crmPool.query(
      `${BRAND_SUMMARY_CTE}
       SELECT COUNT(*)::int AS records,
              COALESCE(SUM(qty), 0)::float AS qty,
              ${r2('COALESCE(SUM(taxable_amount), 0)')} AS taxable,
              ${r2('COALESCE(SUM(tax_amount), 0)')} AS tax_amount,
              ${r2('COALESCE(SUM(cgst), 0)')} AS cgst,
              ${r2('COALESCE(SUM(sgst), 0)')} AS sgst,
              ${r2('COALESCE(SUM(igst), 0)')} AS igst,
              ${r2('COALESCE(SUM(total_amount), 0)')} AS total_amount
       FROM grouped ${whereSql}`,
      params
    ),
    crmPool.query(
      `${BRAND_SUMMARY_CTE}
       SELECT * FROM grouped ${whereSql}
       ORDER BY total_amount DESC, branch_name ASC, brand ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
  ]);
  const s = sumRes.rows[0] || {};
  const total = Number(s.records || 0);
  return {
    items: rowsRes.rows.map((r, i) => ({ sr_no: offset + i + 1, ...r })),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    summary: {
      records: total,
      qty: Number(s.qty || 0),
      taxable: Number(s.taxable || 0),
      taxAmount: Number(s.tax_amount || 0),
      cgst: Number(s.cgst || 0),
      sgst: Number(s.sgst || 0),
      igst: Number(s.igst || 0),
      totalAmount: Number(s.total_amount || 0),
    },
  };
}

async function getAllBrandWiseSalesSummaryRows(query = {}) {
  const { params, whereSql } = buildBrandSummaryFilters(query);
  const { rows } = await crmPool.query(
    `${BRAND_SUMMARY_CTE} SELECT * FROM grouped ${whereSql} ORDER BY total_amount DESC, branch_name ASC, brand ASC LIMIT 10000`,
    params
  );
  return rows.map((r, i) => ({ sr_no: i + 1, ...r }));
}

module.exports = {
  getSalesReturnItemRegister,
  getAllSalesReturnItemRegisterRows,
  getBrandWiseSalesSummary,
  getAllBrandWiseSalesSummaryRows,
};
