/**
 * Commission, read straight from the bills of the shared database. Nothing is copied, so a bill
 * that is edited, cancelled or returned counts correctly the next time somebody looks.
 *
 * + the lines of every completed bill. Held and cancelled bills are no sales.
 * - goods that came back, on the day they came back, at the rate of the original bill.
 * + goods given in exchange.
 *
 * A line belongs to the person who is named on it (sold_by_id), and otherwise to the salesperson of
 * the bill, who can still be changed after the sale.
 *
 * The rate of a line is the first of: the HR rate of its sub category, then what the CRM has on the
 * variant, the product, the sub category and the category, then the rate of the salesperson and
 * the default of the HR settings.
 */
const { crm, crmPool } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { PERSON, staffWhere, toPerson, findStaff, readBranch, branchOf } = require('../shared/access');
const { dayField, monthRange } = require('../shared/day');
const { getSettings } = require('../shared/settings');

const array = (value) => `jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END)`;
const num = (value) => `(CASE WHEN ${value} ~ '^-?[0-9]+([.][0-9]+)?$' THEN (${value})::numeric END)`;
const int = (value) => `(CASE WHEN ${value} ~ '^[0-9]{1,9}$' THEN (${value})::int END)`;
const isSale = `i.status NOT IN ('HOLD', 'CANCELLED')`;
const returnedTo = `"CrmMasterRecord" m JOIN "CrmInvoice" i ON i.id = ${int("m.data->>'invoice_id'")}`;

/** Who sold goods that came back. A person named on the line itself comes first. */
const lineSeller = (line) => `COALESCE(${int(`${line}->>'sold_by_id'`)}, i.salesman_id, ${int(`${line}->>'salesman_id'`)})`;
const SELLER = `COALESCE((SELECT ${lineSeller('o')} FROM ${array('i.items')} o WHERE COALESCE(o->>'variant_id', o->>'item_code') = COALESCE(e->>'variant_id', e->>'item_code') LIMIT 1), i.salesman_id)`;
const entry = ({ kind, reference = 'm.code', day, soldDay = day, seller, qty, amount, sign = '' }) =>
  `SELECT '${kind}' AS kind, i.id AS invoice_id, i.invoice_no, ${reference} AS reference, ${day} AS day, ${soldDay} AS sold_day, i.branch_id, i.branch_name, i.customer_name,
          ${seller} AS employee_id, ${int("e->>'variant_id'")} AS variant_id, e->>'product_name' AS product_name, ${sign}COALESCE(${qty}, 1) AS qty, ${sign}COALESCE(${amount}, 0) AS amount`;

