/** The five routes every list of master records has. Used by Masters and by the lists with their own path. */
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { f, idOf, isBlank } = require('../../../common/validators/fields');
const taxonomy = require('../../catalog/taxonomy.service');
const { requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, flatten, findRecord } = require('../shared/records');

/** Lists that the online store shows as well. Their own service also keeps the products in step. */
const TAXONOMY = ['categories', 'brands', 'sizes', 'colors'];
const NOT_DATA = ['id', 'createdAt', 'updatedAt', 'collection', 'data'];

function readBody(body, { partial } = {}) {
  const { name, code, active, ...rest } = body && typeof body === 'object' ? body : {};
  if (isBlank(name) && isBlank(code) && !partial) throw badRequest('Name is required.');
  if (name !== undefined && isBlank(name) && partial) throw badRequest('Name is required.');
  const text = f.string({ max: 300 });
  const data = Object.fromEntries(Object.entries(rest).filter(([key]) => !NOT_DATA.includes(key)));
  if (JSON.stringify(data).length > 20000) throw badRequest('This record is too long.');
  return {
    name: isBlank(name) ? (partial ? undefined : text.convert(code, 'code')) : text.convert(name, 'name'),
    code: code === undefined ? undefined : isBlank(code) ? null : text.convert(code, 'code'),
    active: active === undefined ? undefined : Number(f.bool().convert(active)),
    data,
  };
}

async function create(collection, body) {
  const { data, ...columns } = readBody(body);
  if (TAXONOMY.includes(collection)) {
    const { id } = await taxonomy.create(collection, { ...columns, ...data });
    return findRecord(collection, Number(id));
  }
  return crm.crmMasterRecord.create({ data: { collection, ...columns, data } });
}

async function update(collection, id, body) {
  const row = await findRecord(collection, id);
  const { data, ...columns } = readBody(body, { partial: true });
  if (TAXONOMY.includes(collection)) {
    await taxonomy.update(collection, id, { ...columns, ...data });
    return findRecord(collection, id);
  }
  return crm.crmMasterRecord.update({ where: { id }, data: { ...columns, data: { ...(row.data || {}), ...data } } });
}

async function remove(collection, id) {
  const row = await findRecord(collection, id);
  if (TAXONOMY.includes(collection)) await taxonomy.remove(collection, id);
  else await crm.crmMasterRecord.delete({ where: { id } });
  return row;
}

/**
 * Adds the routes to a router at `path`. `collectionOf(req)` names the list, and `defaults(req)`
 * adds fields to new records.
 */
function addMasterRoutes(router, path, { collectionOf, permission, defaultLimit, defaults = () => ({}) }) {
  const can = (action) => requireCrmPermission(permission, action);
  const audit = (req, action, row) =>
    recordCrmAudit({
      req, action, module: `Masters:${row.collection}`, entityType: 'CrmMasterRecord', entityId: row.id, description: `${action[0]}${action.slice(1).toLowerCase()}d ${row.collection} record ${row.name}`,
    });
  const changed = (action, status, work) => handle(async (req, res) => {
    const row = await work(req);
    await audit(req, action, row);
    return res.status(status).json({ item: flatten(row) });
  });

  router.get(`${path}/export`, can('canView'), handle(async (req, res) => {
    const col = collectionOf(req);
    const where = { collection: col, ...searchIn(req.query.search, 'name', 'code') };
    if (['0', '1'].includes(req.query.active)) where.active = Number(req.query.active);
    const rows = await crm.crmMasterRecord.findMany({ where, orderBy: { name: 'asc' } });
    const csvCell = (val) => {
      const s = val === null || val === undefined ? '' : String(val);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['ID', 'Code', 'Name', 'Is Active', 'Created At'];
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([r.id, r.code || '', r.name, r.active === 1 ? 'Yes' : 'No', r.createdAt ? new Date(r.createdAt).toLocaleDateString('en-IN') : ''].map(csvCell).join(','));
    }
    await recordCrmAudit({
      req, action: 'EXPORT', module: `Masters:${col}`, entityType: 'CrmMasterRecord',
      description: `Exported ${rows.length} ${col} record(s) to Excel/CSV`,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hopkid-${col}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send(`\uFEFF${lines.join('\r\n')}`);
  }));

  router.get(`${path}/:id`, can('canView'), handle(async (req, res) => {
    const row = await findRecord(collectionOf(req), idOf(req.params.id));
    return res.json({ item: flatten(row) });
  }));
  router.get(path || '/', can('canView'), handle(async (req, res) => {
    const where = { collection: collectionOf(req), ...searchIn(req.query.search, 'name', 'code') };
    if (['0', '1'].includes(req.query.active)) where.active = Number(req.query.active);
    return res.json(await listItems(crm.crmMasterRecord, req.query, { where, map: flatten, defaultLimit }));
  }));
  router.post(path || '/', can('canCreate'), changed('CREATE', 201, (req) => create(collectionOf(req, true), { ...defaults(req), ...req.body })));
  router.put(`${path}/:id`, can('canEdit'), changed('UPDATE', 200, (req) => update(collectionOf(req, true), idOf(req.params.id), req.body)));
  router.patch(`${path}/:id/status`, can('canEdit'), changed('UPDATE', 200, async (req) => {
    const row = await findRecord(collectionOf(req, true), idOf(req.params.id));
    const active = req.body?.active === undefined ? 1 - row.active : Number(f.bool().convert(req.body.active));
    return crm.crmMasterRecord.update({ where: { id: row.id }, data: { active } });
  }));
  router.delete(`${path}/:id`, can('canDelete'), handle(async (req, res) => {
    await audit(req, 'DELETE', await remove(collectionOf(req, true), idOf(req.params.id)));
    return res.json({ ok: true });
  }));
}

module.exports = { addMasterRoutes };
