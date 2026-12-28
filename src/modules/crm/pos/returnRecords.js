/**
 * Reads the returns and exchanges of the till, which are master records of the collections
 * 'sale_returns' and 'exchanges'. There are thousands of them, so the database picks the rows.
 * The conditions are written exactly like the indexes of migration 0013, which only then help.
 */
const { crm } = require('../../../database');
const { parsePage, pageMeta } = require('../../../common/http/pagination');
const { flatten } = require('../shared/records');

const COLLECTIONS = `collection IN ('sale_returns', 'exchanges')`;

/** Map of invoice id to the returns and exchanges of that bill, oldest first. */
async function returnsOfInvoices(tx, invoices) {
  const found = new Map(invoices.map((invoice) => [invoice.id, []]));
  if (!invoices.length) return found;
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const byNo = new Map(invoices.filter((invoice) => invoice.invoice_no).map((invoice) => [String(invoice.invoice_no).toUpperCase(), invoice]));
  // Two index scans. One condition with OR would read the whole collection.
  const rows = await tx.$queryRawUnsafe(
    `SELECT id, collection, data FROM "CrmMasterRecord" WHERE ${COLLECTIONS} AND data->>'invoice_id' = ANY($1::text[])
     UNION ALL
     SELECT id, collection, data FROM "CrmMasterRecord" WHERE ${COLLECTIONS} AND upper(data->>'invoice_no') = ANY($2::text[]) AND (data->>'invoice_id' = ANY($1::text[])) IS NOT TRUE
     ORDER BY id`,
    [...byId.keys()].map(String),
    [...byNo.keys()]
  );
  for (const row of rows) {
    const matches = new Set([byId.get(Number(row.data.invoice_id)), byNo.get(String(row.data.invoice_no || '').toUpperCase())]);
    for (const invoice of matches) if (invoice) found.get(invoice.id).push(row);
  }
  return found;
}

/** The record that was saved with this idempotency key, or null. */
async function findByKey(collection, key) {
  const [row] = await crm.$queryRawUnsafe(
    `SELECT id FROM "CrmMasterRecord" WHERE ${COLLECTIONS} AND data->>'idempotency_key' = $1 AND collection = $2 ORDER BY id LIMIT 1`,
    key,
    collection
  );
  return row ? crm.crmMasterRecord.findUnique({ where: { id: row.id } }) : null;
}

/**
 * One page of a collection, newest first. `dayField` is what fromDate and toDate look at, and
 * `searchFields` are searched as one text.
 */
async function listRecords(collection, query, { branchId, dayField, searchFields }) {
  const paging = parsePage(query);
  const params = [collection];
  const where = ['collection = $1'];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  const text = (field) => `COALESCE(data->>'${field}', '')`;
  const status = String(query.status || '').trim().toUpperCase();
  const search = String(query.search || '').trim().toLowerCase();
  const fromDate = String(query.fromDate || '').trim();
  const toDate = String(query.toDate || '').trim();
  if (branchId > 0) add(`data->>'branch_id' = ?`, String(branchId));
  if (status && status !== 'ALL') add(`(upper(${text('status')}) = ? OR upper(${text('refund_status')}) = ?)`, status);
  if (fromDate) add(`${text(dayField)} COLLATE "C" >= ?`, fromDate);
  if (toDate) add(`${text(dayField)} COLLATE "C" <= ?`, toDate);
  if (search) add(`strpos(lower(concat_ws(' ', ${searchFields.map(text).join(', ')})), ?) > 0`, search);
  const from = `FROM "CrmMasterRecord" WHERE ${where.join(' AND ')}`;
  const [rows, [{ total }]] = await Promise.all([
    crm.$queryRawUnsafe(`SELECT id, code, name, active, "createdAt", data ${from} ORDER BY id DESC LIMIT ${paging.take} OFFSET ${paging.skip}`, ...params),
    crm.$queryRawUnsafe(`SELECT COUNT(*)::int AS total ${from}`, ...params),
  ]);
  return { items: rows.map(flatten), pagination: pageMeta(paging, total), total };
}

module.exports = { returnsOfInvoices, findByKey, listRecords };
