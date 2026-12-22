/** Shipping zones, methods and courier partners that the ecommerce admin edits. */
const { main } = require('../../database');
const { badRequest, notFound } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { encrypt, mask } = require('../../common/security/secretBox');
const { quote } = require('./shipping.service');

const text = (max) => f.string({ max, nullable: true });
const amount = f.number({ min: 0 });
const optionalAmount = f.number({ min: 0, nullable: true });

const ZONE_FIELDS = {
  zoneName: f.string({ required: true, max: 150 }),
  description: text(1000),
  country: f.string({ max: 100 }),
  state: text(100),
  city: text(100),
  district: text(100),
  pincodes: f.list({ of: f.string({ pattern: /^\d{2,6}\*?$/, message: 'PIN codes must be 6 digits, or the first digits followed by *.' }), max: 5000 }),
  shippingCharge: amount,
  freeShippingThreshold: optionalAmount,
  minOrderAmount: optionalAmount,
  maxOrderWeight: optionalAmount,
  estimatedDays: text(60),
  priority: f.int(),
  isActive: f.bool(),
};
const METHOD_FIELDS = { name: f.string({ required: true, max: 100 }), charge: amount, estimatedDeliveryTime: text(100), isActive: f.bool() };
const COURIER_FIELDS = { isEnabled: f.bool(), mode: f.oneOf(['test', 'live']), publicConfig: f.object(), password: f.string({ max: 500 }) };

const withTextId = (row) => ({ ...row, id: String(row.id) });

async function find(model, id, name) {
  const row = await model.findUnique({ where: { id } });
  if (!row) throw notFound(`${name} not found.`);
  return row;
}

async function listZones(query) {
  const [zones, configuredCouriers] = await Promise.all([
    main.ecomShippingZone.findMany({ orderBy: [{ priority: 'desc' }, { id: 'asc' }] }),
    main.ecomCourierPartner.count({ where: { isEnabled: true } }),
  ]);
  const search = String(query.search || '').trim().toLowerCase();
  const active = zones.filter((z) => z.isActive).length;
  return {
    items: zones.filter((z) => !search || `${z.zoneName} ${z.state || ''} ${z.city || ''} ${z.pincodes.join(' ')}`.toLowerCase().includes(search)).map(withTextId),
    stats: {
      totalZones: zones.length,
      activeZones: active,
      inactiveZones: zones.length - active,
      freeShippingZones: zones.filter((z) => z.shippingCharge === 0 || z.freeShippingThreshold).length,
      configuredCouriers,
    },
  };
}

const createZone = async (body) => withTextId(await main.ecomShippingZone.create({ data: parseFields(body, ZONE_FIELDS) }));
async function updateZone(id, body) {
  await find(main.ecomShippingZone, id, 'Shipping zone');
  return withTextId(await main.ecomShippingZone.update({ where: { id }, data: parseFields(body, ZONE_FIELDS, { partial: true }) }));
}
async function deleteZone(id) {
  await find(main.ecomShippingZone, id, 'Shipping zone');
  await main.ecomShippingZone.delete({ where: { id } });
}

const listMethods = async () => (await main.ecomShippingMethod.findMany({ orderBy: { id: 'asc' } })).map(withTextId);
async function updateMethod(id, body) {
  await find(main.ecomShippingMethod, id, 'Shipping method');
  const data = parseFields(body, METHOD_FIELDS, { partial: true });
  if (data.isActive === false && (await main.ecomShippingMethod.count({ where: { isActive: true, id: { not: id } } })) === 0) {
    throw badRequest('Keep at least one shipping method on, or customers cannot order.');
  }
  return withTextId(await main.ecomShippingMethod.update({ where: { id }, data }));
}

const toCourier = ({ passwordEnc, ...courier }) => ({
  ...withTextId(courier),
  status: courier.isEnabled ? 'ACTIVE' : passwordEnc ? 'CONFIGURED' : 'NOT_CONFIGURED',
  hasApiPassword: Boolean(passwordEnc),
  apiSecretMask: mask(passwordEnc),
});
const listCouriers = async () => (await main.ecomCourierPartner.findMany({ orderBy: { id: 'asc' } })).map(toCourier);
async function updateCourier(id, body) {
  const courier = await find(main.ecomCourierPartner, id, 'Courier partner');
  const { password, ...data } = parseFields(body, COURIER_FIELDS, { partial: true });
  if (data.isEnabled && !password && !courier.passwordEnc) throw badRequest(`Add the API password of ${courier.name} before turning it on.`);
  return toCourier(await main.ecomCourierPartner.update({ where: { id }, data: { ...data, ...(password ? { passwordEnc: encrypt(password) } : {}) } }));
}

async function calculate(body) {
  const input = parseFields(body, {
    pincode: f.string({ max: 10 }), city: f.string({ max: 100 }), state: f.string({ max: 100 }), cartValue: f.number({ min: 0, default: 0 }), methodCode: f.string({ max: 40, default: 'standard' }),
  });
  const { method, matchedZone, shippingCharge } = await quote(input);
  return { shippingCharge, method: withTextId(method), matchedZone: matchedZone && withTextId(matchedZone) };
}

module.exports = { listZones, createZone, updateZone, deleteZone, listMethods, updateMethod, listCouriers, updateCourier, calculate };
