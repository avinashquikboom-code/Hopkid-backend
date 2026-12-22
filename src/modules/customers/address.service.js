/** Delivery addresses of a customer. */
const { crm, crmTransaction } = require('../../database');
const { badRequest, notFound } = require('../../common/http/errors');

const ADDRESS_TYPES = ['Home', 'Work', 'Other'];

/** Both the storefront's names and the shorter ones used by the app are returned. */
const formatAddress = (a) => ({
  id: String(a.id),
  customerId: a.customerId,
  fullName: a.fullName,
  recipientName: a.fullName,
  mobileNumber: a.mobileNumber,
  phone: a.mobileNumber,
  alternateMobileNumber: a.alternateMobileNumber || '',
  pincode: a.pincode,
  postalCode: a.pincode,
  houseNumber: a.houseNumber,
  line1: a.houseNumber,
  streetAddress: a.streetAddress,
  line2: a.streetAddress,
  landmark: a.landmark || '',
  city: a.city,
  state: a.state,
  addressType: a.addressType,
  label: a.addressType,
  isDefault: a.isDefault,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

const firstGiven = (...values) => values.find((v) => v !== undefined);
const text = (...values) => String(firstGiven(...values) ?? '').trim();

/** Combines the request with the saved address, so an update may send only some fields. */
function readAddress(body = {}, saved = {}) {
  const type = body.addressType || body.label;
  return {
    fullName: text(body.fullName, body.recipientName, body.name, saved.fullName),
    mobileNumber: text(body.mobileNumber, body.phone, saved.mobileNumber),
    alternateMobileNumber: text(body.alternateMobileNumber, body.alternatePhone, saved.alternateMobileNumber) || null,
    pincode: text(body.pincode, body.postalCode, saved.pincode).replace(/\D/g, '').slice(0, 6),
    houseNumber: text(body.houseNumber, body.line1, body.line, saved.houseNumber),
    streetAddress: text(body.streetAddress, body.line2, saved.streetAddress),
    landmark: text(body.landmark, saved.landmark) || null,
    city: text(body.city, saved.city),
    state: text(body.state, saved.state),
    addressType: ADDRESS_TYPES.includes(type) ? type : saved.addressType || 'Home',
    isDefault: Boolean(firstGiven(body.isDefault, saved.isDefault)),
  };
}

const digits = (value) => value.replace(/\D/g, '').length;

function validate(a) {
  if (a.fullName.length < 2) throw badRequest('Please enter a valid full name.');
  if (digits(a.mobileNumber) < 10) throw badRequest('Please enter a valid 10-digit mobile number.');
  if (a.alternateMobileNumber && digits(a.alternateMobileNumber) < 10) throw badRequest('Alternate mobile number must be at least 10 digits.');
  if (!/^\d{6}$/.test(a.pincode)) throw badRequest('Please enter a valid 6-digit Indian PIN code.');
  if (!a.houseNumber) throw badRequest('House / Flat / Building is required.');
  if (!a.city) throw badRequest('City is required.');
  if (!a.state) throw badRequest('State is required.');
  return a;
}

const clearDefault = (tx, customerId) => tx.crmCustomerAddress.updateMany({ where: { customerId, isDefault: true }, data: { isDefault: false } });

async function findOwn(tx, customerId, id) {
  const address = await tx.crmCustomerAddress.findFirst({ where: { id, customerId } });
  if (!address) throw notFound('Address not found.');
  return address;
}

const list = async (customerId) =>
  (await crm.crmCustomerAddress.findMany({ where: { customerId }, orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }] })).map(formatAddress);

const get = async (customerId, id) => formatAddress(await findOwn(crm, customerId, id));

const create = (customerId, body) => {
  const input = validate(readAddress(body));
  return crmTransaction(async (tx) => {
    const isFirst = (await tx.crmCustomerAddress.count({ where: { customerId } })) === 0;
    const isDefault = input.isDefault || isFirst;
    if (isDefault) await clearDefault(tx, customerId);
    return formatAddress(await tx.crmCustomerAddress.create({ data: { ...input, isDefault, customerId } }));
  });
};

const update = (customerId, id, body) =>
  crmTransaction(async (tx) => {
    const saved = await findOwn(tx, customerId, id);
    const input = validate(readAddress(body, saved));
    if (input.isDefault && !saved.isDefault) await clearDefault(tx, customerId);
    return formatAddress(await tx.crmCustomerAddress.update({ where: { id }, data: input }));
  });

const setDefault = (customerId, id) =>
  crmTransaction(async (tx) => {
    await findOwn(tx, customerId, id);
    await clearDefault(tx, customerId);
    return formatAddress(await tx.crmCustomerAddress.update({ where: { id }, data: { isDefault: true } }));
  });

const remove = (customerId, id) =>
  crmTransaction(async (tx) => {
    const address = await findOwn(tx, customerId, id);
    await tx.crmCustomerAddress.delete({ where: { id } });
    if (!address.isDefault) return;
    const next = await tx.crmCustomerAddress.findFirst({ where: { customerId }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] });
    if (next) await tx.crmCustomerAddress.update({ where: { id: next.id }, data: { isDefault: true } });
  });

module.exports = { formatAddress, list, get, create, update, setDefault, remove };
