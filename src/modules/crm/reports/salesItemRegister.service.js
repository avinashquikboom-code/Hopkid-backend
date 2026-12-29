/** Detailed Sales & Sales Item Register query engine with exact GST, discount & profit calculations. */
const { crmPool } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { BILLS, items, variantIdOf } = require('../dashboard/dashboard.service');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DMY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const dayOf = (val, fallback) => {
  if (!val) return fallback;
  const s = String(val).trim();
  if (DAY.test(s)) return s;
  const m = s.match(DMY);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  throw badRequest('Dates must look like YYYY-MM-DD or DD/MM/YYYY.');
};

const r2 = (sql) => `ROUND((${sql})::numeric, 2)::float`;

const BASE_CTE = `WITH ${BILLS}, raw_lines AS (
  SELECT
    b.id AS invoice_id,
    b.invoice_date AS date,
    b.invoice_no,
    COALESCE(NULLIF(b.payment_mode, ''), 'POS') AS sales_type,
    COALESCE(b.branch_name, 'Main Branch') AS branch,
    COALESCE(b.customer_name, 'Walk-in Customer') AS party_name,
    COALESCE(b.customer_mobile, '') AS mobile_no,
    COALESCE(dept.name, '') AS department,
    COALESCE(p.category_name, '') AS category,
    COALESCE(p.sub_category_name, '') AS subcategory,
    p.brand_id,
    COALESCE(p.brand_name, 'No Brand') AS brand,
    COALESCE(p.hsn_code, e->>'hsn_code', '') AS hsn,
    COALESCE(p.pattern_code, '') AS design_no,
    COALESCE(v.item_code, e->>'item_code', '') AS item_code,
    COALESCE(v.product_name, e->>'product_name', 'Item') AS product_name,
    NULLIF(TRIM(CONCAT(COALESCE(v.size_name, e->>'size_name', ''), CASE WHEN COALESCE(v.color_name, e->>'color_name', '') <> '' THEN CONCAT(' / ', COALESCE(v.color_name, e->>'color_name', '')) ELSE '' END)), '') AS variant,
    COALESCE(v.barcode, e->>'barcode', v.item_code, '') AS barcode_no,
    COALESCE(NULLIF(e->>'purchase_price', '')::float, v.purchase_price, p.purchase_price, 0) AS purchase_price,
    COALESCE(NULLIF(e->>'landing_cost', '')::float, v.purchase_price, p.purchase_price, 0) AS landing_cost,
    COALESCE(NULLIF(e->>'mrp', '')::float, v.mrp, p.mrp, 0) AS mrp,
    COALESCE(NULLIF(e->>'qty', '')::float, 1) AS qty,
    COALESCE(NULLIF(e->>'discount_amount', '')::float, NULLIF(e->>'discount', '')::float, 0) AS line_discount,
    COALESCE(NULLIF(e->>'other_discount', '')::float, NULLIF(e->>'additional_discount', '')::float, 0) AS other_discount,
    COALESCE(NULLIF(e->>'tax_rate', '')::float, v.tax_rate, p.tax_rate, 0) AS tax_rate,
    COALESCE(NULLIF(e->>'net_amount', '')::float, NULLIF(e->>'total', '')::float, COALESCE(NULLIF(e->>'qty', '')::float, 1) * COALESCE(NULLIF(e->>'unit_cost', '')::float, NULLIF(e->>'selling_price', '')::float, v.selling_price, 0)) AS net_amount,
    COALESCE(NULLIF(e->>'salesman_name', ''), b.salesman_name, b.created_by_name, '') AS salesman,
    COALESCE(v.commission_percent, p.commission_percent, 0) AS comm_pct,
    COALESCE(b.created_by_name, 'POS') AS created_by
  FROM bills b
  CROSS JOIN LATERAL ${items('b.items')} e
  LEFT JOIN "CrmVariant" v ON v.id = ${variantIdOf("e->>'variant_id'")}
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmMasterRecord" dept ON dept.id = p.department_id AND dept.collection = 'departments'
), calc AS (
  SELECT
    invoice_id,
    date,
    invoice_no,
    sales_type,
    branch,
    party_name,
    mobile_no,
    department,
    category,
    subcategory,
    brand_id,
    brand,
    hsn,
    design_no,
    item_code,
    product_name,
    COALESCE(variant, 'Standard') AS variant,
    barcode_no,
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
  FROM raw_lines
)`;

