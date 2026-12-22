/** The signed-in admin's own account. Every admin can use these, whatever their role. */
const express = require('express');
const bcrypt = require('bcryptjs');
const { main } = require('../../../database');
const { ok, okPage, handle } = require('../../../common/http/respond');
const { badRequest, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { singleImage, saveImage } = require('../../../common/http/upload');
const { f, parseFields } = require('../../../common/validators/fields');
const { auditChanges } = require('../audit/audit.service');
const { toSession, activeSessions, toActivity, revokeSessions } = require('../users/users.service');

const router = express.Router();
router.use(auditChanges('Profile', { logBody: false }));

const text = (max) => f.string({ max, nullable: true });
const FIELDS = {
  fullName: f.string({ required: true, max: 150 }), phone: text(20), designation: text(100), department: text(100), preferredLanguage: text(20), timeZone: text(60),
};

const toProfile = (user, admin) => ({
  id: String(user.id),
  fullName: user.fullName,
  email: user.email,
  phone: user.phone,
  designation: user.designation,
  department: user.department,
  preferredLanguage: user.preferredLanguage,
  timeZone: user.timeZone,
  avatarUrl: user.avatarUrl,
  isActive: user.isActive,
  role: { code: admin.role, name: user.role.name },
  permissions: admin.permissions,
  lastLoginAt: user.lastLoginAt,
  createdAt: user.createdAt,
});

const load = (id) => main.user.findUnique({ where: { id }, include: { role: true } });
const save = (id, data) => main.user.update({ where: { id }, data, include: { role: true } });

router.get('/', handle(async (req, res) => ok(res, toProfile(await load(req.admin.id), req.admin))));
router.get('/permissions', handle(async (req, res) => ok(res, { role: req.admin.role, permissions: req.admin.permissions })));
router.patch('/profile', handle(async (req, res) => ok(res, toProfile(await save(req.admin.id, parseFields(req.body, FIELDS, { partial: true })), req.admin))));
router.post('/avatar', singleImage, handle(async (req, res) => {
  const { url } = await saveImage(req);
  return ok(res, { ...toProfile(await save(req.admin.id, { avatarUrl: url }), req.admin), url });
}));

router.patch('/password', handle(async (req, res) => {
  const input = parseFields(req.body, { currentPassword: f.password({ required: true, min: 1 }), newPassword: f.password({ required: true }), revokeOtherSessions: f.bool() });
  const user = await load(req.admin.id);
  if (!(await bcrypt.compare(input.currentPassword, user.passwordHash))) throw badRequest('The current password is not correct.');
  await save(user.id, { passwordHash: await bcrypt.hash(input.newPassword, 10) });
  if (input.revokeOtherSessions) await revokeSessions(user.id, req.admin.sessionId);
  return ok(res, null, { message: 'Password changed' });
}));

router.get('/sessions', handle(async (req, res) =>
  ok(res, (await main.ecomAdminSession.findMany(activeSessions(req.admin.id))).map((s) => toSession(s, req.admin.sessionId)))));
router.delete('/sessions/:id', handle(async (req, res) => {
  const { count } = await main.ecomAdminSession.updateMany({ where: { id: req.params.id, userId: req.admin.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw notFound('Session not found.');
  return ok(res, null, { message: 'Signed out of that device' });
}));

router.get('/activity', handle(async (req, res) => {
  const { rows, meta } = await findPage(main.ecomAuditLog, req.query, { where: { actorUserId: req.admin.id }, orderBy: { id: 'desc' } });
  return okPage(res, { data: rows.map(toActivity), meta });
}));

router.get('/notifications/preferences', handle(async (req, res) => ok(res, (await load(req.admin.id)).notificationPreferences)));
router.patch('/notifications/preferences', handle(async (req, res) => {
  const entries = Object.entries(f.object().convert(req.body || {}, 'preferences'));
  if (entries.length > 50) throw badRequest('Too many preferences.');
  const { notificationPreferences: current } = await load(req.admin.id);
  const next = { ...current, ...Object.fromEntries(entries.map(([key, on]) => [key.slice(0, 60), on === true])) };
  return ok(res, (await save(req.admin.id, { notificationPreferences: next })).notificationPreferences);
}));

module.exports = router;
