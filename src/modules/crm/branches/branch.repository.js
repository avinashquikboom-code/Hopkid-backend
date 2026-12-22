const { crm, crmPool } = require('../../../database');
const { searchIn } = require('../shared/records');

const insensitive = (value) => ({ equals: value, mode: 'insensitive' });

const listBranches = async ({ search, type, city, active, sortBy, sortOrder, limit, offset }) => {
  const params = [];
  const clauses = ['1=1'];
  if (active === 0 || active === 1) {
    params.push(active);
    clauses.push(`active = $${params.length}`);
  }
  if (type) {
    params.push(type);
    clauses.push(`LOWER(type) = LOWER($${params.length})`);
  }
  if (city) {
    params.push(city);
    clauses.push(`LOWER(COALESCE(city, '')) = LOWER($${params.length})`);
  }
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(`(name ILIKE ${p} OR code ILIKE ${p} OR COALESCE(city, '') ILIKE ${p} OR COALESCE(phone, '') ILIKE ${p} OR COALESCE(gstin, '') ILIKE ${p})`);
  }
  const whereSql = clauses.join(' AND ');
  const allowedSort = new Set(['name', 'code', 'type', 'city', 'active', 'createdAt', 'updatedAt']);
  const safeSortCol = allowedSort.has(sortBy) ? `"${sortBy}"` : '"createdAt"';
  const safeSortDir = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const [rowsRes, countRes, citiesRes] = await Promise.all([
    crmPool.query(
      `SELECT * FROM "CrmBranch" WHERE ${whereSql} ORDER BY is_default DESC, ${safeSortCol} ${safeSortDir}, id ASC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
      params
    ),
    crmPool.query(`SELECT COUNT(*)::int AS total FROM "CrmBranch" WHERE ${whereSql}`, params),
    crmPool.query(`SELECT DISTINCT city FROM "CrmBranch" WHERE city IS NOT NULL AND TRIM(city) <> '' ORDER BY city ASC`),
  ]);

  return {
    items: rowsRes.rows,
    total: Number(countRes.rows[0]?.total || 0),
    cities: citiesRes.rows.map((c) => c.city),
  };
};

const getStats = async () => {
  const { rows } = await crmPool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE active = 1)::int AS active,
           COUNT(*) FILTER (WHERE active = 0)::int AS inactive,
           COUNT(*) FILTER (WHERE LOWER(type) = 'retail store')::int AS "retailStores",
           COUNT(*) FILTER (WHERE LOWER(type) = 'warehouse')::int AS warehouses
    FROM "CrmBranch"`);
  return rows[0];
};

const findById = async (id) => {
  const res = await crmPool.query(`SELECT * FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [Number(id)]);
  return res.rows[0] || null;
};

const findByCode = async (code, excludeId = null) => {
  const res = excludeId
    ? await crmPool.query(`SELECT id FROM "CrmBranch" WHERE UPPER(code) = UPPER($1) AND id <> $2 LIMIT 1`, [code, Number(excludeId)])
    : await crmPool.query(`SELECT id FROM "CrmBranch" WHERE UPPER(code) = UPPER($1) LIMIT 1`, [code]);
  return res.rows[0] || null;
};

const createBranch = async (data) => {
  const res = await crmPool.query(
    `
      INSERT INTO "CrmBranch" (
        code, name, type, phone, email, address, city, state, gstin, is_default, active,
        pos_login_enabled, pos_password_hash, "createdAt", "updatedAt"
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
      RETURNING *
    `,
    [
      data.code,
      data.name,
      data.type || 'Retail Store',
      data.phone ?? null,
      data.email ?? null,
      data.address ?? null,
      data.city ?? null,
      data.state ?? null,
      data.gstin ?? null,
      data.is_default ?? 0,
      data.active ?? 1,
      Boolean(data.pos_login_enabled),
      data.pos_password_hash ?? null,
    ]
  );
  return res.rows[0];
};

const updateBranch = async (id, data) => {
  const fields = [];
  const params = [];
  const allowed = [
    'code', 'name', 'type', 'phone', 'email', 'address', 'city', 'state', 'gstin',
    'is_default', 'active', 'pos_login_enabled', 'pos_password_hash', 'pos_failed_attempts', 'pos_locked_until',
  ];
  for (const key of allowed) {
    if (data[key] !== undefined) {
      params.push(data[key]);
      fields.push(`${key} = $${params.length}`);
    }
  }
  if (fields.length === 0) return findById(id);

  params.push(Number(id));
  const res = await crmPool.query(
    `UPDATE "CrmBranch" SET ${fields.join(', ')}, "updatedAt" = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  return res.rows[0] || null;
};

const getBranchDependencies = async (branch) => {
  const [usersRes, invRes, varRes, regRes] = await Promise.all([
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmUser" WHERE "branchId" = $1`, [branch.id]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmInvoice" WHERE branch_name = $1`, [branch.name]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmVariant" WHERE branch_name = $1`, [branch.name]),
    crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmPosRegister" WHERE branch_name = $1`, [branch.name]),
  ]);
  return {
    users: usersRes.rows[0]?.c || 0,
    invoices: invRes.rows[0]?.c || 0,
    variants: varRes.rows[0]?.c || 0,
    registers: regRes.rows[0]?.c || 0,
  };
};

module.exports = { listBranches, getStats, findById, findByCode, createBranch, updateBranch, getBranchDependencies };
