/** The signed-in customer's profile, addresses and loyalty points. */
const express = require('express');
const { crm } = require('../../database');
const { ok, created, handle } = require('../../common/http/respond');
const { conflict } = require('../../common/http/errors');
const { f, parseFields, idOf } = require('../../common/validators/fields');
const { authenticateCustomer } = require('../auth/authenticate');
const { formatCustomer } = require('../auth/customerAuth.service');
const loyalty = require('../loyalty/loyalty.service');
const addresses = require('./address.service');

const router = express.Router();
router.use(authenticateCustomer);

router.get('/profile', handle(async (req, res) => ok(res, formatCustomer(req.customer))));

router.patch('/profile', handle(async (req, res) => {
  const body = req.body || {};
  const input = parseFields(
    { name: body.fullName ?? body.name, email: body.email, mobile: body.phone ?? body.mobile },
    {
      name: f.string({ required: true, min: 2, max: 150, message: 'Please enter a valid full name.' }),
      email: f.email(),
      mobile: f.string({ max: 20 }),
    },
    { partial: true }
  );
  const taken = [input.email && { email: { equals: input.email, mode: 'insensitive' } }, input.mobile && { mobile: input.mobile }].filter(Boolean);
  if (taken.length && (await crm.crmCustomer.findFirst({ where: { id: { not: req.customer.id }, OR: taken } }))) {
    throw conflict('Email or mobile number is already linked to another account.');
  }
  return ok(res, formatCustomer(await crm.crmCustomer.update({ where: { id: req.customer.id }, data: input })), { message: 'Profile updated' });
}));

// The mobile app uses the /me/addresses form.
const LIST_PATHS = ['/addresses', '/me/addresses'];
router.get(LIST_PATHS, handle(async (req, res) => {
  const data = await addresses.list(req.customer.id);
  return res.json({ success: true, data, count: data.length });
}));
router.get('/addresses/:id', handle(async (req, res) => ok(res, await addresses.get(req.customer.id, idOf(req.params.id, 'address ID')))));
router.post(LIST_PATHS, handle(async (req, res) => created(res, await addresses.create(req.customer.id, req.body))));
const updateAddress = handle(async (req, res) => ok(res, await addresses.update(req.customer.id, idOf(req.params.id, 'address ID'), req.body)));
router.patch('/addresses/:id', updateAddress);
router.put('/addresses/:id', updateAddress);
router.patch('/addresses/:id/default', handle(async (req, res) => ok(res, await addresses.setDefault(req.customer.id, idOf(req.params.id, 'address ID')))));
router.delete('/addresses/:id', handle(async (req, res) => {
  await addresses.remove(req.customer.id, idOf(req.params.id, 'address ID'));
  return ok(res, null, { message: 'Address deleted successfully.' });
}));

router.get('/me/loyalty', handle(async (req, res) => {
  const transactions = await loyalty.listTransactions(req.customer.id);
  return ok(res, {
    loyaltyPoints: req.customer.loyalty_points,
    membershipTier: req.customer.membership_tier,
    transactions: transactions.map(loyalty.toTransaction),
  });
}));

module.exports = router;
