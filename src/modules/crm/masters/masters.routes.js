const express = require('express');
const { crmPool } = require('../config/crmDatabase');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
router.use(authenticateCrm);

const flattenMaster = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  active: r.active,
  ...(r.data && typeof r.data === 'object' ? r.data : {}),
});

router.get('/branches', requireCrmPermission('masters', 'canView'), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const r = await crmPool.query(
      search
        ? `SELECT * FROM "CrmBranch" WHERE name ILIKE $1 OR code ILIKE $1 ORDER BY is_default DESC, id ASC`
        : `SELECT * FROM "CrmBranch" ORDER BY is_default DESC, id ASC`,
      search ? [`%${search}%`] : []
    );
    return res.json({ items: r.rows, total: r.rows.length, page: 1, pageSize: r.rows.length || 20, totalPages: 1 });
  } catch (err) {
    return next(err);
  }
});

router.post('/branches', requireCrmPermission('masters', 'canCreate'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const r = await crmPool.query(
      `INSERT INTO "CrmBranch" (code, name, type, phone, email, address, city, state, gstin, is_default, active, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, NOW(), NOW()) RETURNING *`,
      [String(b.code || `BR-${Date.now()}`).trim(), String(b.name || '').trim(), b.type || 'Retail Store', b.phone || null, b.email || null, b.address || null, b.city || null, b.state || null, b.gstin || null, Number(b.is_default || 0)]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: 'Masters', entityType: 'CrmBranch', entityId: r.rows[0].id, description: `Created branch ${r.rows[0].name}` });
    return res.status(201).json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.put('/branches/:id', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const r = await crmPool.query(
      `UPDATE "CrmBranch" SET code = COALESCE($1, code), name = COALESCE($2, name), type = COALESCE($3, type), phone = COALESCE($4, phone), email = COALESCE($5, email), address = COALESCE($6, address), city = COALESCE($7, city), state = COALESCE($8, state), gstin = COALESCE($9, gstin), "updatedAt" = NOW() WHERE id = $10 RETURNING *`,
      [b.code ?? null, b.name ?? null, b.type ?? null, b.phone ?? null, b.email ?? null, b.address ?? null, b.city ?? null, b.state ?? null, b.gstin ?? null, id]
    );
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.patch('/branches/:id/status', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const cur = await crmPool.query(`SELECT * FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'Branch not found' });
    const nextActive = req.body?.active !== undefined ? Number(req.body.active) : cur.rows[0].active ? 0 : 1;
    const r = await crmPool.query(`UPDATE "CrmBranch" SET active = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`, [nextActive, id]);
    return res.json({ item: r.rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/:collection', requireCrmPermission('masters', 'canView'), async (req, res, next) => {
  try {
    const collection = req.params.collection;
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 20)));
    const offset = (page - 1) * pageSize;
    const search = String(req.query.search || '').trim();
    const params = [collection];
    const where = [`collection = $1`];
    if (req.query.active === '1' || req.query.active === '0') { params.push(Number(req.query.active)); where.push(`active = $${params.length}`); }
    if (search) { params.push(`%${search}%`); where.push(`(name ILIKE $${params.length} OR COALESCE(code, '') ILIKE $${params.length})`); }
    const wSql = where.join(' AND ');
    const [cRes, lRes] = await Promise.all([
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmMasterRecord" WHERE ${wSql}`, params),
      crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE ${wSql} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}`, params),
    ]);
    const total = cRes.rows[0].c;
    return res.json({ items: lRes.rows.map(flattenMaster), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
  } catch (err) {
    return next(err);
  }
});

router.post('/:collection', requireCrmPermission('masters', 'canCreate'), async (req, res, next) => {
  try {
    const collection = req.params.collection;
    const { name, code, ...rest } = req.body || {};
    const r = await crmPool.query(
      `INSERT INTO "CrmMasterRecord" (collection, code, name, data, active, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4::jsonb, 1, NOW(), NOW()) RETURNING *`,
      [collection, code ? String(code).trim() : null, String(name || code || 'Untitled').trim(), JSON.stringify(rest)]
    );
    await recordCrmAudit({ req, actor: req.crmUser, action: 'CREATE', module: `Masters:${collection}`, entityType: 'CrmMasterRecord', entityId: r.rows[0].id, description: `Created ${collection} record ${r.rows[0].name}` });
    return res.status(201).json({ item: flattenMaster(r.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.put('/:collection/:id', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const cur = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE id = $1 LIMIT 1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'Record not found' });
    const { name, code, active, ...rest } = req.body || {};
    const mergedData = { ...(cur.rows[0].data || {}), ...rest };
    const r = await crmPool.query(
      `UPDATE "CrmMasterRecord" SET name = COALESCE($1, name), code = COALESCE($2, code), active = COALESCE($3, active), data = $4::jsonb, "updatedAt" = NOW() WHERE id = $5 RETURNING *`,
      [name !== undefined ? String(name).trim() : null, code !== undefined ? String(code).trim() : null, active !== undefined ? Number(active) : null, JSON.stringify(mergedData), id]
    );
    return res.json({ item: flattenMaster(r.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.patch('/:collection/:id/status', requireCrmPermission('masters', 'canEdit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const cur = await crmPool.query(`SELECT * FROM "CrmMasterRecord" WHERE id = $1 LIMIT 1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'Record not found' });
    const nextActive = req.body?.active !== undefined ? Number(req.body.active) : cur.rows[0].active ? 0 : 1;
    const r = await crmPool.query(`UPDATE "CrmMasterRecord" SET active = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`, [nextActive, id]);
    return res.json({ item: flattenMaster(r.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:collection/:id', requireCrmPermission('masters', 'canDelete'), async (req, res, next) => {
  try {
    await crmPool.query(`DELETE FROM "CrmMasterRecord" WHERE id = $1`, [Number(req.params.id)]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
