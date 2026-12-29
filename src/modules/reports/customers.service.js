/** Customer insights: who buys, how often, and who stopped. Uses online orders and till bills. */
const { crmPool } = require('../../database');
const { notFound } = require('../../common/http/errors');
const { parsePage, pageMeta } = require('../../common/http/pagination');
const { money } = require('../../common/utils/documentNumber');
const { mobileOf } = require('../auth/customerAuth.service');
const { ZONE, localTime, readPeriod, previousPeriod, querySales, percent, changeOf } = require('./sales.query');

const DAY_MS = 86400000;
const EVER = { from: new Date('2000-01-01'), to: new Date('2200-01-01') };

/** The first matching segment is the customer's segment. */
const SEGMENTS = [
  { id: 'PROSPECT', name: 'No purchase yet', test: (c) => c.orders === 0 },
  { id: 'INACTIVE', name: 'Inactive', test: (c) => c.idleDays > 120 },
  { id: 'AT_RISK', name: 'At risk', test: (c) => c.idleDays > 60 },
  { id: 'VIP', name: 'VIP', test: (c) => c.spent >= 10000 },
  { id: 'LOYAL', name: 'Loyal', test: (c) => c.orders >= 4 },
  { id: 'REPEAT', name: 'Repeat', test: (c) => c.orders >= 2 },
  { id: 'NEW', name: 'First purchase', test: () => true },
];

/** All customers with their lifetime purchases, after the page's filters. */
async function loadCustomers(query) {
  const channel = query.channel && query.channel !== 'ALL' ? { channel: query.channel } : {};
  const [{ rows }, purchases] = await Promise.all([
    crmPool.query(
      `SELECT c.id, c.name, c.mobile, c.email, c."createdAt", c.active = 1 AND c.is_active AS active, c.acquisition_channel, COALESCE(a.city, c.city) AS city, a.state
       FROM "CrmCustomer" c
       LEFT JOIN LATERAL (SELECT city, state FROM "CrmCustomerAddress" WHERE "customerId" = c.id ORDER BY "isDefault" DESC, id DESC LIMIT 1) a ON true`
    ),
    querySales(channel, EVER, `
      SELECT customer_id, COUNT(*)::int AS orders, SUM(total - refunded) AS spent, MIN(at) AS first, MAX(at) AS last, MODE() WITHIN GROUP (ORDER BY channel) AS channel
      FROM sales WHERE is_sale AND customer_id IS NOT NULL GROUP BY customer_id`),
  ]);
  const byCustomer = new Map(purchases.map((p) => [p.customer_id, p]));
  const matches = (value, wanted) => !wanted || String(value || '').toLowerCase().includes(String(wanted).trim().toLowerCase());
  return rows
    .map((c) => {
      const p = byCustomer.get(c.id) || { orders: 0, spent: 0, first: null, last: null, channel: null };
      const customer = { ...c, ...p, idleDays: p.last ? (Date.now() - p.last) / DAY_MS : null };
      return { ...customer, segment: SEGMENTS.find((s) => s.test(customer)).id };
    })
    .filter((c) => !channel.channel || c.orders > 0)
    .filter((c) => !query.segment || query.segment === 'ALL' || c.segment === query.segment)
    .filter((c) => !query.customerStatus || query.customerStatus === 'ALL' || c.active === (query.customerStatus === 'ACTIVE'))
    .filter((c) => matches(c.city, query.city) && matches(c.state, query.state))
    .filter((c) => !Number(query.minClv) || c.spent >= Number(query.minClv));
}

const inPeriod = (date, { from, to }) => date && date >= from && date < to;
const average = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0);
const round1 = (value) => Math.round(value * 10) / 10;

/** Purchases per customer inside a period, only for the given customers. */
async function purchasesIn(query, period, customers) {
  const ids = new Set(customers.map((c) => c.id));
  const rows = await querySales({ channel: query.channel }, period, `
    SELECT customer_id, COUNT(*)::int AS orders, SUM(total - refunded) AS revenue FROM sales WHERE is_sale AND customer_id IS NOT NULL GROUP BY customer_id`);
  return new Map(rows.filter((r) => ids.has(r.customer_id)).map((r) => [r.customer_id, r]));
}

async function metricsFor(query, period, customers) {
  const known = customers.filter((c) => c.createdAt < period.to);
  const active = await purchasesIn(query, period, known);
  const buyers = known.filter((c) => c.orders > 0);
  const returning = known.filter((c) => active.has(c.id) && (c.first < period.from || active.get(c.id).orders > 1));
  return {
    totalCustomers: known.length,
    newCustomers: known.filter((c) => inPeriod(c.createdAt, period)).length,
    activeCustomers: active.size,
    returningCustomers: returning.length,
    inactiveCustomers: known.length - active.size,
    repeatPurchaseRate: percent(buyers.filter((c) => c.orders > 1).length, buyers.length),
    averageClv: money(average(buyers.map((c) => c.spent))),
    averageOrdersPerCustomer: round1(average(buyers.map((c) => c.orders))),
  };
}

