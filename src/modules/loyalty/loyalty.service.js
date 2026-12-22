/** Loyalty points. The rules are edited in the CRM under Masters > Loyalty rules. */
const { crm } = require('../../database');
const { conflict } = require('../../common/http/errors');

const numberIn = (row, key) => Number(row?.data?.[key] || 0);

/** The rule of the customer's tier, or the first active rule. Null when loyalty is not set up. */
async function ruleFor(tx, customer) {
  const rules = await tx.crmMasterRecord.findMany({ where: { collection: 'loyalty-rules', active: 1 }, orderBy: { id: 'asc' } });
  const tier = String(customer?.membership_tier || '').toLowerCase();
  return rules.find((r) => String(r.data?.tier_name || '').toLowerCase() === tier) || rules[0] || null;
}

/** Changes a balance and logs it. `points` is negative when they are used. */
async function changePoints(tx, { customerId, points, type, description, referenceId }) {
  if (!points) return null;
  await tx.$queryRaw`SELECT id FROM "CrmCustomer" WHERE id = ${customerId} FOR UPDATE`;
  const customer = await tx.crmCustomer.findUnique({ where: { id: customerId } });
  const balance = customer.loyalty_points + points;
  if (balance < 0) throw conflict(`The customer has only ${customer.loyalty_points} loyalty points.`);
  await tx.crmCustomer.update({ where: { id: customerId }, data: { loyalty_points: balance } });
  return tx.customerLoyaltyTransaction.create({
    data: { customer_id: customerId, type, points, balance_after: balance, description, reference_id: referenceId },
  });
}

/** Adds the points a purchase earns and returns how many. */
async function earn(tx, { customerId, amount, referenceId }) {
  const customer = await tx.crmCustomer.findUnique({ where: { id: customerId } });
  if (!customer) return 0;
  const rule = await ruleFor(tx, customer);
  const points = Math.floor((Number(amount) / 100) * numberIn(rule, 'points_per_100'));
  if (points <= 0) return 0;
  await changePoints(tx, { customerId, points, type: 'EARNED', description: `Earned on ${referenceId}`, referenceId });
  return points;
}

const toTransaction = (t) => ({
  id: String(t.id),
  type: t.type,
  points: t.points,
  balanceAfter: t.balance_after,
  description: t.description,
  referenceId: t.reference_id,
  createdAt: t.createdAt,
});

const listTransactions = (customerId, { skip = 0, take = 50 } = {}) =>
  crm.customerLoyaltyTransaction.findMany({ where: { customer_id: customerId }, orderBy: { id: 'desc' }, skip, take });

module.exports = { changePoints, earn, toTransaction, listTransactions };
