/** What the CRM lists have in common: the { items, total } answer and the flat shape of master records. */
const { crm } = require('../../../database');
const { findPage } = require('../../../common/http/pagination');
const { notFound } = require('../../../common/http/errors');

/** The CRM tables filter and sort in the browser, so they load long lists at once. */
const MAX_ROWS = 1000;

async function listItems(model, query, { map = (row) => row, defaultLimit = MAX_ROWS, ...args } = {}) {
  const { rows, meta } = await findPage(model, query, { orderBy: { id: 'desc' }, ...args, defaultLimit, maxLimit: MAX_ROWS });
  return { items: rows.map(map), ...meta, pageSize: meta.limit };
}

const contains = (value) => ({ contains: String(value).trim(), mode: 'insensitive' });
/** { OR: [...] } over the given columns, or {} when nothing is searched. */
const searchIn = (search, ...columns) => {
  const text = String(search ?? '').trim();
  return text ? { OR: columns.map((column) => ({ [column]: contains(text) })) } : {};
};

/** Master records keep their own fields in `data`. The panel reads them as one flat row. */
const flatten = ({ id, code, name, active, createdAt, data }) => ({ createdAt, ...(data || {}), id, code, name, active });

async function findOr404(model, where, name = 'Record') {
  const row = await model.findFirst({ where });
  if (!row) throw notFound(`${name} not found`);
  return row;
}
const findRecord = (collection, id, tx = crm) => findOr404(tx.crmMasterRecord, { id, collection });

module.exports = { listItems, searchIn, contains, flatten, findOr404, findRecord };
