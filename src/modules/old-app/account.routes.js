/** Sign-in, profile, permissions and phones. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, forbidden } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { bearerToken } = require('../../common/security/tokens');
const auth = require('../crm/auth/auth.service');
const { hasCrmPermission } = require('../crm/middleware/crmAuth');
const { ACTIVE, STAFF, can, requireEmployee, nameOf, staffWhere } = require('../hr/shared/access');
const { dayOf, addDays, daysBetween } = require('../hr/shared/day');
const { askForPassword } = require('../hr/staff/staff.service');
const { decide } = require('../hr/decisions');
const { featuresOfEmployee, tellHr, saveAvatar, requestAccess } = require('../hr/me/me.service');
const account = require('./account.service');
const { signedIn, hrOnly, employeeOnly, mine, changes, listOf, moment, iso, dayFrom } = require('./shared');

const router = express.Router();

// Sign-in ---------------------------------------------------------------------------------------

const attempts = rateLimit({ max: 30 });
const signIn = (options) => handle(async (req, res) => {
  const result = await account.login(req, options);
  const { fcmToken } = req.body;
  if (typeof fcmToken === 'string' && fcmToken && fcmToken.length <= 500) await saveDevice(result.user.id, fcmToken);
  return res.json({ success: true, ...result, fcmToken: fcmToken || null, loginInfo: { loginTime: new Date().toISOString(), loginLocation: 'Mobile App' } });
});
router.post('/mobile/auth/login', attempts, signIn());
router.post('/auth/hr/login', attempts, signIn({ hr: true }));

router.post('/mobile/auth/refresh', handle(async (req, res) => {
  const { token, refreshToken } = await account.refresh(req);
  return res.json({ success: true, token, refreshToken, expiresIn: '1d' });
}));
router.post('/mobile/auth/logout', handle(async (req, res) => {
  await auth.logout(req, bearerToken(req));
  return res.json({ success: true, message: 'Mobile logout successful' });
}));
router.post('/mobile/auth/change-password', signedIn, rateLimit({ max: 10, by: (req) => req.crmUser.id }), handle(async (req, res) => {
  await account.changePassword(req);
  return res.json({ success: true, message: 'Password changed successfully.' });
}));

/** Says only that the number belongs to somebody who can register. The employee code has to be typed. */
router.post('/mobile/auth/verify-mobile', rateLimit({ max: 10 }), handle(async (req, res) => {
  const employee = await account.newcomer(req.body?.mobileNo || req.body?.mobileNumber);
  return res.json({ success: true, verified: true, employeeName: employee.firstName, employeeCode: '', message: `Registered employee found: ${employee.firstName}` });
}));
/** No token in the answer: the old app then goes back to its sign-in page, where the account opens once HR agreed. */
router.post('/mobile/auth/register', rateLimit({ max: 10 }), handle(async (req, res) => {
  await account.register(req.body);
  return res.status(201).json({ success: true, message: 'Registered. HR opens your account soon.', token: null, refreshToken: null, user: null });
}));

/** The same answer for everybody, so that nobody can find out who works here. */
router.post('/mobile/auth/verify-identifier', rateLimit({ max: 10 }), handle(async (req, res) => {
  const { identifier } = parseFields(req.body, { identifier: f.string({ required: true, max: 120 }) });
  return res.json({ success: true, verified: true, employeeName: 'Employee', employeeCode: identifier, message: 'Please go on.' });
}));
/**
 * The old server set the new password at once, for anybody who knew a phone number. Here HR gets a
 * message and sets one, as in the new app.
 */
router.post('/mobile/auth/forgot-password', rateLimit({ max: 5 }), handle(async (req, res) => {
  const { identifier } = parseFields(req.body, { identifier: f.string({ required: true, max: 120 }) });
  await askForPassword(identifier);
  return res.json({ success: true, message: 'Your password was not changed yet. HR got your request and will give you a new one.' });
}));

// Profile ---------------------------------------------------------------------------------------