/** $1 first day, $2 last day, $3 employee ids or null, $4 default rate */
const LINES = `
WITH entries AS (
  ${entry({ kind: 'SALE', reference: 'i.invoice_no', day: 'i.invoice_date', seller: lineSeller('e'), qty: num("e->>'qty'"), amount: `${num("e->>'net_amount'")}, ${num("e->>'total'")}` })}
  FROM "CrmInvoice" i CROSS JOIN LATERAL ${array('i.items')} e
  WHERE ${isSale} AND i.invoice_date BETWEEN $1 AND $2
  UNION ALL
  ${entry({ kind: 'EXCHANGE_RETURN', day: "m.data->>'exchange_date'", soldDay: 'i.invoice_date', seller: SELLER, qty: `${num("e->>'return_qty'")}, ${num("e->>'qty'")}`, amount: num("e->>'net_amount'"), sign: '-' })}
  FROM ${returnedTo} CROSS JOIN LATERAL ${array("m.data->'returned_items'")} e
  WHERE m.collection = 'exchanges' AND ${isSale} AND m.data->>'exchange_date' BETWEEN $1 AND $2
  UNION ALL
  ${entry({ kind: 'EXCHANGE_SALE', day: "m.data->>'exchange_date'", seller: 'i.salesman_id', qty: num("e->>'qty'"), amount: num("e->>'net_amount'") })}
  FROM ${returnedTo} CROSS JOIN LATERAL ${array("m.data->'exchange_items'")} e
  WHERE m.collection = 'exchanges' AND ${isSale} AND m.data->>'exchange_date' BETWEEN $1 AND $2
  UNION ALL
  ${entry({ kind: 'RETURN', day: "m.data->>'return_date'", soldDay: 'i.invoice_date', seller: SELLER, qty: `${num("e->>'accepted_qty'")}, ${num("e->>'return_qty'")}`, amount: num("e->>'net_amount'"), sign: '-' })}
  FROM ${returnedTo} CROSS JOIN LATERAL ${array("m.data->'returned_items'")} e
  WHERE m.collection = 'sale_returns' AND m.data->>'status' IN ('COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED') AND ${isSale} AND m.data->>'return_date' BETWEEN $1 AND $2
), lines AS (
  SELECT n.*, COALESCE(p.sub_category_id, 0) AS sub_category_id, COALESCE(NULLIF(p.sub_category_name, ''), 'Other') AS sub_category,
         COALESCE(h.type, 'PERCENT') AS rate_type,
         COALESCE(h.rate::numeric, NULLIF(v.commission_percent, 0)::numeric, NULLIF(p.commission_percent, 0)::numeric, NULLIF(${num("COALESCE(sc.data->>'commission', sc.data->>'commission_percent')")}, 0), NULLIF(${num("c.data->>'commission'")}, 0),
                  NULLIF(s."commissionPercentage", 0)::numeric, $4::numeric) AS rate
  FROM entries n
  JOIN "CrmEmployee" s ON s.id = n.employee_id
  LEFT JOIN "CrmVariant" v ON v.id = n.variant_id
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmMasterRecord" sc ON sc.id = p.sub_category_id AND sc.collection = 'sub-categories'
  LEFT JOIN "CrmMasterRecord" c ON c.id = p.category_id AND c.collection = 'categories'
  LEFT JOIN LATERAL (
    SELECT r.type, r.rate FROM "HrCommissionRate" r
    WHERE r.active AND r.sub_category_id = p.sub_category_id AND r.from_day <= n.sold_day AND (r.branch_id IS NULL OR r.branch_id = n.branch_id)
    ORDER BY (r.branch_id IS NOT NULL) DESC, r.from_day DESC, r.id DESC LIMIT 1
  ) h ON true
  WHERE $3::int[] IS NULL OR n.employee_id = ANY($3::int[])
), earned AS (
  SELECT *, ROUND(CASE WHEN rate_type = 'FIXED' THEN qty * rate ELSE amount * rate / 100 END, 2) AS commission FROM lines
)`;
const money = (sql) => `ROUND(COALESCE(${sql}, 0), 2)::float`;
const TOTALS = `${money('SUM(amount)')} AS sales, ${money('SUM(commission)')} AS commission, COALESCE(SUM(qty), 0)::float AS quantity, COUNT(DISTINCT invoice_id) FILTER (WHERE kind = 'SALE')::int AS bills,
  ${money("-SUM(commission) FILTER (WHERE kind IN ('RETURN', 'EXCHANGE_RETURN'))")} AS returned`;
const NOTHING = { sales: 0, commission: 0, quantity: 0, bills: 0, returned: 0 };

/** Compiling this long query would take ten times longer than running it, so that is switched off here. */
async function run(sql, { from, to, employeeIds = null }, extra = []) {
  const { payroll } = await getSettings();
  const client = await crmPool.connect();
  try {
    await client.query('BEGIN READ ONLY; SET LOCAL jit = off');
    const { rows } = await client.query(`${LINES} ${sql}`, [from, to, employeeIds, payroll.default_commission_percent, ...extra]);
    await client.query('COMMIT');
    client.release();
    return rows;
  } catch (err) {
    client.release(err);
    throw err;
  }
}

/** Map of employee id to what they sold and earned. */
async function totalsOf(period) {
  if (period.employeeIds && !period.employeeIds.length) return new Map();
  const rows = await run(`SELECT employee_id, ${TOTALS} FROM earned GROUP BY employee_id`, period);
  return new Map(rows.map(({ employee_id: id, ...row }) => [id, row]));
}

/** The commission page of one person. */
async function summaryOf(employeeId, { from, to }) {
  const period = { from, to, employeeIds: [employeeId] };
  const [[total], days, categories] = await Promise.all([
    run(`SELECT ${TOTALS} FROM earned`, period),
    run(`SELECT day, ${TOTALS} FROM earned GROUP BY day ORDER BY day`, period),
    run(`SELECT sub_category AS name, ${TOTALS} FROM earned GROUP BY sub_category ORDER BY SUM(commission) DESC LIMIT 20`, period),
  ]);
  return { from, to, total, days, categories };
}

