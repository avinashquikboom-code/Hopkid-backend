/**
 * Small request validator. A schema maps field names to field types, and parseFields returns
 * only the listed fields, converted to the type the database expects:
 *
 *   const input = parseFields(req.body, { name: f.string({ required: true }), price: f.number({ min: 0 }) });
 *
 * A blank value gets the default of its field, because forms send '' for what was left empty.
 * With { partial: true } (updates) required fields may be left out, but not blanked.
 */
const { badRequest } = require('../http/errors');

const isBlank = (value) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const labelOf = (name) =>
  name.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, (c) => c.toUpperCase());

const field = (convert) => (options = {}) => ({ ...options, convert: (value, name) => convert(value, name, options) });

const string = field((value, name, { max = 5000, min, pattern, message }) => {
  if (typeof value === 'object') throw badRequest(`${labelOf(name)} must be text.`);
  const text = String(value).trim();
  if (text.length > max) throw badRequest(`${labelOf(name)} can be at most ${max} characters.`);
  if (min && text.length < min) throw badRequest(message || `${labelOf(name)} must be at least ${min} characters.`);
  if (pattern && !pattern.test(text)) throw badRequest(message || `${labelOf(name)} is not valid.`);
  return text;
});

/** Kept exactly as typed. bcrypt only reads the first 72 bytes, so longer ones are refused. */
const password = field((value, _name, { min = 8 }) => {
  const text = String(value);
  if (text.length < min) throw badRequest(`The password must be at least ${min} characters.`);
  if (Buffer.byteLength(text) > 72) throw badRequest('The password can be at most 72 characters.');
  return text;
});

const number = field((value, name, { min, max }) => {
  const num = Number(value);
  if (!Number.isFinite(num)) throw badRequest(`${labelOf(name)} must be a number.`);
  if (min !== undefined && num < min) throw badRequest(`${labelOf(name)} must be at least ${min}.`);
  if (max !== undefined && num > max) throw badRequest(`${labelOf(name)} can be at most ${max}.`);
  return num;
});

const MAX_INT = 2147483647;
const int = field((value, name, { min = -MAX_INT, max = MAX_INT }) => {
  const num = number({ min, max }).convert(value, name);
  if (!Number.isInteger(num)) throw badRequest(`${labelOf(name)} must be a whole number.`);
  return num;
});

const bool = field((value) => value === true || value === 1 || ['true', '1', 'yes'].includes(String(value).toLowerCase()));

const oneOf = (values, options = {}) => ({
  ...options,
  convert: (value, name) => {
    const text = String(value).trim().toUpperCase();
    const match = values.find((v) => v.toUpperCase() === text);
    if (!match) throw badRequest(`${labelOf(name)} must be one of: ${values.join(', ')}.`);
    return match;
  },
});

const date = field((value, name) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw badRequest(`${labelOf(name)} is not a valid date.`);
  return parsed;
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const email = field((value) => {
  const text = String(value).trim().toLowerCase();
  if (text.length > 254 || !EMAIL_RE.test(text)) throw badRequest('Please enter a valid email address.');
  return text;
});

const list = field((value, name, { of, max = 500 }) => {
  const items = Array.isArray(value) ? value : String(value).split(',').map((s) => s.trim()).filter(Boolean);
  if (items.length > max) throw badRequest(`${labelOf(name)} can have at most ${max} entries.`);
  return of ? items.map((item) => of.convert(item, name)) : items;
});

const object = field((value, name) => {
  if (typeof value !== 'object' || Array.isArray(value)) throw badRequest(`${labelOf(name)} must be an object.`);
  return value;
});

function parseFields(body, schema, { partial = false } = {}) {
  const source = body && typeof body === 'object' ? body : {};
  const out = {};
  for (const [name, type] of Object.entries(schema)) {
    const value = source[name];
    if (isBlank(value)) {
      if (type.required && (!partial || value !== undefined)) throw badRequest(type.message || `${labelOf(name)} is required.`);
      if (value !== undefined && type.nullable) out[name] = null;
      else if (value === '' && type.allowEmpty) out[name] = '';
      else if (!partial && type.default !== undefined) out[name] = type.default;
      continue;
    }
    out[name] = type.convert(value, name);
  }
  return out;
}

const idOf = (value, name = 'ID') => {
  const text = String(value ?? '').trim();
  if (!/^\d{1,10}$/.test(text) || Number(text) < 1 || Number(text) > MAX_INT) throw badRequest(`Invalid ${name}.`);
  return Number(text);
};

const f = { string, password, number, int, bool, oneOf, date, email, list, object };

module.exports = { f, parseFields, idOf, isBlank, EMAIL_RE };