const SORT_MAP = {
  date: 'date',
  invoice_no: 'invoice_no',
  party_name: 'party_name',
  brand: 'brand',
  item_code: 'item_code',
  product_name: 'product_name',
  qty: 'qty',
  mrp: 'mrp',
  taxable_amount: 'taxable_amount',
  net_amount: 'net_amount',
  gross_profit: 'gross_profit',
  net_profit: 'net_profit',
};

const buildParamsAndSearch = (query = {}) => {
  const from = dayOf(query.startDate || query.fromDate, '2000-01-01');
  const to = dayOf(query.endDate || query.toDate, todayIso());
  const branchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const brandId = Number(query.brandId) > 0 ? Number(query.brandId) : null;
  const search = String(query.search || '').trim();
  const params = [branchId, from, to];
  const clauses = [];
  if (brandId) {
    params.push(brandId);
    clauses.push(`brand_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(`(
      invoice_no ILIKE ${p} OR party_name ILIKE ${p} OR mobile_no ILIKE ${p}
      OR brand ILIKE ${p} OR category ILIKE ${p} OR subcategory ILIKE ${p}
      OR item_code ILIKE ${p} OR product_name ILIKE ${p} OR design_no ILIKE ${p}
      OR barcode_no ILIKE ${p} OR salesman ILIKE ${p}
    )`);
  }
  const searchSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return { params, searchSql, from, to, branchId, brandId, search };
};

async function getSalesItemRegister(query = {}) {
  const { params, searchSql } = buildParamsAndSearch(query);
  const sortCol = SORT_MAP[query.sortBy] || 'date';
  const sortDir = String(query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 25));
  const offset = (page - 1) * limit;

  const summarySql = `${BASE_CTE}
    SELECT COUNT(*)::int AS records,
           COALESCE(SUM(qty), 0)::float AS qty,
           ${r2('COALESCE(SUM(taxable_amount), 0)')} AS taxable,
           ${r2('COALESCE(SUM(net_amount), 0)')} AS net_amount,
           ${r2('COALESCE(SUM(gross_profit), 0)')} AS gross_profit,
           ${r2('COALESCE(SUM(net_profit), 0)')} AS net_profit
    FROM calc ${searchSql}`;

  const dataParams = [...params, limit, offset];
  const dataSql = `${BASE_CTE}
    SELECT * FROM calc ${searchSql}
    ORDER BY ${sortCol} ${sortDir}, invoice_no DESC, item_code, product_name, net_amount
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

  const [sumRes, rowsRes] = await Promise.all([
    crmPool.query(summarySql, params),
    crmPool.query(dataSql, dataParams),
  ]);

  const s = sumRes.rows[0] || {};
  const total = Number(s.records || 0);
  const itemsWithSr = rowsRes.rows.map((r, i) => ({ sr_no: offset + i + 1, ...r }));

  return {
    items: itemsWithSr,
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

async function getSalesItemRegisterSummary(query = {}) {
  const { params, searchSql } = buildParamsAndSearch(query);
  const { rows } = await crmPool.query(
    `${BASE_CTE}
     SELECT COUNT(*)::int AS records,
            COALESCE(SUM(qty), 0)::float AS qty,
            ${r2('COALESCE(SUM(taxable_amount), 0)')} AS taxable,
            ${r2('COALESCE(SUM(net_amount), 0)')} AS net_amount,
            ${r2('COALESCE(SUM(gross_profit), 0)')} AS gross_profit,
            ${r2('COALESCE(SUM(net_profit), 0)')} AS net_profit
     FROM calc ${searchSql}`,
    params
  );
  const s = rows[0] || {};
  return {
    records: Number(s.records || 0),
    qty: Number(s.qty || 0),
    taxable: Number(s.taxable || 0),
    netAmount: Number(s.net_amount || 0),
    grossProfit: Number(s.gross_profit || 0),
    netProfit: Number(s.net_profit || 0),
  };
}

async function getAllSalesItemRegisterRows(query = {}) {
  const { params, searchSql } = buildParamsAndSearch(query);
  const { rows } = await crmPool.query(
    `${BASE_CTE}
     SELECT * FROM calc ${searchSql}
     ORDER BY date DESC, invoice_no DESC, item_code, product_name, net_amount
     LIMIT 10000`,
    params
  );
  return rows.map((r, i) => ({ sr_no: i + 1, ...r }));
}

module.exports = {
  getSalesItemRegister,
  getSalesItemRegisterSummary,
  getAllSalesItemRegisterRows,
};