async function overview(query) {
  const period = readPeriod(query);
  const customers = await loadCustomers(query);
  const [metrics, before] = await Promise.all([metricsFor(query, period, customers), metricsFor(query, previousPeriod(period), customers)]);
  return { metrics, changes: Object.fromEntries(Object.keys(metrics).map((k) => [k, changeOf(metrics[k], before[k])])), lastUpdatedAt: new Date() };
}

// One formatter for all: making one takes far more memory than using it, and a report formats thousands of dates.
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE });
const localDay = (date) => DAY.format(date);

async function acquisition(query) {
  const period = readPeriod(query);
  const joined = (await loadCustomers(query)).filter((c) => inPeriod(c.createdAt, period));
  const converted = joined.filter((c) => c.orders > 0);
  const series = new Map();
  for (let at = +period.from; at < +period.to; at += DAY_MS) series.set(localDay(at), 0);
  joined.forEach((c) => series.set(localDay(c.createdAt), (series.get(localDay(c.createdAt)) || 0) + 1));
  return {
    newCustomers: joined.length,
    conversionRate: percent(converted.length, joined.length),
    avgDaysToFirstPurchase: round1(average(converted.map((c) => Math.max(0, (c.first - c.createdAt) / DAY_MS)))),
    series: [...series].map(([date, count]) => ({ date, newCustomers: count })),
  };
}

async function retention(query) {
  const period = readPeriod(query);
  const customers = await loadCustomers(query);
  const [now, before] = await Promise.all([purchasesIn(query, period, customers), purchasesIn(query, previousPeriod(period), customers)]);
  const buyers = customers.filter((c) => c.orders > 0);
  const repeat = buyers.filter((c) => c.orders > 1);
  return {
    repeatPurchaseRate: percent(repeat.length, buyers.length),
    retentionRate: percent([...before.keys()].filter((id) => now.has(id)).length, before.size),
    purchaseFrequency: round1(average([...now.values()].map((p) => p.orders))),
    avgDaysBetweenPurchases: round1(average(repeat.map((c) => (c.last - c.first) / DAY_MS / (c.orders - 1)))),
  };
}

