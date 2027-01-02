/** CRM staff accounts and roles. */
const express = require('express');
const bcrypt = require('bcryptjs');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { SUPER_ADMIN, authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { MODULES, PERMISSION_TREE, toPermissionMap, toChildRightsMap } = require('./permissions');

const can = (action) => requireCrmPermission('user_management', action);
const WITH_NAMES = { role: { select: { name: true } }, branch: { select: { name: true } } };

const PROFILE_COLLECTION = 'user_profiles';

const toUser = (u, profile = null) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  role_id: u.roleId,
  role_name: u.role?.name ?? null,
  branch_id: u.branchId,
  branch_name: u.branch?.name ?? null,
  company_name: profile?.company_name || 'Hopkid Retail',
  mobile: profile?.mobile || '',
  alt_mobile: profile?.alt_mobile || '',
  gender: profile?.gender || 'Male',
  dob: profile?.dob || '',
  address: profile?.address || '',
  profile_image: profile?.profile_image || '',
  active: u.active,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});

async function loadProfilesMap(userIds) {
  if (!userIds.length) return new Map();
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: PROFILE_COLLECTION, code: { in: userIds.map(String) } },
  });
  const map = new Map();
  for (const r of rows) {
    map.set(Number(r.code), r.data || {});
  }
  return map;
}

async function saveUserProfile(userId, body = {}) {
  const code = String(userId);
  const existing = await crm.crmMasterRecord.findFirst({
    where: { collection: PROFILE_COLLECTION, code },
  });
  const prev = existing?.data && typeof existing.data === 'object' ? existing.data : {};
  const data = {
    company_name: body.company_name !== undefined ? String(body.company_name || '').trim() : (prev.company_name || 'Hopkid Retail'),
    mobile: body.mobile !== undefined ? String(body.mobile || '').trim() : (prev.mobile || ''),
    alt_mobile: body.alt_mobile !== undefined ? String(body.alt_mobile || '').trim() : (prev.alt_mobile || ''),
    gender: body.gender !== undefined ? String(body.gender || 'Male').trim() : (prev.gender || 'Male'),
    dob: body.dob !== undefined ? String(body.dob || '').trim() : (prev.dob || ''),
    address: body.address !== undefined ? String(body.address || '').trim() : (prev.address || ''),
    profile_image: body.profile_image !== undefined ? String(body.profile_image || '').trim() : (prev.profile_image || ''),
  };
  if (existing) {
    await crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data } });
  } else {
    await crm.crmMasterRecord.create({
      data: { collection: PROFILE_COLLECTION, code, name: `User #${userId}`, data, active: 1 },
    });
  }
  return data;
}

const audit = (req, action, entity, description) =>
  recordCrmAudit({ req, action, module: entity.username ? 'Users' : 'Roles', entityType: entity.username ? 'CrmUser' : 'CrmRole', entityId: entity.id, description });

// Users ---------------------------------------------------------------------------------------

const usersRouter = express.Router();
usersRouter.use(authenticateCrm);

const USER_FIELDS = {
  username: f.string({ required: true, max: 60 }),
  name: f.string({ required: true, max: 150 }),
  email: f.email({ required: true }),
  password: f.password({ required: true }),
  roleId: f.int({ required: true, min: 1, message: 'Choose a role for this user.' }),
  branchId: f.int({ min: 1, nullable: true }),
  active: f.bool(),
};

async function readUser(body, options) {
  const { password, active, ...input } = parseFields(
    // A blank password on the edit form means that it stays the same.
    { ...body, password: options?.partial ? body?.password || undefined : body?.password, roleId: body?.role_id ?? body?.roleId, branchId: body?.branch_id !== undefined ? body.branch_id : body?.branchId },
    USER_FIELDS,
    options
  );
  if (input.username) input.username = input.username.toLowerCase();
  if (input.roleId && !(await crm.crmRole.findUnique({ where: { id: input.roleId } }))) throw badRequest('This role does not exist.');
  if (input.branchId && !(await crm.crmBranch.findUnique({ where: { id: input.branchId } }))) throw badRequest('This branch does not exist.');
  return {
    ...input,
    ...(active === undefined ? {} : { active: active ? 1 : 0 }),
    ...(password ? { passwordHash: await bcrypt.hash(password, 10) } : {}),
  };
}

/** Only a Super Admin may give, change or remove Super Admin access. */
async function assertMayManage(req, target, nextRoleId) {
  if (req.crmUser.roleName === SUPER_ADMIN) return;
  const nextRole = nextRoleId ? await crm.crmRole.findUnique({ where: { id: nextRoleId } }) : null;
  if (target?.role.name === SUPER_ADMIN || nextRole?.name === SUPER_ADMIN) throw forbidden('Only a Super Admin can manage Super Admin accounts.');
}

