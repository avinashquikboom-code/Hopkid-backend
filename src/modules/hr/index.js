/** Human resources, under /crm/hr. /me is for employees themselves, everything else for HR staff. */
const express = require('express');
const { handle } = require('../../common/http/respond');
const { forbidden } = require('../../common/http/errors');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { SUPER_ADMIN, authenticateCrm } = require('../crm/middleware/crmAuth');
const { readFile, sendFile } = require('./shared/files.service');
const { f, parseFields } = require('../../common/validators/fields');
const { askForPassword } = require('./staff/staff.service');
const surveys = require('./engagement/surveys');

const router = express.Router();

// The only pages here without a sign-in: the partner form behind its link.
router.get('/public/surveys/:token', rateLimit({ max: 60 }), handle(async (req, res) => res.json({ item: await surveys.publicForm(req.params.token) })));
router.post('/public/surveys/:token', rateLimit({ max: 10 }), handle(async (req, res) => res.status(201).json({ item: await surveys.submit(req.params.token, req.body) })));

/**
 * Somebody forgot the password. HR gets a message and sets a new one. The answer never says whether
 * the account exists, and a password can never be changed without a sign-in.
 */
router.post('/public/password-help', rateLimit({ max: 5 }), handle(async (req, res) => {
  const { identifier } = parseFields(req.body, { identifier: f.string({ required: true, max: 120, message: 'Enter your employee code, phone number or email.' }) });
  await askForPassword(identifier);
  return res.json({ success: true });
}));

router.use(authenticateCrm);
router.get('/files/:id', handle(async (req, res) => sendFile(res, await readFile(req.params.id, req.crmUser))));
router.use('/me', require('./me/me.routes'));

/** Accounts that only have the role Employee stop here, also at lists without a right of their own. */
const requireHr = (req, _res, next) => {
  const { roleName, permissions } = req.crmUser;
  const isHr = roleName === SUPER_ADMIN || Object.entries(permissions || {}).some(([area, rights]) => area.startsWith('hr_') && rights?.canView === true);
  next(isHr ? undefined : forbidden('This page is for HR.'));
};
router.use(requireHr);
router.use(
  require('./dashboard.routes'), require('./staff/staff.routes'), require('./attendance/attendance.routes'), require('./shifts/shifts.routes'), require('./leave/leave.routes'),
  require('./commission/commission.routes'), require('./payroll/payroll.routes'), require('./claims/claims.routes'), require('./tasks/tasks.routes'), require('./engagement/engagement.routes').router
);

module.exports = router;