const monthIndex = (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

/** Share of the customers who first bought in a month that bought again 1, 2, 3 and 6 months later. */
async function cohorts(query) {
  const ids = new Set((await loadCustomers(query)).map((c) => c.id));
  const rows = await querySales({ channel: query.channel }, EVER, `
    SELECT DISTINCT customer_id, to_char(${localTime('at')}, 'YYYY-MM') AS month FROM sales WHERE is_sale AND customer_id IS NOT NULL ORDER BY month`);
  const first = new Map();
  const groups = new Map();
  for (const { customer_id: id, month } of rows.filter((r) => ids.has(r.customer_id))) {
    if (!first.has(id)) first.set(id, month);
    const cohort = first.get(id);
    if (!groups.has(cohort)) groups.set(cohort, new Map());
    const offset = monthIndex(month) - monthIndex(cohort);
    groups.get(cohort).set(offset, (groups.get(cohort).get(offset) || 0) + 1);
  }
  const current = monthIndex(localDay(Date.now()));
  return [...groups].sort(([a], [b]) => b.localeCompare(a)).slice(0, 12).map(([month, counts]) => {
    const share = (offset) => (monthIndex(month) + offset > current ? null : percent(counts.get(offset) || 0, counts.get(0)));
    return { cohortMonth: month, cohortSize: counts.get(0), m0: 100, m1: share(1), m2: share(2), m3: share(3), m6: share(6) };
  });
}

async function segments(query) {
  const customers = await loadCustomers({ ...query, segment: undefined });
  return SEGMENTS.map(({ id, name }) => {
    const members = customers.filter((c) => c.segment === id);
    return {
      id, name, customerCount: members.length, percentageOfBase: percent(members.length, customers.length), revenueContribution: money(members.reduce((sum, c) => sum + c.spent, 0)),
    };
  });
}

const toCustomer = (c) => ({
  id: String(c.id),
  fullName: c.name,
  phone: mobileOf(c),
  email: c.email,
  totalOrders: c.orders,
  averageOrderValue: c.orders ? money(c.spent / c.orders) : 0,
  lifetimeValue: money(c.spent),
  segment: c.segment,
  primaryChannel: c.channel,
  lastOrderDate: c.last,
});

function pageOf(customers, query) {
  const search = String(query.search || '').trim().toLowerCase();
  const rows = customers
    .filter((c) => !search || `${c.name} ${c.mobile} ${c.email || ''}`.toLowerCase().includes(search))
    .sort((a, b) => b.spent - a.spent || b.id - a.id);
  const paging = parsePage(query);
  return { data: rows.slice(paging.skip, paging.skip + paging.take).map(toCustomer), meta: pageMeta(paging, rows.length) };
}

async function segmentCustomers(id, query) {
  if (!SEGMENTS.some((s) => s.id === id)) throw notFound('Segment not found.');
  return pageOf(await loadCustomers({ ...query, segment: id }), query);
}
const topCustomers = async (query) => pageOf((await loadCustomers(query)).filter((c) => c.orders > 0), query);
const exportCustomers = async (query) => (await loadCustomers(query)).sort((a, b) => b.spent - a.spent).map(toCustomer);

async function behavior(query) {
  const period = readPeriod(query);
  const filters = { channel: query.channel };
  const [[basket], topCategories, topProducts] = await Promise.all([
    querySales(filters, period, `
      SELECT COALESCE((SELECT SUM(qty) FROM lines WHERE is_sale) / NULLIF(COUNT(*), 0), 0) AS items, COALESCE(AVG(total), 0) AS value FROM sales WHERE is_sale`),
    querySales(filters, period, 'SELECT category_name AS name, SUM(qty)::int AS units FROM lines WHERE is_sale GROUP BY 1 ORDER BY units DESC LIMIT 8'),
    querySales(filters, period, 'SELECT name, SUM(qty)::int AS units FROM lines WHERE is_sale GROUP BY 1 ORDER BY units DESC LIMIT 8'),
  ]);
  return { averageBasketSize: round1(basket.items), averageBasketValue: money(basket.value), topCategories, topProducts };
}

async function geography(query) {
  const places = new Map();
  for (const c of (await loadCustomers(query)).filter((x) => x.city || x.state)) {
    const key = `${c.state || ''}|${c.city || ''}`.toLowerCase();
    const place = places.get(key) || { state: c.state || '', city: c.city || '', customerCount: 0, orders: 0, revenue: 0 };
    places.set(key, { ...place, customerCount: place.customerCount + 1, orders: place.orders + c.orders, revenue: money(place.revenue + c.spent) });
  }
  return [...places.values()].sort((a, b) => b.revenue - a.revenue || b.customerCount - a.customerCount).slice(0, 50);
}

async function channels(query) {
  const rows = await querySales({ channel: query.channel }, readPeriod(query), `
    SELECT channel, SUM(orders)::int AS orders, SUM(revenue) AS revenue, COUNT(*) FILTER (WHERE customer_id IS NOT NULL)::int AS customers,
           COUNT(*) FILTER (WHERE customer_id IS NOT NULL AND orders > 1)::int AS repeat
    FROM (SELECT channel, customer_id, COUNT(*) AS orders, SUM(total - refunded) AS revenue FROM sales WHERE is_sale GROUP BY channel, customer_id) x
    GROUP BY channel ORDER BY revenue DESC`);
  return rows.map((r) => ({
    channel: r.channel, customersAcquired: r.customers, repeatCustomers: r.repeat, revenue: money(r.revenue), orders: r.orders, aov: money(r.revenue / r.orders),
  }));
}

/** Groups worth a message. Customers with items in their cart are counted from the saved carts. */
async function engagementAudiences(query) {
  const customers = await loadCustomers(query);
  const { rows } = await crmPool.query(`SELECT DISTINCT customer_id FROM "CustomerCartItem" WHERE "updatedAt" < NOW() - interval '1 day'`);
  const withCart = new Set(rows.map((r) => r.customer_id));
  const count = (test) => customers.filter(test).length;
  return [
    { key: 'ABANDONED_CART', label: 'Left items in the cart', count: count((c) => withCart.has(c.id)) },
    { key: 'NO_PURCHASE', label: 'Signed up, no purchase yet', count: count((c) => c.segment === 'PROSPECT') },
    { key: 'AT_RISK', label: 'No purchase for 60 days', count: count((c) => c.segment === 'AT_RISK') },
    { key: 'INACTIVE', label: 'No purchase for 120 days', count: count((c) => c.segment === 'INACTIVE') },
    { key: 'LOYALTY', label: 'Loyal and VIP customers', count: count((c) => ['LOYAL', 'VIP'].includes(c.segment)) },
  ];
}

module.exports = {
  loadCustomers, overview, acquisition, retention, cohorts, segments, segmentCustomers, topCustomers, exportCustomers, behavior, geography, channels, engagementAudiences,
};