async function assertNotLastAdmin(tx, target) {
  if (target.role.name !== SUPER_ADMIN || !target.active) return;
  const others = await tx.crmUser.count({ where: { id: { not: target.id }, active: 1, role: { name: SUPER_ADMIN } } });
  if (!others) throw conflict('This is the only active Super Admin, so the account must stay active.');
}

async function findUser(id) {
  const user = await crm.crmUser.findUnique({ where: { id }, include: WITH_NAMES });
  if (!user) throw notFound('User not found');
  return user;
}

const saveUser = (user, data) =>
  crmTransaction(async (tx) => {
    const losesAdmin = data.active === 0 || (data.roleId && data.roleId !== user.roleId);
    if (losesAdmin) await assertNotLastAdmin(tx, user);
    if (data.active === 0 || data.passwordHash) {
      await tx.crmSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    // Another address may be another person, so the Google account has to match again.
    const newEmail = data.email && data.email.toLowerCase() !== user.email.toLowerCase();
    return tx.crmUser.update({ where: { id: user.id }, data: { ...data, ...(newEmail ? { googleId: null } : {}) }, include: WITH_NAMES });
  });

usersRouter.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmUser.findMany({ include: WITH_NAMES, orderBy: { id: 'desc' } });
  const profiles = await loadProfilesMap(rows.map((u) => u.id));
  return res.json({ items: rows.map((u) => toUser(u, profiles.get(u.id))) });
}));

usersRouter.get('/:id', can('canView'), handle(async (req, res) => {
  const user = await findUser(idOf(req.params.id));
  const profiles = await loadProfilesMap([user.id]);
  return res.json({ item: toUser(user, profiles.get(user.id)) });
}));

usersRouter.post('/', can('canCreate'), handle(async (req, res) => {
  const data = await readUser(req.body);
  await assertMayManage(req, null, data.roleId);
  const user = await crm.crmUser.create({ data, include: WITH_NAMES });
  const profile = await saveUserProfile(user.id, req.body);
  await audit(req, 'CREATE', user, `Created CRM user ${user.username}`);
  return res.status(201).json({ item: toUser(user, profile) });
}));

usersRouter.put('/:id', can('canEdit'), handle(async (req, res) => {
  const user = await findUser(idOf(req.params.id));
  const { username, ...data } = await readUser(req.body, { partial: true });
  await assertMayManage(req, user, data.roleId);
  const saved = await saveUser(user, data);
  const profile = await saveUserProfile(saved.id, req.body);
  await audit(req, 'UPDATE', saved, `Updated CRM user ${saved.username}`);
  return res.json({ item: toUser(saved, profile) });
}));

usersRouter.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const user = await findUser(idOf(req.params.id));
  const active = req.body?.active === undefined ? !user.active : [true, 1, '1', 'true'].includes(req.body.active);
  if (user.id === req.crmUser.id && !active) throw badRequest('You cannot deactivate your own account.');
  await assertMayManage(req, user);
  const saved = await saveUser(user, { active: active ? 1 : 0 });
  await audit(req, 'UPDATE', saved, `${active ? 'Activated' : 'Deactivated'} CRM user ${saved.username}`);
  return res.json({ item: toUser(saved) });
}));

usersRouter.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const user = await findUser(idOf(req.params.id));
  if (user.id === req.crmUser.id) throw badRequest('You cannot delete your own account.');
  await assertMayManage(req, user);
  await crmTransaction(async (tx) => {
    await assertNotLastAdmin(tx, user);
    await tx.crmUser.delete({ where: { id: user.id } });
  });
  await audit(req, 'DELETE', user, `Deleted CRM user ${user.username}`);
  return res.json({ success: true });
}));

// Roles ---------------------------------------------------------------------------------------

const rolesRouter = express.Router();
rolesRouter.use(authenticateCrm);

/** Nobody can hand out access that they do not have themselves. */
function assertWithinOwnAccess(req, permissions) {
  if (req.crmUser.roleName === SUPER_ADMIN) return;
  const own = toPermissionMap(req.crmUser.permissions);
  const extra = Object.entries(permissions).some(([module, actions]) => Object.entries(actions).some(([action, on]) => on && !own[module]?.[action]));
  if (extra) throw forbidden('You can only give permissions that you have yourself.');
}

async function findRole(id) {
  const role = await crm.crmRole.findUnique({ where: { id } });
  if (!role) throw notFound('Role not found');
  return role;
}

