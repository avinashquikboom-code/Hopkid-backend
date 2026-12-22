const bcrypt = require('bcryptjs');
const repo = require('./branch.repository');
const { validateBranchPayload } = require('./branch.validation');

const formatBranch = (row) => ({
  ...row,
  status: row.active === 1 ? 'ACTIVE' : 'INACTIVE',
});

const list = async (filters) => {
  const { items, total, cities } = await repo.listBranches(filters);
  const pagination = pageMeta(filters, total);
  return { items: items.map(format), pagination, filterOptions: { cities }, total, page: filters.page, pageSize: filters.limit, totalPages: pagination.totalPages };
};

const getById = async (id) => {
  const branch = await find(id);
  return { ...format(branch), dependencies: await repo.getBranchDependencies(branch) };
};

const create = async (body) => {
  const data = validateBranchPayload(body, { isUpdate: false });
  const duplicate = await repo.findByCode(data.code);
  if (duplicate) {
    const err = new Error(`Branch code "${data.code}" already exists`);
    err.statusCode = 409;
    throw err;
  }
  const created = await repo.createBranch(data);
  return formatBranch(created);
};

const update = async (id, body) => {
  const existing = await find(id);
  const data = validateBranchPayload(body, { isUpdate: true });
  await assertCodeFree(data.code, existing.id);
  return change(existing, data);
};

const toggleStatus = async (id, body = {}) => {
  const existing = await find(id);
  const { active = existing.active ? 0 : 1 } = validateBranchPayload({ active: body.active, status: body.status }, { isUpdate: true });
  return change(existing, { active });
};

/** Branches are only turned off, because bills, stock and staff refer to them. */
const deactivate = async (id) => {
  const existing = await find(id);
  return { ...(await change(existing, { active: 0 })), dependencies: await repo.getBranchDependencies(existing) };
};

module.exports = { list, stats: repo.getStats, getById, create, update, toggleStatus, deactivate };
