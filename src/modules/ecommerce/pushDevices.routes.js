/** Phones of signed-in customers register here so the admin panel can send them push messages. */
const express = require('express');
const { main } = require('../../database');
const { ok, handle } = require('../../common/http/respond');
const { badRequest } = require('../../common/http/errors');
const { authenticateCustomer } = require('../auth/authenticate');

const router = express.Router();
const PLATFORMS = ['ANDROID', 'IOS', 'WEB'];

router.post('/', authenticateCustomer, handle(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  const platform = String(req.body?.platform || 'ANDROID').trim().toUpperCase();
  if (!token || token.length > 4096) throw badRequest('A device token is required.');
  if (!PLATFORMS.includes(platform)) throw badRequest('Unknown platform.');
  await main.ecomPushDevice.upsert({
    where: { token },
    create: { token, platform, customerId: req.customer.id },
    update: { platform, customerId: req.customer.id },
  });
  return ok(res, { registered: true });
}));

/** Called at sign-out. The device token itself is the key, so this needs no session. */
router.delete('/', handle(async (req, res) => {
  const token = String(req.body?.token || req.query.token || '').trim();
  if (!token) throw badRequest('A device token is required.');
  await main.ecomPushDevice.deleteMany({ where: { token } });
  return ok(res, { registered: false });
}));

module.exports = router;
