/** Days as YYYY-MM-DD in India, where the stores are. The server clock runs in UTC. */
const { badRequest } = require('../../../common/http/errors');

const IST_MS = 5.5 * 3600000;
const DAY_MS = 86400000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const dayOf = (moment) => new Date(new Date(moment).getTime() + IST_MS).toISOString().slice(0, 10);
const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, count) => new Date(utc(day) + count * DAY_MS).toISOString().slice(0, 10);
const isDay = (value) => DAY_RE.test(String(value)) && !Number.isNaN(utc(value)) && addDays(value, 0) === value;

/** 1 is Monday, 7 is Sunday. */
const weekdayOf = (day) => new Date(utc(day)).getUTCDay() || 7;
const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / DAY_MS) + 1;
const eachDay = (from, to) => Array.from({ length: Math.max(0, daysBetween(from, to)) }, (_, i) => addDays(from, i));

const pad = (n) => String(n).padStart(2, '0');
const monthRange = (year, month) => {
  const from = `${year}-${pad(month)}-01`;
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from, to: `${year}-${pad(month)}-${pad(length)}`, length };
};

/** The moment of "09:30" on a day in India. dayOffset 1 is the next day. */
const momentOf = (day, time, dayOffset = 0) => new Date(`${addDays(day, dayOffset)}T${time}:00+05:30`);
const timeOf = (moment) => (moment ? new Date(new Date(moment).getTime() + IST_MS).toISOString().slice(11, 16) : null);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Field types for parseFields. */
const dayField = (options = {}) => ({
  ...options,
  convert: (value) => {
    const text = String(value).slice(0, 10);
    if (!isDay(text)) throw badRequest('Dates must look like YYYY-MM-DD.');
    return text;
  },
});
const timeField = (options = {}) => ({
  ...options,
  convert: (value) => {
    if (!TIME_RE.test(String(value))) throw badRequest('Times must look like 09:30.');
    return String(value);
  },
});

const assertPeriod = (from, to, { max = 366 } = {}) => {
  if (to < from) throw badRequest('The last day cannot be before the first day.');
  if (daysBetween(from, to) > max) throw badRequest(`A period can be at most ${max} days.`);
};

/** { year, month } of a request. The current month when nothing was given. */
const readMonth = (query = {}, now = dayOf(Date.now())) => {
  const year = Number(query.year ?? now.slice(0, 4));
  const month = Number(query.month ?? now.slice(5, 7));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('Year is not valid.');
  if (!Number.isInteger(month) || month < 1 || month > 12) throw badRequest('Month must be between 1 and 12.');
  return { year, month };
};

/** { from, to } of a request. The current month up to its end when nothing was given. */
const readPeriod = (query = {}, options) => {
  const now = dayOf(Date.now());
  const fallback = monthRange(Number(now.slice(0, 4)), Number(now.slice(5, 7)));
  const from = query.from ? dayField().convert(query.from) : fallback.from;
  const to = query.to ? dayField().convert(query.to) : (query.from ? now : fallback.to);
  assertPeriod(from, to, options);
  return { from, to };
};

module.exports = {
  DAY_MS, dayOf, addDays, isDay, weekdayOf, daysBetween, eachDay, monthRange, momentOf, timeOf, dayField, timeField, assertPeriod, readMonth, readPeriod,
};
