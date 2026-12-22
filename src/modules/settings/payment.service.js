/** Payment methods and gateways of the online store. */
const { main } = require('../../database');
const { badRequest, notFound } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { encrypt, mask } = require('../../common/security/secretBox');

const toMethod = (m) => ({
  id: String(m.id),
  code: m.code,
  displayName: m.displayName,
  description: m.description,
  isEnabled: m.isEnabled,
  displayOrder: m.displayOrder,
  minOrderAmount: m.minOrderAmount,
  maxOrderAmount: m.maxOrderAmount,
});

/** Keys never leave the server. The panel only sees that one is saved and its last characters. */
const toGateway = (g) => ({
  id: String(g.id),
  code: g.code,
  name: g.name,
  mode: g.mode,
  isEnabled: g.isEnabled,
  status: g.isEnabled ? 'ACTIVE' : g.secretKeyEnc ? 'CONFIGURED' : 'NOT_CONFIGURED',
  publicKey: g.publicKey,
  hasSecretKey: Boolean(g.secretKeyEnc),
  secretKeyMask: mask(g.secretKeyEnc),
  hasWebhookSecret: Boolean(g.webhookSecretEnc),
  webhookSecretMask: mask(g.webhookSecretEnc),
  updatedAt: g.updatedAt,
});

const listMethods = (where = {}) => main.ecomPaymentMethod.findMany({ where, orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }] });

async function overview() {
  const [methods, gateways] = await Promise.all([listMethods(), main.ecomPaymentGateway.findMany({ orderBy: { id: 'asc' } })]);
  return { methods: methods.map(toMethod), gateways: gateways.map(toGateway) };
}

async function findEnabledMethod(code) {
  const method = await main.ecomPaymentMethod.findUnique({ where: { code: String(code || 'COD').trim().toUpperCase() } });
  if (!method?.isEnabled) throw badRequest('This payment method is not available. Please choose another one.');
  return method;
}

function assertAmountAllowed(method, total) {
  if (total > 0 && method.minOrderAmount && total < method.minOrderAmount) throw badRequest(`${method.displayName} needs an order of at least ₹${method.minOrderAmount}.`);
  if (method.maxOrderAmount && total > method.maxOrderAmount) throw badRequest(`${method.displayName} is only available for orders up to ₹${method.maxOrderAmount}.`);
}

async function updateMethod(id, body) {
  const input = parseFields(
    body,
    {
      displayName: f.string({ required: true, max: 100 }),
      description: f.string({ max: 500, nullable: true }),
      isEnabled: f.bool(),
      displayOrder: f.int(),
      minOrderAmount: f.number({ min: 0, nullable: true }),
      maxOrderAmount: f.number({ min: 0, nullable: true }),
    },
    { partial: true }
  );
  const current = await main.ecomPaymentMethod.findUnique({ where: { id } });
  if (!current) throw notFound('Payment method not found.');
  const { minOrderAmount: min, maxOrderAmount: max } = { ...current, ...input };
  if (min && max && min > max) throw badRequest('The minimum order amount cannot be above the maximum.');
  if (input.isEnabled === false && (await main.ecomPaymentMethod.count({ where: { isEnabled: true, id: { not: id } } })) === 0) {
    throw badRequest('Keep at least one payment method on, or customers cannot order.');
  }
  return toMethod(await main.ecomPaymentMethod.update({ where: { id }, data: input }));
}

async function updateGateway(body) {
  const input = parseFields(body, {
    gatewayCode: f.string({ required: true, max: 40 }),
    isEnabled: f.bool(),
    mode: f.oneOf(['test', 'live']),
    publicKey: f.string({ max: 500, nullable: true }),
    secretKey: f.string({ max: 500 }),
    webhookSecret: f.string({ max: 500 }),
  });
  const gateway = await main.ecomPaymentGateway.findUnique({ where: { code: input.gatewayCode.toLowerCase() } });
  if (!gateway) throw notFound('Payment gateway not found.');
  const data = {
    isEnabled: input.isEnabled,
    mode: input.mode,
    publicKey: input.publicKey,
    ...(input.secretKey ? { secretKeyEnc: encrypt(input.secretKey) } : {}),
    ...(input.webhookSecret ? { webhookSecretEnc: encrypt(input.webhookSecret) } : {}),
  };
  if (data.isEnabled && !(data.secretKeyEnc || gateway.secretKeyEnc)) throw badRequest(`Add the secret key of ${gateway.name} before turning it on.`);
  return toGateway(await main.ecomPaymentGateway.update({ where: { id: gateway.id }, data }));
}

async function getGateway(idOrCode) {
  const key = String(idOrCode);
  const gateway = await main.ecomPaymentGateway.findFirst({ where: /^\d{1,9}$/.test(key) ? { id: Number(key) } : { code: key.toLowerCase() } });
  if (!gateway) throw notFound('Payment gateway not found.');
  return gateway;
}

module.exports = { listMethods, toMethod, overview, findEnabledMethod, assertAmountAllowed, updateMethod, updateGateway, getGateway };