async function billsOf(employeeId, { from, to }, query) {
  const paging = parsePage(query);
  const rows = await run(
    `SELECT invoice_id, MAX(invoice_no) AS invoice_no, reference, day, kind = 'SALE' AS is_sale, MAX(customer_name) AS customer_name, MAX(branch_name) AS branch_name,
            ${money('SUM(amount)')} AS sales, ${money('SUM(commission)')} AS commission, SUM(qty)::float AS quantity, COUNT(*) OVER()::int AS total
     FROM earned GROUP BY invoice_id, reference, day, kind = 'SALE' ORDER BY day DESC, invoice_id DESC, reference LIMIT $5 OFFSET $6`,
    { from, to, employeeIds: [employeeId] }, [paging.take, paging.skip]);
  return { items: rows.map(({ total, ...row }) => row), ...pageMeta(paging, rows[0]?.total || 0) };
}

async function billOf(employeeId, invoiceId) {
  const invoice = await crm.crmInvoice.findUnique({ where: { id: idOf(invoiceId, 'bill') }, select: { id: true, invoice_no: true, invoice_date: true, customer_name: true, branch_name: true, total_amount: true, status: true } });
  const lines = invoice
    ? await run(
        `SELECT kind, reference, day, product_name, sub_category, qty::float AS quantity, amount::float AS amount, rate_type, rate::float AS rate, commission::float AS commission
         FROM earned WHERE invoice_id = $5 ORDER BY day, kind DESC, product_name`,
        { from: invoice.invoice_date, to: '9999-12-31', employeeIds: [employeeId] }, [invoice.id])
    : [];
  // The same answer as for a bill that does not exist: other people's bills are not theirs to see.
  if (!lines.length) throw notFound('Bill not found');
  return { invoice, lines };
}

const GROUPS = {
  branch: { columns: `branch_id AS id, COALESCE(MAX(branch_name), 'No store') AS name`, by: 'branch_id' },
  sub_category: { columns: 'sub_category_id AS id, sub_category AS name', by: 'sub_category_id, sub_category' },
  day: { columns: 'day AS id, day AS name', by: 'day' },
};

/** The commission of every salesperson, or added up by store, sub category or day. */
async function report(user, query, { from, to }) {
  const group = String(query.group || 'employee');
  if (group !== 'employee' && !Object.hasOwn(GROUPS, group)) throw badRequest('Group by employee, branch, sub_category or day.');
  const people = await crm.crmEmployee.findMany({ where: staffWhere(user, query), select: PERSON });
  const period = { from, to, employeeIds: people.map((p) => p.id) };
  const [[totals], rows] = await Promise.all([
    run(`SELECT ${TOTALS} FROM earned`, period),
    group === 'employee' ? totalsOf(period) : run(`SELECT ${GROUPS[group].columns}, ${TOTALS} FROM earned GROUP BY ${GROUPS[group].by} ORDER BY ${group === 'day' ? 'day' : 'SUM(commission) DESC'}`, period),
  ]);
  if (group !== 'employee') {
    return { from, to, totals, items: rows, ...pageMeta({ page: 1, limit: Math.max(1, rows.length) }, rows.length) };
  }
  const all = people.filter((p) => rows.has(p.id)).map((p) => ({ employee: toPerson(p), ...rows.get(p.id) })).sort((a, b) => b.commission - a.commission || a.employee.id - b.employee.id);
  const paging = parsePage(query, 20, 500);
  return { from, to, totals, items: all.slice(paging.skip, paging.skip + paging.take), ...pageMeta(paging, all.length) };
}

// Rates -----------------------------------------------------------------------------------------

const RATE = {
  sub_category_id: f.int({ required: true, min: 1, message: 'Choose a sub category.' }), branch_id: f.int({ min: 1, nullable: true }), type: f.oneOf(['PERCENT', 'FIXED'], { default: 'PERCENT' }),
  rate: f.number({ required: true, min: 0, max: 100000 }), from_day: dayField({ required: true }),
};

/** The sub categories of the CRM, and any older one that is only on products. */
async function listSubCategories() {
  const { rows } = await crmPool.query(
    `SELECT id, name FROM "CrmMasterRecord" WHERE collection = 'sub-categories' AND active = 1
     UNION
     SELECT id, name FROM (SELECT DISTINCT ON (sub_category_id) sub_category_id AS id, sub_category_name AS name FROM "CrmProduct" WHERE sub_category_id > 0 AND sub_category_name <> '' ORDER BY sub_category_id, id DESC) used
     WHERE id NOT IN (SELECT id FROM "CrmMasterRecord" WHERE collection = 'sub-categories')
     ORDER BY name, id`);
  return rows;
}

