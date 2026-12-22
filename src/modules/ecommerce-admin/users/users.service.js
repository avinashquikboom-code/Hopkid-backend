/** Accounts and roles of the ecommerce admin. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { main } = require('../../../database');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { sha256 } = require('../../../common/security/tokens');
const { WITH_ROLE, roleCode, permissionCodes } = require('../../auth/adminAuth.service');
const { SUPER_ADMIN } = require('../access/permissions.catalog');

const RESET_MINUTES = 60;
const INVITE_MINUTES = 7 * 24 * 60;
const NOT_DELETED = { deletedAt: null };

const toUser = (u) => ({
  id: String(u.id),
  fullName: u.fullName,
  email: u.email,
  phone: u.phone,
  department: u.department,
  designation: u.designation,
  avatarUrl: u.avatarUrl,
  role: { id: String(u.role.id), code: roleCode(u.role), name: u.role.name },
  isActive: u.isActive,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});

const toSession = (s, currentId) => ({
  id: s.id, deviceName: s.deviceName, ipAddress: s.ipAddress, userAgent: s.userAgent, isCurrent: s.id === currentId, createdAt: s.createdAt, expiresAt: s.expiresAt,
});
const activeSessions = (userId) => ({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });

const toActivity = (log) => ({ id: String(log.id), action: log.action, module: log.module, description: log.description, status: log.status, createdAt: log.createdAt });
const recentActivity = async (userId) =>
  (await main.ecomAuditLog.findMany({ where: { actorUserId: userId }, orderBy: { id: 'desc' }, take: 50 })).map(toActivity);

async function list(query) {
  const contains = { contains: String(query.search || ''), mode: 'insensitive' };
  const isActive = query.isActive ?? { ACTIVE: 'true', INACTIVE: 'false' }[query.status];
  const where = {
    ...NOT_DELETED,
    ...(isActive ? { isActive: String(isActive) === 'true' } : {}),
    ...(query.roleCode ? { role: { code: String(query.roleCode) } } : {}),
    ...(query.search ? { OR: [{ fullName: contains }, { email: contains }, { phone: contains }] } : {}),
  };
  const [{ rows, meta }, total, active] = await Promise.all([
    findPage(main.user, query, { where, include: WITH_ROLE, orderBy: { id: 'desc' } }),
    main.user.count({ where: NOT_DELETED }),
    main.user.count({ where: { ...NOT_DELETED, isActive: true } }),
  ]);
  return { data: rows.map(toUser), meta: { ...meta, stats: { total, active, inactive: total - active } } };
}

async function findUser(id) {
  const user = await main.user.findFirst({ where: { id, ...NOT_DELETED }, include: WITH_ROLE });
  if (!user) throw notFound('User not found.');
  return user;
}

async function get(id) {
  const user = await findUser(id);
  const [sessions, activity] = await Promise.all([main.ecomAdminSession.findMany(activeSessions(id)), recentActivity(id)]);
  return { ...toUser(user), sessions: sessions.map((s) => toSession(s)), effectivePermissions: permissionCodes(user.role), activity };
}

/** Only a Super Admin may create or change a Super Admin. */
function assertMayManage(actor, ...codes) {
  if (actor.role !== SUPER_ADMIN && codes.includes(SUPER_ADMIN)) throw forbidden('Only a Super Admin can manage Super Admin accounts.');
}

/** Otherwise nobody could manage users and roles any more. */
async function assertNotLastSuperAdmin(user) {
  if (roleCode(user.role) !== SUPER_ADMIN) return;
  const others = await main.user.findMany({ where: { id: { not: user.id }, isActive: true, ...NOT_DELETED }, include: WITH_ROLE });
  if (!others.some((u) => roleCode(u.role) === SUPER_ADMIN)) throw conflict('This is the only active Super Admin.');
}

const FIELDS = {
  fullName: f.string({ required: true, max: 150 }),
  email: f.email({ required: true }),
  phone: f.string({ max: 20, nullable: true }),
  department: f.string({ max: 100, nullable: true }),
  roleCode: f.string({ required: true, max: 60, message: 'Choose a role for this user.' }),
  isActive: f.bool(),
  password: f.password(),
};

async function findRoleByCode(code) {
  const role = (await main.role.findMany()).find((r) => roleCode(r) === code);
  if (!role) throw badRequest('This role does not exist.');
  return role;
}

async function assertEmailFree(email, exceptId) {
  if (email && (await main.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, id: { not: exceptId } } }))) {
    throw conflict('Another user already has this email address.', { code: 'DUPLICATE' });
  }
}

async function createToken(userId, minutes) {
  const token = crypto.randomBytes(32).toString('hex');
  await main.ecomPasswordReset.create({ data: { userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + minutes * 60000) } });
  return token;
}

/** Without a password the new user gets an invitation token to choose one. */
async function create(body, actor) {
  const { roleCode: code, password, ...input } = parseFields(body, FIELDS);
  assertMayManage(actor, code);
  await assertEmailFree(input.email, 0);
  const role = await findRoleByCode(code);
  const passwordHash = await bcrypt.hash(password || crypto.randomBytes(32).toString('hex'), 10);
  const user = await main.user.create({ data: { ...input, roleId: role.id, passwordHash }, include: WITH_ROLE });
  return { ...toUser(user), ...(password ? {} : { invitationToken: await createToken(user.id, INVITE_MINUTES) }) };
}

const revokeSessions = (userId, exceptId) =>
  main.ecomAdminSession.updateMany({ where: { userId, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) }, data: { revokedAt: new Date() } });