router.get('/mobile/auth/profile', signedIn, handle(async (req, res) => {
  const user = await account.presentUser(req, req.crmUser);
  return res.json({ success: true, user, permissions: user.permissions });
}));
const same = (a, b) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const samePhone = (a, b) => String(a ?? '').replace(/\D/g, '').slice(-10) === String(b ?? '').replace(/\D/g, '').slice(-10);
/** The form sends the whole profile. HR keeps the name, phone, department, shift and work mode, as pay and punches depend on them. */
router.put('/mobile/auth/profile', signedIn, requireEmployee, changes, handle(async (req, res) => {
  const { employee } = req;
  const input = parseFields(req.body, { fullName: f.string({ max: 160 }), phone: f.string({ max: 20 }), bio: f.string({ max: 500 }) }, { partial: true });
  if (input.fullName && !same(input.fullName, nameOf(employee))) throw forbidden('HR changes your name. Please ask them.');
  if (input.phone && !samePhone(input.phone, employee.mobileNumber)) throw forbidden('HR changes your phone number. Please ask them.');
  if (req.body?.bio !== undefined) await crm.hrProfile.upsert({ where: { employee_id: employee.id }, create: { employee_id: employee.id, bio: input.bio ?? null }, update: { bio: input.bio ?? null } });
  const { profile } = await account.presentUser(req, req.crmUser);
  return res.json({ success: true, message: 'Profile updated successfully.', profile });
}));

router.post('/mobile/auth/profile/avatar', ...employeeOnly, changes, handle(async (req, res) => {
  const text = String(req.body?.imageBase64 || '').replace(/^data:[\w/+.-]+;base64,/, '');
  const buffer = Buffer.from(text, 'base64');
  if (!buffer.length) throw badRequest('Avatar image is required.');
  await saveAvatar(req.employee, req.crmUser.id, { buffer, size: buffer.length, originalname: 'avatar' });
  const { profile } = await account.presentUser(req, req.crmUser);
  return res.json({ success: true, message: 'Avatar uploaded successfully!', profile: { id: profile.id, avatarUrl: profile.avatarUrl } });
}));
router.delete('/mobile/auth/profile/avatar', ...employeeOnly, changes, handle(async (req, res) => {
  await saveAvatar(req.employee, req.crmUser.id, null);
  return res.json({ success: true, message: 'Avatar removed successfully!', profile: { id: req.crmUser.id, avatarUrl: null } });
}));
router.get('/mobile/auth/departments', signedIn, handle(async (_req, res) => {
  const rows = await crm.hrDepartment.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true }, take: 200 });
  return res.json({ success: true, departments: rows.map((row) => ({ ...row, code: row.name.toUpperCase().replace(/\W+/g, '_') })) });
}));

/**
 * The staff list. The app asks for it once and never for a second page, so this list may hold 500 people.
 * Colleagues see who works in their store, without phone numbers and pay.
 */
router.get('/Employee/GetEmployeeList', signedIn, handle(async (req, res) => {
  const hr = hasCrmPermission(req.crmUser, 'hr_staff', 'canView');
  const me = hr ? null : await crm.crmEmployee.findUnique({ where: { userId: req.crmUser.id }, select: { id: true, branchId: true } });
  if (!hr && !me) throw forbidden('This page is for HR.');
  const where = hr ? staffWhere(req.crmUser, { search: req.query.search }) : { ...STAFF, status: ACTIVE, OR: [{ id: me.id }, ...(me.branchId ? [{ branchId: me.branchId }] : [])] };
  const { rows, pagination } = await listOf('crmEmployee', req.query, { where, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], include: { branch: { select: { name: true } } }, limit: 500, max: 500 });
  const data = rows.map((row) => {
    const open = hr || row.id === me.id;
    const email = open ? row.email || '' : '';
    return {
      employeeID: row.id, employeeCode: row.employeeCode, employeeName: nameOf(row), gender: row.gender || '', dateofBirth: open ? iso(row.dateOfBirth) : null, dateofJoining: iso(row.joiningDate), pinCode: '', address: open ? row.address || '' : '',
      branchName: row.branch?.name || '', mobileNo: open ? row.mobileNumber || '' : '', email, salary: row.id === me?.id || hasCrmPermission(req.crmUser, 'hr_payroll', 'canView') ? row.salary : 0, commissionPercentage: open ? row.commissionPercentage : 0,
      companyId: 1, branchId: row.branchId || 0, isActive: row.status.toLowerCase() === 'active', createdBy: null, createdOn: iso(row.createdAt), updatedBy: null, updatedOn: iso(row.updatedAt), branchId2: null, source: 'hopkid',
    };
  });
  return res.json({ success: true, message: 'Employees fetched successfully', data, employees: data, pagination });
}));

// Permissions -----------------------------------------------------------------------------------

router.get('/permissions/my-permissions', signedIn, handle(async (req, res) => {
  const permissions = await account.permissionsOf(req.crmUser, await crm.crmEmployee.findUnique({ where: { userId: req.crmUser.id }, select: { id: true } }));
  return res.json({ success: true, permissions, ...permissions });
}));

