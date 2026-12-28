/**
 * Customer Purchase Insight & RFM Segmentation Service.
 *
 * Aggregates actual completed net purchase values per canonical CrmCustomer ID
 * across POS invoices (CrmInvoice) and Ecommerce orders (OnlineOrder), deducting
 * approved/completed walk-in sale returns (CrmMasterRecord: sale_returns) and
 * preventing double counting when an online order is referenced from POS.
 */
const { crmPool } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');

const SEGMENT_DEFS = [
  { key: 'CHAMPIONS', name: 'Champions', description: 'Bought recently, buy often and spend the most.', color: '#057A70' },
  { key: 'LOYAL', name: 'Loyal Customers', description: 'Consistent buyers with strong repeat value.', color: '#3C9F89' },
  { key: 'POTENTIAL_LOYALIST', name: 'Potential Loyalists', description: 'Recent repeat customers with growth potential.', color: '#14B8A6' },
  { key: 'PROMISING', name: 'Promising Customers', description: 'Recent first-time buyers worth nurturing.', color: '#0EA5E9' },
  { key: 'NEEDS_ATTENTION', name: 'Needs Attention', description: 'Above-average customers showing slowing activity.', color: '#F59E0B' },
  { key: 'AT_RISK', name: 'At Risk', description: 'Previously valuable buyers who have not returned recently.', color: '#F97316' },
  { key: 'CANT_LOSE', name: 'Can\'t Lose', description: 'High-spend frequent buyers slipping away.', color: '#E11D48' },
  { key: 'HIBERNATING', name: 'Hibernating', description: 'Low recency and lower frequency qualifying buyers.', color: '#64748B' },
];

const SEGMENT_MAP = new Map(SEGMENT_DEFS.map((s) => [s.key, s]));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DAY_MS = 24 * 60 * 60 * 1000;

function toIsoDate(d) {
  return d.toISOString().slice(0, 10);
}

/** Resolves preset or custom date ranges into inclusive YYYY-MM-DD strings. */
function resolveDateRange(query = {}) {
  const preset = String(query.datePreset || query.preset || 'all').trim().toLowerCase();
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  if (preset === 'today') {
    const iso = toIsoDate(today);
    return { preset: 'today', from: iso, to: iso };
  }
  if (preset === 'week') {
    const day = today.getUTCDay(); // 0=Sun
    const diff = day === 0 ? 6 : day - 1;
    const start = new Date(today.getTime() - diff * DAY_MS);
    return { preset: 'week', from: toIsoDate(start), to: toIsoDate(today) };
  }
  if (preset === 'month') {
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { preset: 'month', from: toIsoDate(start), to: toIsoDate(today) };
  }
  if (preset === 'year') {
    const start = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
    return { preset: 'year', from: toIsoDate(start), to: toIsoDate(today) };
  }
  if (preset === 'custom') {
    const from = String(query.from || '').trim().slice(0, 10) || null;
    const to = String(query.to || '').trim().slice(0, 10) || null;
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw badRequest('Invalid from date format (YYYY-MM-DD).');
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw badRequest('Invalid to date format (YYYY-MM-DD).');
    if (from && to && from > to) throw badRequest('From date cannot be after To date.');
    return { preset: 'custom', from, to };
  }
  return { preset: 'all', from: null, to: null };
}

function parseInsightFilters(query = {}) {
  const dateRange = resolveDateRange(query);
  const rawMin = query.minPurchase === undefined || query.minPurchase === '' ? 1000 : Number(query.minPurchase);
  if (!Number.isFinite(rawMin) || rawMin < 0) throw badRequest('Minimum purchase value must be a non-negative number.');
  const rawMax = query.maxPurchase === undefined || query.maxPurchase === '' || query.maxPurchase === null ? null : Number(query.maxPurchase);
  if (rawMax !== null && (!Number.isFinite(rawMax) || rawMax < 0)) throw badRequest('Maximum purchase value must be a non-negative number.');
  if (rawMax !== null && rawMax < rawMin) throw badRequest('Maximum purchase value cannot be less than minimum purchase value.');
  const branchId = Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const minOperator = String(query.minOperator || 'gt').toLowerCase() === 'gte' ? 'gte' : 'gt';
  return {
    ...dateRange,
    minPurchase: round2(rawMin),
    maxPurchase: rawMax !== null ? round2(rawMax) : null,
    minOperator,
    branchId,
  };
}