async function presentRole(role) {
  const raw = role.permissions && typeof role.permissions === 'object' ? role.permissions : {};
  const meta = raw.__meta && typeof raw.__meta === 'object' ? raw.__meta : {};
  const permissions = toPermissionMap(raw);
  const rights = toChildRightsMap(meta.rights);
  const userCount = await crm.crmUser.count({ where: { roleId: role.id } });
  return {
    id: role.id,
    code: meta.code || `ROLE-${String(role.id).padStart(3, '0')}`,
    name: role.name,
    description: meta.description || '',
    is_default: Boolean(meta.isDefault),
    user_count: userCount,
    permissions,
    rights,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
  };
}

function buildRolePermissionsBlob(existingRaw, body, nextPermissions) {
  const prevMeta = existingRaw?.__meta && typeof existingRaw.__meta === 'object' ? existingRaw.__meta : {};
  const code = body.code !== undefined ? String(body.code || '').trim().toUpperCase() : prevMeta.code || '';
  const description = body.description !== undefined ? String(body.description || '').trim() : prevMeta.description || '';
  const isDefault = body.is_default !== undefined ? Boolean(body.is_default) : body.isDefault !== undefined ? Boolean(body.isDefault) : Boolean(prevMeta.isDefault);
  const rights = body.rights !== undefined ? toChildRightsMap(body.rights) : toChildRightsMap(prevMeta.rights);
  return {
    ...(nextPermissions || toPermissionMap(existingRaw)),
    __meta: { code, description, isDefault, rights },
  };
}

rolesRouter.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmRole.findMany({ orderBy: { id: 'asc' } });
  const items = await Promise.all(rows.map(presentRole));
  return res.json({ items, modules: MODULES, permissionTree: PERMISSION_TREE });
}));

rolesRouter.get('/:id', can('canView'), handle(async (req, res) => {
  const role = await findRole(idOf(req.params.id));
  return res.json({ item: await presentRole(role), modules: MODULES, permissionTree: PERMISSION_TREE });
}));

rolesRouter.post('/', can('canCreate'), handle(async (req, res) => {
  const { name } = parseFields(req.body, { name: f.string({ required: true, max: 80 }) });
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (code) {
    const existingAll = await crm.crmRole.findMany({ select: { id: true, permissions: true } });
    if (existingAll.some((r) => String(r.permissions?.__meta?.code || '').toUpperCase() === code)) {
      throw conflict(`Role Code "${code}" is already in use.`);
    }
  }
  const permissions = toPermissionMap(req.body?.permissions);
  assertWithinOwnAccess(req, permissions);
  const blob = buildRolePermissionsBlob({}, req.body || {}, permissions);
  const role = await crm.crmRole.create({ data: { name, permissions: blob } });
  await audit(req, 'CREATE', role, `Created CRM role ${role.name}`);
  return res.status(201).json({ item: await presentRole(role) });
}));

async function updateRole(req, res) {
  const role = await findRole(idOf(req.params.id));
  const { name } = parseFields(req.body, { name: f.string({ required: true, max: 80 }) }, { partial: true });
  // Access checks look for this role by its name.
  if (role.name === SUPER_ADMIN) throw badRequest('The Super Admin role always has full access and cannot be changed.');
  const code = req.body?.code !== undefined ? String(req.body.code || '').trim().toUpperCase() : undefined;
  if (code) {
    const existingAll = await crm.crmRole.findMany({ where: { id: { not: role.id } }, select: { id: true, permissions: true } });
    if (existingAll.some((r) => String(r.permissions?.__meta?.code || '').toUpperCase() === code)) {
      throw conflict(`Role Code "${code}" is already in use.`);
    }
  }
  const nextPermissions = req.body?.permissions === undefined ? undefined : toPermissionMap(req.body.permissions);
  if (nextPermissions) assertWithinOwnAccess(req, nextPermissions);
  const blob = buildRolePermissionsBlob(role.permissions, req.body || {}, nextPermissions);
  const saved = await crm.crmRole.update({
    where: { id: role.id },
    data: { ...(name ? { name } : {}), permissions: blob },
  });
  await audit(req, 'UPDATE', saved, `Updated CRM role ${saved.name}`);
  return res.json({ item: await presentRole(saved) });
}
rolesRouter.put('/:id', can('canEdit'), handle(updateRole));
rolesRouter.put('/:id/permissions', can('canEdit'), handle(updateRole));

rolesRouter.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const role = await findRole(idOf(req.params.id));
  if (role.name === SUPER_ADMIN) throw badRequest('The Super Admin role cannot be deleted.');
  if (await crm.crmUser.count({ where: { roleId: role.id } })) throw conflict('Move the users of this role to another role first.');
  await crm.crmRole.delete({ where: { id: role.id } });
  await audit(req, 'DELETE', role, `Deleted CRM role ${role.name}`);
  return res.json({ success: true });
}));

module.exports = { usersRouter, rolesRouter };
