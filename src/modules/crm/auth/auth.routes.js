const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { rateLimit } = require('../../../common/middleware/rateLimit');
const { bearerToken } = require('../../../common/security/tokens');
const { authenticateCrm } = require('../middleware/crmAuth');
const auth = require('./auth.service');

const router = express.Router();

router.post('/login', rateLimit({ max: 30 }), handle(async (req, res) => res.json({ success: true, ...(await auth.login(req)) })));
router.post('/refresh', handle(async (req, res) => res.json({ success: true, ...(await auth.refresh(req)) })));
router.post('/logout', handle(async (req, res) => {
  await auth.logout(req, bearerToken(req));
  return res.json({ success: true, ok: true });
}));
router.get('/me', authenticateCrm, handle(async (req, res) => res.json({ success: true, user: req.crmUser, branches: await auth.listBranches() })));

const mine = (req) => ({ OR: [{ userId: req.crmUser.id }, { userId: null }] });
router.get('/notifications', authenticateCrm, handle(async (req, res) => {
  const [items, unreadCount] = await Promise.all([
    crm.crmNotification.findMany({ where: mine(req), orderBy: { id: 'desc' }, take: 30 }),
    crm.crmNotification.count({ where: { ...mine(req), is_read: 0 } }),
  ]);
  return res.json({ success: true, items, unreadCount });
}));
router.post('/notifications/read-all', authenticateCrm, handle(async (req, res) => {
  await crm.crmNotification.updateMany({ where: { ...mine(req), is_read: 0 }, data: { is_read: 1 } });
  return res.json({ success: true, ok: true });
}));

module.exports = router;