async function listRates(user) {
  const own = branchOf(user);
  const [rates, subs, branches] = await Promise.all([
    crm.hrCommissionRate.findMany({ where: { active: true, ...(own ? { OR: [{ branch_id: null }, { branch_id: own }] } : {}) }, orderBy: [{ sub_category_id: 'asc' }, { from_day: 'desc' }, { id: 'desc' }] }),
    listSubCategories(),
    crm.crmBranch.findMany({ select: { id: true, name: true } }),
  ]);
  const subName = new Map(subs.map((s) => [s.id, s.name]));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  return { items: rates.map((r) => ({ ...r, sub_category: subName.get(r.sub_category_id) || `#${r.sub_category_id}`, branch_name: r.branch_id ? branchName.get(r.branch_id) : null })), sub_categories: subs };
}

async function addRate(user, body) {
  const input = parseFields(body, RATE);
  if (input.type === 'PERCENT' && input.rate > 100) throw badRequest('A percentage can be at most 100.');
  if (!(await listSubCategories()).some((s) => s.id === input.sub_category_id)) throw badRequest('This sub category does not exist.');
  if (!input.branch_id && branchOf(user)) throw badRequest('Choose your store for this rate.');
  input.branch_id = await readBranch(user, input.branch_id);
  if (await crm.hrCommissionRate.findFirst({ where: { sub_category_id: input.sub_category_id, branch_id: input.branch_id, from_day: input.from_day, active: true } })) throw conflict('There is already a rate from this day. Remove it first.');
  return crm.hrCommissionRate.create({ data: { ...input, created_by: user.name } });
}

async function removeRate(user, id) {
  const row = await crm.hrCommissionRate.findFirst({ where: { id: idOf(id), active: true } });
  if (!row || (branchOf(user) && row.branch_id !== branchOf(user))) throw notFound('Rate not found');
  return crm.hrCommissionRate.update({ where: { id: row.id }, data: { active: false } });
}

// Targets ---------------------------------------------------------------------------------------

const TARGET = {
  employee_id: f.int({ required: true, min: 1 }), month: f.int({ required: true, min: 1, max: 12 }), year: f.int({ required: true, min: 2000, max: 2100 }), target_amount: f.number({ required: true, min: 1, max: 1e10 }), bonus_amount: f.number({ min: 0, max: 1e8, default: 0 }),
};
const withProgress = (target, sold = NOTHING) => ({ ...target, achieved: sold.sales, percent: Math.round((sold.sales / target.target_amount) * 1000) / 10, reached: sold.sales >= target.target_amount });
const targetKey = ({ employee_id, year, month }) => ({ employee_id_year_month: { employee_id, year, month } });

async function listTargets(user, query, { year, month }) {
  const rows = await crm.hrCommissionTarget.findMany({ where: { year, month, employee: staffWhere(user, query) }, include: { employee: { select: PERSON } }, orderBy: { id: 'desc' } });
  const totals = await totalsOf({ ...monthRange(year, month), employeeIds: rows.map((r) => r.employee_id) });
  return rows.map(({ employee, ...row }) => ({ ...withProgress(row, totals.get(row.employee_id)), employee: toPerson(employee) }));
}
const assertUnpaid = async (key) => {
  if (await crm.hrPayslip.findUnique({ where: targetKey(key), select: { id: true } })) throw conflict('The payslip of this month is already approved.');
};
async function saveTarget(user, body) {
  const input = parseFields(body, TARGET);
  await findStaff(user, input.employee_id);
  await assertUnpaid(input);
  return crm.hrCommissionTarget.upsert({ where: targetKey(input), create: input, update: input });
}
async function deleteTarget(user, id) {
  const row = await crm.hrCommissionTarget.findFirst({ where: { id: idOf(id), employee: staffWhere(user) } });
  if (!row) throw notFound('Target not found');
  await assertUnpaid(row);
  return crm.hrCommissionTarget.delete({ where: { id: row.id } });
}
async function targetOf(employeeId, { year, month }, sold) {
  const row = await crm.hrCommissionTarget.findUnique({ where: targetKey({ employee_id: employeeId, year, month }) });
  return row && withProgress(row, sold);
}

module.exports = { NOTHING, totalsOf, summaryOf, billsOf, billOf, report, listRates, listSubCategories, addRate, removeRate, listTargets, saveTarget, deleteTarget, targetOf };