async function update(id, body, actor) {
  const user = await findUser(id);
  const { roleCode: code, password, ...data } = parseFields(body, FIELDS, { partial: true });
  assertMayManage(actor, roleCode(user.role), code);
  await assertEmailFree(data.email, id);
  if (code && code !== roleCode(user.role)) {
    await assertNotLastSuperAdmin(user);
    data.roleId = (await findRoleByCode(code)).id;
  }
  if (data.isActive === false && user.isActive) {
    if (id === actor.id) throw badRequest('You cannot deactivate your own account.');
    await assertNotLastSuperAdmin(user);
  }
  if (password) data.passwordHash = await bcrypt.hash(password, 10);
  const saved = await main.user.update({ where: { id }, data, include: WITH_ROLE });
  if (password || data.isActive === false) await revokeSessions(id);
  return toUser(saved);
}

const setStatus = (id, { isActive } = {}, actor) => update(id, { isActive: f.bool().convert(isActive) }, actor);

async function resetPassword(id, actor) {
  const user = await findUser(id);
  assertMayManage(actor, roleCode(user.role));
  return { resetToken: await createToken(id, RESET_MINUTES), expiresInMinutes: RESET_MINUTES };
}

async function endSessions(id, actor) {
  const user = await findUser(id);
  assertMayManage(actor, roleCode(user.role));
  const { count } = await revokeSessions(id);
  return { revokedCount: count };
}

// Roles ---------------------------------------------------------------------------------------

const ROLE_INCLUDE = { ...WITH_ROLE.role.include, _count: { select: { users: { where: NOT_DELETED } } } };
const toPermission = (p) => ({ ...p, id: String(p.id) });
const toRole = (r) => ({
  id: String(r.id), code: roleCode(r), name: r.name, description: r.description, isSystem: r.isSystem, permissions: r.permissions.map((p) => toPermission(p.permission)), _count: r._count,
});

const listRoles = async () => (await main.role.findMany({ include: ROLE_INCLUDE, orderBy: { id: 'asc' } })).map(toRole);
const listPermissions = async () => (await main.ecomPermission.findMany({ orderBy: [{ module: 'asc' }, { id: 'asc' }] })).map(toPermission);

async function findRole(id) {
  const role = await main.role.findUnique({ where: { id }, include: ROLE_INCLUDE });
  if (!role) throw notFound('Role not found.');
  return role;
}

const ROLE_FIELDS = { name: f.string({ required: true, max: 80 }), description: f.string({ max: 500, nullable: true }) };

/** Nobody can hand out a permission that they do not have. */
function assertOwnPermissions(actor, codes) {
  if (actor.role !== SUPER_ADMIN && codes.some((code) => !actor.permissions.includes(code))) throw forbidden('You can only give permissions that you have yourself.');
}

async function createRole(body, actor) {
  const { code, ...input } = parseFields(body, {
    ...ROLE_FIELDS, code: f.string({ required: true, max: 60, pattern: /^[A-Z][A-Z0-9_]*$/, message: 'Role codes can only have capital letters, numbers and _.' }),
  });
  // Codes that contain SUPER_ADMIN would be treated as the Super Admin role.
  if (code.includes(SUPER_ADMIN)) throw badRequest('This role code is reserved.');
  if (await main.role.findFirst({ where: { OR: [{ code }, { name: input.name }] } })) throw conflict('A role with this code or name already exists.', { code: 'DUPLICATE' });
  const source = body.duplicateFromRoleId ? await findRole(idOf(body.duplicateFromRoleId, 'role')) : null;
  assertOwnPermissions(actor, source ? permissionCodes(source) : []);
  return toRole(
    await main.role.create({
      data: { ...input, code, permissions: { create: (source?.permissions || []).map((p) => ({ permissionId: p.permissionId })) } }, include: ROLE_INCLUDE,
    })
  );
}

async function updateRole(id, body) {
  const role = await findRole(id);
  const data = parseFields(body, ROLE_FIELDS, { partial: true });
  // Roles without a code are recognised by name, so the code is fixed before the name changes.
  return toRole(await main.role.update({ where: { id }, data: { ...data, code: roleCode(role) }, include: ROLE_INCLUDE }));
}

async function deleteRole(id) {
  const role = await findRole(id);
  if (role.isSystem || roleCode(role) === SUPER_ADMIN) throw badRequest('Built-in roles cannot be deleted.');
  if (await main.user.count({ where: { roleId: id } })) throw conflict('Move the users of this role to another role first.');
  await main.role.delete({ where: { id } });
}

async function setPermissions(id, permissionIds, actor) {
  const role = await findRole(id);
  if (roleCode(role) === SUPER_ADMIN) throw badRequest('The Super Admin role always has every permission.');
  const ids = f.list().convert(permissionIds ?? [], 'permissionIds').map((p) => idOf(p, 'permission'));
  const permissions = await main.ecomPermission.findMany({ where: { id: { in: ids } } });
  const current = permissionCodes(role);
  assertOwnPermissions(actor, permissions.map((p) => p.code).filter((code) => !current.includes(code)));
  await main.$transaction([
    main.ecomRolePermission.deleteMany({ where: { roleId: id } }),
    main.ecomRolePermission.createMany({ data: permissions.map((p) => ({ roleId: id, permissionId: p.id })) }),
  ]);
  return toRole(await findRole(id));
}

module.exports = {
  toSession, activeSessions, toActivity, revokeSessions, assertEmailFree,
  list, get, create, update, setStatus, resetPassword, endSessions, listRoles, listPermissions, createRole, updateRole, deleteRole, setPermissions,
};