function scoreRecency(days) {
  if (days <= 30) return 5;
  if (days <= 60) return 4;
  if (days <= 120) return 3;
  if (days <= 240) return 2;
  return 1;
}

function scoreFrequency(count) {
  if (count >= 10) return 5;
  if (count >= 6) return 4;
  if (count >= 4) return 3;
  if (count >= 2) return 2;
  return 1;
}

function scoreMonetary(amount, sortedTotals) {
  const n = sortedTotals.length;
  if (n < 5) {
    if (amount >= 25000) return 5;
    if (amount >= 10000) return 4;
    if (amount >= 5000) return 3;
    if (amount >= 2000) return 2;
    return 1;
  }
  // Binary search for the first total that is not below the amount.
  let idx = 0;
  let end = n;
  while (idx < end) {
    const middle = (idx + end) >>> 1;
    if (sortedTotals[middle] < amount) idx = middle + 1;
    else end = middle;
  }
  const pct = (idx + 1) / n;
  if (pct >= 0.8) return 5;
  if (pct >= 0.6) return 4;
  if (pct >= 0.4) return 3;
  if (pct >= 0.2) return 2;
  return 1;
}

function classifySegment(r, f, m) {
  if (r >= 4 && f >= 4 && m >= 4) return 'CHAMPIONS';
  if (r >= 3 && f >= 3 && m >= 3) return 'LOYAL';
  if (r <= 2 && f >= 4 && m >= 4) return 'CANT_LOSE';
  if (r <= 2 && f >= 2 && m >= 3) return 'AT_RISK';
  if (r >= 4 && f >= 2) return 'POTENTIAL_LOYALIST';
  if (r >= 4 && f === 1) return 'PROMISING';
  if (r === 3 && (f >= 2 || m >= 2)) return 'NEEDS_ATTENTION';
  return 'HIBERNATING';
}

function extractReturnAmount(data = {}) {
  const candidates = [
    data.refund_amount,
    data.return_total,
    data.total_refund_amount,
    data.total_amount,
    data.grand_total,
    data.net_refund,
  ];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return round2(n);
  }
  return 0;
}

