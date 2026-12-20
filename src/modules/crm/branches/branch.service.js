const repo = require('./branch.repository');
const { validateBranchPayload } = require('./branch.validation');

const formatBranch = (row) => ({
  ...row,
  status: row.active === 1 ? 'ACTIVE' : 'INACTIVE',
});

const list = async (filters) => {
  const { items, total, cities } = await repo.listBranches(filters);
  return {
    items: items.map(formatBranch),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit)),
    },
    filterOptions: { cities },
    total,
    page: filters.page,
    pageSize: filters.limit,
    totalPages: Math.max(1, Math.ceil(total / filters.limit)),
  };
};

const stats = async () => repo.getStats();

const getById = async (id) => {
  const branch = await repo.findById(id);
  if (!branch) {
    const err = new Error('Branch not found');
    err.statusCode = 404;
    throw err;
  }
  const dependencies = await repo.getBranchDependencies(branch);
  return { ...formatBranch(branch), dependencies };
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
  const existing = await repo.findById(id);
  if (!existing) {
    const err = new Error('Branch not found');
    err.statusCode = 404;
    throw err;
  }
  const data = validateBranchPayload(body, { isUpdate: true });
  if (data.code) {
    const duplicate = await repo.findByCode(data.code, id);
    if (duplicate) {
      const err = new Error(`Branch code "${data.code}" already exists`);
      err.statusCode = 409;
      throw err;
    }
  }
  const updated = await repo.updateBranch(id, data);
  return { existing: formatBranch(existing), updated: formatBranch(updated) };
};

const toggleStatus = async (id, body = {}) => {
  const existing = await repo.findById(id);
  if (!existing) {
    const err = new Error('Branch not found');
    err.statusCode = 404;
    throw err;
  }
  let nextActive = existing.active ? 0 : 1;
  if (body.active !== undefined) nextActive = Number(body.active) ? 1 : 0;
  else if (body.status !== undefined) {
    nextActive = String(body.status).toUpperCase() === 'INACTIVE' ? 0 : 1;
  }
  const updated = await repo.updateBranch(id, { active: nextActive });
  return { existing: formatBranch(existing), updated: formatBranch(updated) };
};

const deactivateOrDelete = async (id) => {
  const existing = await repo.findById(id);
  if (!existing) {
    const err = new Error('Branch not found');
    err.statusCode = 404;
    throw err;
  }
  // Always soft-deactivate to preserve historical invoices, inventory, and user references
  const dependencies = await repo.getBranchDependencies(existing);
  const updated = await repo.updateBranch(id, { active: 0 });
  return { existing: formatBranch(existing), updated: formatBranch(updated), dependencies };
};

module.exports = {
  list,
  stats,
  getById,
  create,
  update,
  toggleStatus,
  deactivateOrDelete,
};
