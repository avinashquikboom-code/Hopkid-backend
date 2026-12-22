/** Shipping prices: the methods and zones the admin manages, and the charge for a cart. */
const { main } = require('../../database');
const { badRequest } = require('../../common/http/errors');
const { money } = require('../../common/utils/documentNumber');

const pincodesOf = (zone) => (Array.isArray(zone.pincodes) ? zone.pincodes.map((p) => String(p).trim()) : []);

/** "400001" matches itself; "400" or "400*" match every pincode that starts with 400. */
const matchesPincode = (zone, pincode) =>
  pincodesOf(zone).some((entry) => {
    const prefix = entry.replace(/\*+$/, '');
    return prefix === pincode || (prefix.length >= 2 && prefix.length < 6 && pincode.startsWith(prefix));
  });

const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * The zone that applies to an address, or null. A zone listing pincodes only matches those.
 * Otherwise it matches by the most detailed place it names. Higher priority wins.
 */
function matchZone(zones, { pincode, city, state }) {
  const candidates = zones.filter((zone) => {
    if (pincodesOf(zone).length) return Boolean(pincode) && matchesPincode(zone, String(pincode));
    if (zone.city) return sameText(zone.city, city);
    if (zone.state) return sameText(zone.state, state);
    return true;
  });
  return candidates.sort((a, b) => b.priority - a.priority || a.id - b.id)[0] || null;
}

/**
 * The method's charge is the base price. A matching zone replaces the charge of the standard
 * method and adds to the others, and can make shipping free from a cart value.
 */
function chargeFor(method, zone, cartValue) {
  if (!zone) return method.charge;
  if (zone.freeShippingThreshold !== null && zone.freeShippingThreshold > 0 && cartValue >= zone.freeShippingThreshold) return 0;
  return money(method.code === 'standard' ? zone.shippingCharge : zone.shippingCharge + method.charge);
}

const loadRules = () =>
  Promise.all([
    main.ecomShippingMethod.findMany({ where: { isActive: true }, orderBy: { id: 'asc' } }),
    main.ecomShippingZone.findMany({ where: { isActive: true } }),
  ]);

async function shippingOptions({ cartValue = 0, pincode, city, state }) {
  const [methods, zones] = await loadRules();
  const zone = matchZone(zones, { pincode, city, state });
  return methods.map((m) => ({
    code: m.code,
    name: m.name,
    charge: chargeFor(m, zone, cartValue),
    estimatedDeliveryTime: (m.code === 'standard' && zone?.estimatedDays) || m.estimatedDeliveryTime,
  }));
}

/** Price of one method, for the order total and the admin's calculator. */
async function quote({ methodCode = 'standard', cartValue = 0, pincode, city, state }) {
  const [methods, zones] = await loadRules();
  const method = methods.find((m) => sameText(m.code, methodCode));
  if (!method) throw badRequest('This delivery method is not available.');
  const zone = matchZone(zones, { pincode, city, state });
  if (zone?.minOrderAmount && cartValue < zone.minOrderAmount) {
    throw badRequest(`Orders to this area must be at least ₹${zone.minOrderAmount}.`);
  }
  return { method, matchedZone: zone, shippingCharge: chargeFor(method, zone, cartValue) };
}

module.exports = { matchZone, chargeFor, shippingOptions, quote };