function daysBetween(dateIso, refIso) {
  if (!dateIso) return 9999;
  const t1 = Date.parse(`${dateIso}T00:00:00Z`);
  const t2 = Date.parse(`${refIso}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 9999;
  return Math.max(0, Math.floor((t2 - t1) / DAY_MS));
}

/**
 * Pure, testable aggregator that builds per-customer stats & RFM segments from
 * already-scoped POS invoices, online orders, returns, and customer records.
 */
function aggregateCustomerInsights({ invoices, onlineOrders, returnRecords, customers, filters }) {
  const refIso = filters.to || toIsoDate(new Date());
  const customerMap = new Map(customers.map((c) => [c.id, c]));

  // Map approved/completed returns against original POS invoice IDs & invoice numbers.
  const returnByInvoiceId = new Map();
  const returnByInvoiceNo = new Map();
  for (const rec of returnRecords || []) {
    const d = rec?.data && typeof rec.data === 'object' ? rec.data : {};
    const status = String(d.status || '').toUpperCase();
    if (['REJECTED', 'CANCELLED', 'VOID'].includes(status)) continue;
    const amt = extractReturnAmount(d);
    if (amt <= 0) continue;
    const invId = Number(d.invoice_id || d.original_invoice_id);
    if (Number.isInteger(invId) && invId > 0) {
      returnByInvoiceId.set(invId, round2((returnByInvoiceId.get(invId) || 0) + amt));
    }
    const invNo = String(d.invoice_no || d.original_invoice_no || '').trim().toUpperCase();
    if (invNo) {
      returnByInvoiceNo.set(invNo, round2((returnByInvoiceNo.get(invNo) || 0) + amt));
    }
  }

  // Track online order numbers to prevent double counting if also mirrored as a POS invoice.
  const onlineOrderNos = new Set(
    (onlineOrders || [])
      .map((o) => String(o.order_no || '').trim().toUpperCase())
      .filter(Boolean),
  );

  const statsMap = new Map();
  const ensureStat = (customerId) => {
    if (!statsMap.has(customerId)) {
      const cust = customerMap.get(customerId);
      statsMap.set(customerId, {
        id: customerId,
        name: cust?.name || 'Customer',
        mobile: cust?.mobile || '',
        email: cust?.email || null,
        membership_tier: cust?.membership_tier || 'Regular',
        pos_purchase: 0,
        ecommerce_purchase: 0,
        returns_amount: 0,
        total_purchase: 0,
        frequency: 0,
        last_purchase_date: null,
        channels: new Set(),
      });
    }
    return statsMap.get(customerId);
  };

  // 1. Aggregate POS invoices (exclude mirrored online orders and cancelled/held bills).
  const seenInvoiceNos = new Set();
  for (const inv of invoices || []) {
    const cid = Number(inv.customer_id);
    if (!Number.isInteger(cid) || cid <= 0) continue;
    const status = String(inv.status || '').toUpperCase();
    if (['HOLD', 'EXPIRED_HOLD', 'CANCELLED', 'VOID'].includes(status)) continue;
    const invNo = String(inv.invoice_no || '').trim().toUpperCase();
    if (invNo && seenInvoiceNos.has(invNo)) continue;
    if (invNo) seenInvoiceNos.add(invNo);
    const refNo = String(inv.ref_no || '').trim().toUpperCase();
    if (refNo && onlineOrderNos.has(refNo)) continue;

    const gross = Math.max(0, round2(Number(inv.total_amount) || 0));
    const retAmt = Math.min(
      gross,
      Math.max(
        returnByInvoiceId.get(Number(inv.id)) || 0,
        invNo ? returnByInvoiceNo.get(invNo) || 0 : 0,
      ),
    );
    const net = Math.max(0, round2(gross - retAmt));
    const stat = ensureStat(cid);
    stat.pos_purchase = round2(stat.pos_purchase + gross);
    stat.returns_amount = round2(stat.returns_amount + retAmt);
    stat.total_purchase = round2(stat.total_purchase + net);
    if (net > 0) {
      stat.frequency += 1;
      stat.channels.add('POS');
      const dStr = String(inv.invoice_date || '').slice(0, 10) || (inv.createdAt ? toIsoDate(new Date(inv.createdAt)) : null);
      if (dStr && (!stat.last_purchase_date || dStr > stat.last_purchase_date)) {
        stat.last_purchase_date = dStr;
      }
    }
  }

  // 2. Aggregate Ecommerce orders (exclude cancelled/rejected/failed/returned).
  const seenOrderNos = new Set();
  for (const ord of onlineOrders || []) {
    const cid = Number(ord.customer_id);
    if (!Number.isInteger(cid) || cid <= 0) continue;
    const status = String(ord.order_status || '').toUpperCase();
    if (['CANCELLED', 'REJECTED', 'FAILED', 'RETURNED'].includes(status)) continue;
    const orderNo = String(ord.order_no || '').trim().toUpperCase();
    if (orderNo && seenOrderNos.has(orderNo)) continue;
    if (orderNo) seenOrderNos.add(orderNo);

    const net = Math.max(0, round2(Number(ord.grand_total) || 0));
    const stat = ensureStat(cid);
    stat.ecommerce_purchase = round2(stat.ecommerce_purchase + net);
    stat.total_purchase = round2(stat.total_purchase + net);
    if (net > 0) {
      stat.frequency += 1;
      stat.channels.add('ECOMMERCE');
      const dStr = ord.createdAt ? toIsoDate(new Date(ord.createdAt)) : null;
      if (dStr && (!stat.last_purchase_date || dStr > stat.last_purchase_date)) {
        stat.last_purchase_date = dStr;
      }
    }
  }

  // 3. Apply minimum (strict > by default) and optional maximum purchase thresholds.
  const qualifying = [];
  for (const stat of statsMap.values()) {
    if (stat.frequency <= 0) continue;
    const passesMin =
      filters.minOperator === 'gte'
        ? stat.total_purchase >= filters.minPurchase
        : stat.total_purchase > filters.minPurchase;
    if (!passesMin) continue;
    if (filters.maxPurchase !== null && stat.total_purchase > filters.maxPurchase) continue;
    qualifying.push({
      ...stat,
      channels: [...stat.channels],
      recency_days: daysBetween(stat.last_purchase_date, refIso),
    });
  }

  // 4. Score RFM and assign deterministic segments.
  const sortedTotals = qualifying.map((q) => q.total_purchase).sort((a, b) => a - b);
  const scored = qualifying.map((q) => {
    const r = scoreRecency(q.recency_days);
    const f = scoreFrequency(q.frequency);
    const m = scoreMonetary(q.total_purchase, sortedTotals);
    const segKey = classifySegment(r, f, m);
    const segDef = SEGMENT_MAP.get(segKey);
    return {
      ...q,
      r_score: r,
      f_score: f,
      m_score: m,
      segment: segKey,
      segment_name: segDef.name,
    };
  });

  // 5. Build segment rollups.
  const totalQualifyingCustomers = scored.length;
  const totalPurchaseValue = round2(scored.reduce((s, c) => s + c.total_purchase, 0));
  const buckets = new Map(SEGMENT_DEFS.map((d) => [d.key, { ...d, count: 0, totalPurchaseValue: 0 }]));
  for (const c of scored) {
    const b = buckets.get(c.segment);
    b.count += 1;
    b.totalPurchaseValue = round2(b.totalPurchaseValue + c.total_purchase);
  }
  const segments = SEGMENT_DEFS.map((d) => {
    const b = buckets.get(d.key);
    return {
      key: d.key,
      name: d.name,
      description: d.description,
      color: d.color,
      count: b.count,
      percentage: totalQualifyingCustomers > 0 ? round2((b.count / totalQualifyingCustomers) * 100) : 0,
      totalPurchaseValue: b.totalPurchaseValue,
      avgPurchaseValue: b.count > 0 ? round2(b.totalPurchaseValue / b.count) : 0,
    };
  });

  return {
    summary: {
      totalQualifyingCustomers,
      totalPurchaseValue,
      avgPurchaseValue: totalQualifyingCustomers > 0 ? round2(totalPurchaseValue / totalQualifyingCustomers) : 0,
      totalRegisteredCustomers: customers.length,
      qualifyingRate: customers.length > 0 ? round2((totalQualifyingCustomers / customers.length) * 100) : 0,
    },
    segments,
    customers: scored,
  };
}

/** Reads every sale of the period, so it asks for the few columns that count and nothing else. */
async function loadInsightDataset(filters) {
  const read = async (sql, params = []) => (await crmPool.query(sql, params)).rows;
  const [invoices, onlineOrders, returnRecords, customers] = await Promise.all([
    read(
      `SELECT id, invoice_no, ref_no, invoice_date, CASE WHEN invoice_date = '' THEN "createdAt" END AS "createdAt", customer_id, total_amount, status
       FROM "CrmInvoice"
       WHERE customer_id IS NOT NULL AND status NOT IN ('HOLD', 'EXPIRED_HOLD', 'CANCELLED', 'VOID')
         AND ($1::int IS NULL OR branch_id = $1) AND ($2::text IS NULL OR invoice_date >= $2) AND ($3::text IS NULL OR invoice_date <= $3)
       ORDER BY id`,
      [filters.branchId, filters.from, filters.to]
    ),
    read(
      `SELECT id, order_no, "createdAt", customer_id, grand_total, order_status
       FROM "OnlineOrder"
       WHERE customer_id IS NOT NULL AND order_status NOT IN ('CANCELLED', 'REJECTED', 'FAILED', 'RETURNED')
         AND ($1::int IS NULL OR assigned_branch_id = $1) AND ($2::timestamp IS NULL OR "createdAt" >= $2) AND ($3::timestamp IS NULL OR "createdAt" <= $3)
       ORDER BY id`,
      [filters.branchId, filters.from && `${filters.from} 00:00:00.000`, filters.to && `${filters.to} 23:59:59.999`]
    ),
    read(`SELECT id, data - 'returned_items' - 'items' AS data FROM "CrmMasterRecord" WHERE collection = 'sale_returns' ORDER BY id`),
    read('SELECT id, name, mobile, email, membership_tier FROM "CrmCustomer"'),
  ]);

  return aggregateCustomerInsights({ invoices, onlineOrders, returnRecords, customers, filters });
}

const METHODOLOGY = {
  thresholdRule: 'Strict greater-than (> minPurchase) by default, and <= maxPurchase when specified.',
  recency: 'Days since last qualifying purchase: ≤30d=5, ≤60d=4, ≤120d=3, ≤240d=2, >240d=1.',
  frequency: 'Qualifying completed purchases: ≥10=5, ≥6=4, ≥4=3, ≥2=2, 1=1.',
  monetary: 'Quintile rank within qualifying customers (or ₹25k/₹10k/₹5k/₹2k tiers when <5 qualifying customers).',
};

async function getCustomerInsightSummary(query = {}) {
  const filters = parseInsightFilters(query);
  const data = await loadInsightDataset(filters);
  return {
    filters,
    methodology: METHODOLOGY,
    summary: data.summary,
    segments: data.segments,
  };
}

async function getCustomerInsightCustomers(query = {}) {
  const filters = parseInsightFilters(query);
  const data = await loadInsightDataset(filters);
  const segmentFilter = String(query.segment || '').trim().toUpperCase();
  const search = String(query.search || '').trim().toLowerCase();
  const sortBy = String(query.sortBy || 'total_purchase').trim();
  const sortDir = String(query.sortDir || 'desc').trim().toLowerCase() === 'asc' ? 1 : -1;
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 20));

  let rows = data.customers;
  if (segmentFilter && segmentFilter !== 'ALL') {
    rows = rows.filter((c) => c.segment === segmentFilter);
  }
  if (search) {
    rows = rows.filter(
      (c) =>
        String(c.name || '').toLowerCase().includes(search) ||
        String(c.mobile || '').toLowerCase().includes(search) ||
        String(c.email || '').toLowerCase().includes(search),
    );
  }

  const sorted = [...rows].sort((a, b) => {
    if (sortBy === 'name') return String(a.name).localeCompare(String(b.name)) * sortDir;
    if (sortBy === 'last_purchase_date') return String(a.last_purchase_date || '').localeCompare(String(b.last_purchase_date || '')) * sortDir;
    if (sortBy === 'frequency') return (a.frequency - b.frequency) * sortDir;
    if (sortBy === 'recency_days') return (a.recency_days - b.recency_days) * sortDir;
    return (a.total_purchase - b.total_purchase) * sortDir;
  });

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const items = sorted.slice((page - 1) * limit, page * limit);
  const segmentMeta = segmentFilter && segmentFilter !== 'ALL' ? SEGMENT_MAP.get(segmentFilter) || null : null;

  return {
    filters,
    segment: segmentMeta,
    summary: {
      total,
      totalPurchaseValue: round2(sorted.reduce((s, c) => s + c.total_purchase, 0)),
    },
    pagination: { page, limit, total, totalPages },
    items,
  };
}

module.exports = {
  SEGMENT_DEFS,
  resolveDateRange,
  parseInsightFilters,
  aggregateCustomerInsights,
  getCustomerInsightSummary,
  getCustomerInsightCustomers,
};
