const { crm, crmPool } = require('../../../database');
const { searchIn } = require('../shared/records');

const insensitive = (value) => ({ equals: value, mode: 'insensitive' });

const listBranches = async ({ search, type, city, active, sortBy, sortOrder, limit, offset }) => {
  const where = {
    ...(active === null ? {} : { active }),
    ...(type ? { type: insensitive(type) } : {}),
    ...(city ? { city: insensitive(city) } : {}),
    ...searchIn(search, 'name', 'code', 'city', 'phone', 'gstin'),
  };
  const [items, total, cities] = await Promise.all([
    crm.crmBranch.findMany({ where, orderBy: [{ is_default: 'desc' }, { [sortBy]: sortOrder.toLowerCase() }, { id: 'asc' }], take: limit, skip: offset }),
    crm.crmBranch.count({ where }),
    crm.crmBranch.findMany({ distinct: ['city'], select: { city: true }, orderBy: { city: 'asc' } }),
  ]);
  return { items, total, cities: cities.map((c) => c.city).filter((c) => c?.trim()) };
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

const findById = (id) => crm.crmBranch.findUnique({ where: { id } });
const findByCode = (code, excludeId = 0) => crm.crmBranch.findFirst({ where: { code: insensitive(code), id: { not: excludeId } } });

/** Only one branch is the default one. */
const save = (write, isDefault) =>
  crm.$transaction(async (tx) => {
    const branch = await write(tx);
    if (isDefault) await tx.crmBranch.updateMany({ where: { id: { not: branch.id } }, data: { is_default: 0 } });
    return branch;
  });
const createBranch = (data) => save((tx) => tx.crmBranch.create({ data }), data.is_default);
const updateBranch = (id, data) => save((tx) => tx.crmBranch.update({ where: { id }, data }), data.is_default);

const getBranchDependencies = async ({ id, name }) => {
  const here = { OR: [{ branch_id: id }, { branch_id: null, branch_name: name }] };
  const [users, invoices, variants, registers] = await Promise.all([
    crm.crmUser.count({ where: { branchId: id } }),
    crm.crmInvoice.count({ where: here }),
    crm.crmInventoryLevel.count({ where: { branch_id: id, on_hand: { gt: 0 } } }),
    crm.crmPosRegister.count({ where: here }),
  ]);
  return { users, invoices, variants, registers };
};

module.exports = { listBranches, getStats, findById, findByCode, createBranch, updateBranch, getBranchDependencies };
