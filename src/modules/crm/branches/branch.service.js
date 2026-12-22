const repo = require('./branch.repository');
const { validateBranchPayload } = require('./branch.validation');
const { conflict, notFound } = require('../../../common/http/errors');
const { pageMeta } = require('../../../common/http/pagination');
const { idOf } = require('../../../common/validators/fields');

const format = (branch) => ({ ...branch, status: branch.active === 1 ? 'ACTIVE' : 'INACTIVE' });

const find = async (id) => {
  const branch = await repo.findById(idOf(id, 'branch'));
  if (!branch) throw notFound('Branch not found');
  return branch;
};

const assertCodeFree = async (code, exceptId) => {
  if (code && (await repo.findByCode(code, exceptId))) throw conflict(`Branch code "${code}" already exists`, { code: 'DUPLICATE' });
};

const change = async (existing, data) => ({ existing: format(existing), updated: format(await repo.updateBranch(existing.id, data)) });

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
  const data = validateBranchPayload(body);
  await assertCodeFree(data.code);
  return format(await repo.createBranch(data));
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
