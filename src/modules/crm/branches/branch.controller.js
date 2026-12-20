const service = require('./branch.service');
const { parseListQuery } = require('./branch.validation');
const { recordCrmAudit } = require('../middleware/crmAuth');

const listBranches = async (req, res, next) => {
  try {
    const data = await service.list(parseListQuery(req.query));
    return res.json({ success: true, data, ...data });
  } catch (err) {
    return next(err);
  }
};

const getBranchStats = async (_req, res, next) => {
  try {
    const stats = await service.stats();
    return res.json({ success: true, data: stats, ...stats });
  } catch (err) {
    return next(err);
  }
};

const getBranchById = async (req, res, next) => {
  try {
    const item = await service.getById(req.params.id);
    return res.json({ success: true, data: item, item });
  } catch (err) {
    return next(err);
  }
};

const createBranch = async (req, res, next) => {
  try {
    const item = await service.create(req.body || {});
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'CREATE',
      module: 'Branches',
      entityType: 'CrmBranch',
      entityId: item.id,
      description: `Created branch ${item.name} (${item.code})`,
      newValues: { code: item.code, name: item.name, type: item.type, city: item.city, status: item.status },
      status: 'SUCCESS',
    });
    return res.status(201).json({ success: true, message: 'Branch created successfully', data: item, item });
  } catch (err) {
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'CREATE',
      module: 'Branches',
      entityType: 'CrmBranch',
      description: `Failed to create branch: ${err?.message || 'Unknown error'}`,
      status: 'FAILURE',
    });
    return next(err);
  }
};

const updateBranch = async (req, res, next) => {
  try {
    const { existing, updated } = await service.update(req.params.id, req.body || {});
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Branches',
      entityType: 'CrmBranch',
      entityId: updated.id,
      description: `Updated branch ${updated.name} (${updated.code})`,
      oldValues: { code: existing.code, name: existing.name, type: existing.type, city: existing.city, phone: existing.phone, gstin: existing.gstin, status: existing.status },
      newValues: { code: updated.code, name: updated.name, type: updated.type, city: updated.city, phone: updated.phone, gstin: updated.gstin, status: updated.status },
      status: 'SUCCESS',
    });
    return res.json({ success: true, message: 'Branch updated successfully', data: updated, item: updated });
  } catch (err) {
    return next(err);
  }
};

const updateBranchStatus = async (req, res, next) => {
  try {
    const { existing, updated } = await service.toggleStatus(req.params.id, req.body || {});
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'UPDATE',
      module: 'Branches',
      entityType: 'CrmBranch',
      entityId: updated.id,
      description: `${updated.active ? 'Activated' : 'Deactivated'} branch ${updated.name} (${updated.code})`,
      oldValues: { status: existing.status },
      newValues: { status: updated.status },
      status: 'SUCCESS',
    });
    return res.json({ success: true, data: updated, item: updated });
  } catch (err) {
    return next(err);
  }
};

const deleteBranch = async (req, res, next) => {
  try {
    const { existing, updated, dependencies } = await service.deactivateOrDelete(req.params.id);
    await recordCrmAudit({
      req,
      actor: req.crmUser,
      action: 'DELETE',
      module: 'Branches',
      entityType: 'CrmBranch',
      entityId: updated.id,
      description: `Deactivated branch ${updated.name} (${updated.code}) preserving historical records`,
      oldValues: { status: existing.status },
      newValues: { status: updated.status },
      metadata: { dependencies },
      status: 'SUCCESS',
    });
    return res.json({
      success: true,
      message: 'Branch deactivated safely (historical records preserved)',
      data: updated,
      item: updated,
      dependencies,
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  listBranches,
  getBranchStats,
  getBranchById,
  createBranch,
  updateBranch,
  updateBranchStatus,
  deleteBranch,
};
