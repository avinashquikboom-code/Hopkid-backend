const bcrypt = require('bcryptjs');
const repo = require('./branch.repository');
const { validateBranchPayload } = require('./branch.validation');

const formatBranch = (row) => {
  if (!row) return row;
  const { pos_password_hash: _hidden, ...safe } = row;
  return {
    ...safe,
    // Expose canonical camelCase aliases for Branch Master API consumers
    branchCode: row.code,
    branchName: row.name,
    branchType: row.type,
    companyName: row.company_name || null,
    isActive: row.active === 1,
    hasPosPassword: Boolean(_hidden),
    status: row.active === 1 ? 'ACTIVE' : 'INACTIVE',
  };
};

const pageMeta = (filters, total) => ({
  page: filters.page,
  limit: filters.limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / filters.limit)),
});

const findOrFail = async (id) => {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    const err = new Error('Invalid branch ID');
    err.statusCode = 400;
    throw err;
  }
  const branch = await repo.findById(numId);
  if (!branch) {
    const err = new Error('Branch not found');
    err.statusCode = 404;
    throw err;
  }
  return branch;
};

const list = async (filters) => {
  const { items, total, cities, states } = await repo.listBranches(filters);
  const pagination = pageMeta(filters, total);
  return {
    items: items.map(formatBranch),
    pagination,
    filterOptions: { cities, states },
    total,
    page: filters.page,
    pageSize: filters.limit,
    totalPages: pagination.totalPages,
  };
};

const getById = async (id) => {
  const branch = await findOrFail(id);
  return { ...formatBranch(branch), dependencies: await repo.getBranchDependencies(branch) };
};

const create = async (body) => {
  const data = validateBranchPayload(body, { isUpdate: false });
  const enablePos = Boolean(body?.pos_login_enabled ?? body?.enablePosLogin);
  const posPassword = body?.pos_password ?? body?.posPassword ?? '';
  if (enablePos && String(posPassword).length < 6) {
    const err = new Error('POS login password (min 6 characters) is required when POS Store Login is enabled');
    err.statusCode = 400;
    throw err;
  }
  const extra = enablePos
    ? { pos_login_enabled: true, pos_password_hash: await bcrypt.hash(String(posPassword), 10) }
    : {};
  const created = await repo.createBranch({ ...data, ...extra });
  return formatBranch(created);
};

const update = async (id, body) => {
  const existing = await findOrFail(id);
  const data = validateBranchPayload(body, { isUpdate: true });

  // Handle POS Store Login updates atomically inside the same update
  const hasPosToggle =
    body?.pos_login_enabled !== undefined || body?.enablePosLogin !== undefined;
  const rawPassword =
    body?.pos_password !== undefined
      ? String(body.pos_password)
      : body?.posPassword !== undefined
      ? String(body.posPassword)
      : '';

  if (hasPosToggle) {
    const enablePos = Boolean(body?.pos_login_enabled ?? body?.enablePosLogin);
    if (enablePos && !existing.pos_password_hash && rawPassword.length < 6) {
      const err = new Error(
        'POS login password (min 6 characters) is required when enabling POS Store Login'
      );
      err.statusCode = 400;
      throw err;
    }
    data.pos_login_enabled = enablePos;
    if (!enablePos) {
      data.pos_failed_attempts = 0;
      data.pos_locked_until = null;
    }
  }

  if (rawPassword) {
    if (rawPassword.length < 6) {
      const err = new Error('POS login password must be at least 6 characters');
      err.statusCode = 400;
      throw err;
    }
    data.pos_password_hash = await bcrypt.hash(rawPassword, 10);
    data.pos_failed_attempts = 0;
    data.pos_locked_until = null;
  }

  const updated = await repo.updateBranch(existing.id, data);

  // Revoke active POS store sessions if store login was disabled, store deactivated, or password changed
  if (
    updated.pos_login_enabled === false ||
    updated.active === 0 ||
    Boolean(rawPassword)
  ) {
    const { crmPool } = require('../../../database');
    await crmPool
      .query(
        `UPDATE "CrmSession" SET "revokedAt" = NOW() WHERE "deviceName" LIKE $1 AND "revokedAt" IS NULL`,
        [`POS Store:%:${existing.id}`]
      )
      .catch(() => {});
  }

  return { existing: formatBranch(existing), updated: formatBranch(updated) };
};

const toggleStatus = async (id, body = {}) => {
  const existing = await findOrFail(id);
  let nextActive = existing.active ? 0 : 1;
  if (body.active !== undefined) nextActive = Number(body.active) ? 1 : 0;
  else if (body.isActive !== undefined) nextActive = body.isActive ? 1 : 0;
  else if (body.status !== undefined) nextActive = String(body.status).toUpperCase() === 'INACTIVE' ? 0 : 1;
  const updated = await repo.updateBranch(existing.id, { active: nextActive });
  return { existing: formatBranch(existing), updated: formatBranch(updated) };
};

/** Branches are only turned off, because bills, stock and staff refer to them. */
const deactivate = async (id) => {
  const existing = await findOrFail(id);
  const updated = await repo.updateBranch(existing.id, { active: 0 });
  return {
    existing: formatBranch(existing),
    updated: formatBranch(updated),
    dependencies: await repo.getBranchDependencies(existing),
  };
};

module.exports = {
  list,
  stats: repo.getStats,
  nextCode: repo.previewNextBranchCode,
  listCompanies: repo.listCompanies,
  getById,
  create,
  update,
  toggleStatus,
  deactivate,
};