router.get('/mobile/features/access', ...mine(), handle(async (req, res) => {
  const features = await featuresOfEmployee(req.employee.id);
  const reason = (row) => (row.always ? '' : row.enabled ? `Open until ${row.to_day}` : 'Access disabled. Tap to request.');
  return res.json({ success: true, features: features.map((row) => ({ name: row.feature, active: row.enabled, enabled: row.enabled, reason: reason(row), validFrom: moment(row.from_day), validTo: moment(row.to_day), validUntil: moment(row.to_day) })) });
}));

const presentAccess = ({ employee, ...row }) => ({
  id: String(row.id), employeeId: row.employee_id, featureName: row.feature, reason: row.reason, requestedFromDate: moment(row.from_day), requestedToDate: moment(row.to_day), status: row.status, appliedOn: iso(row.createdAt),
  reviewedBy: row.reviewed_by_name, reviewedAt: iso(row.reviewed_at), reviewNote: row.review_note, ...(employee ? { employee } : {}),
});
router.post('/permissions/request', ...employeeOnly, changes, handle(async (req, res) => {
  const { body = {}, employee } = req;
  const feature = account.featureFrom(body.permissionKey, body.featureName);
  const today = dayOf(Date.now());
  const state = (await featuresOfEmployee(employee.id)).find((row) => row.feature === feature);
  // Parts that nobody can close are open already.
  if (!state || state.always) return res.json({ success: true, message: 'You already have access.', data: null, requestId: null });
  const waiting = await crm.hrAccessRequest.findFirst({ where: { employee_id: employee.id, feature, status: 'PENDING' } });
  if (waiting) return res.json({ success: true, message: 'Request already pending.', data: presentAccess(waiting), requestId: String(waiting.id) });
  const from_day = dayFrom(body.requestedFromDate) || today;
  const to_day = dayFrom(body.requestedToDate) || addDays(from_day, 30);
  if (daysBetween(from_day, to_day) > 90) throw badRequest('Access can be asked for at most 90 days.');
  const reason = String(body.reason || '').trim();
  const row = await requestAccess(employee, { feature, from_day, to_day, reason: reason.length < 5 ? `Access: ${reason || feature}` : reason });
  await tellHr(employee, 'staff', 'Access request', feature.replace('_', ' '));
  return res.status(201).json({ success: true, message: 'Access request submitted successfully.', data: presentAccess(row), requestId: String(row.id) });
}));

router.get('/access-requests', signedIn, hrOnly, can('staff'), handle(async (req, res) => {
  const status = String(req.query.status || 'ALL').toUpperCase();
  const { rows, total, pagination } = await listOf('hrAccessRequest', req.query, {
    where: { employee: staffWhere(req.crmUser), ...(status === 'ALL' ? {} : { status }) }, orderBy: { id: 'desc' }, limit: 100,
    include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, designation: true } } },
  });
  return res.json({ success: true, count: total, data: rows.map(presentAccess), pagination });
}));
for (const [path, decision] of [['approve', 'APPROVED'], ['reject', 'REJECTED']]) {
  router.post(`/access-requests/:id/${path}`, signedIn, hrOnly, can('staff', 'canEdit'), handle(async (req, res) => {
    const row = await decide(req, 'access', req.params.id, { decision, note: req.body?.reviewNote || (decision === 'REJECTED' ? 'Rejected by HR' : undefined) });
    const data = presentAccess(row);
    return res.json({ success: true, message: `Access request ${decision.toLowerCase()}.`, data, request: data });
  }));
}

// Phones ----------------------------------------------------------------------------------------

const saveDevice = (userId, token, platform = 'android') => crm.hrDevice.upsert({ where: { token }, create: { token, platform, user_id: userId }, update: { platform, user_id: userId } });
const TOKEN = f.string({ required: true, max: 500, message: 'token is required' });
router.post('/devices/register', signedIn, changes, handle(async (req, res) => {
  const { token, platform, previousToken } = parseFields(req.body, { token: TOKEN, platform: f.oneOf(['android', 'ios', 'web'], { required: true }), previousToken: f.string({ max: 500 }) });
  const device = await saveDevice(req.crmUser.id, token, platform);
  if (previousToken && previousToken !== token) await crm.hrDevice.deleteMany({ where: { token: previousToken, user_id: req.crmUser.id } });
  return res.json({ success: true, message: 'Device registered successfully', device: { id: device.id, userId: device.user_id, platform: device.platform, updatedAt: device.updatedAt } });
}));
router.post('/devices/unregister', signedIn, changes, handle(async (req, res) => {
  const { token } = parseFields(req.body, { token: TOKEN });
  await crm.hrDevice.deleteMany({ where: { token, user_id: req.crmUser.id } });
  return res.json({ success: true, message: 'Device unregistered successfully' });
}));

module.exports = router;
