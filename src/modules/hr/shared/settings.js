/** The HR settings, kept as one CrmSetting. What was never saved has the default below. */
const { crm } = require('../../../database');
const { f, parseFields } = require('../../../common/validators/fields');
const { badRequest } = require('../../../common/http/errors');
const { timeField } = require('./day');

const KEY = 'hr';
const DEFAULTS = {
  attendance: { geofence: true, punch_radius_m: 50, store_radius: {}, full_day_hours: 8, half_day_hours: 4, start_time: '10:00', end_time: '19:00', grace_minutes: 15, working_days: [1, 2, 3, 4, 5, 6] },
  leave: { casual: 12, sick: 10, earned: 15, maternity: 182, paternity: 10, paid_days_per_month: 4 },
  payroll: { default_commission_percent: 0, extra_day_pay: true, extra_day_method: 'DAILY_RATE', extra_day_value: 1, extra_day_min_present: 0 },
  notifications: {
    birthday: { enabled: true, title: 'Happy birthday, {name}!', message: 'All of us at HopKid wish you a wonderful day.' },
    anniversary: { enabled: true, title: 'Happy work anniversary, {name}!', message: 'Thank you for {years} year(s) with HopKid.' },
    holiday: { enabled: true, days_before: 1, title: 'Holiday: {holiday}', message: 'The stores follow the holiday plan on {day}. Enjoy {holiday}!' },
  },
};

/** { branch id: metres } for stores that need more or less room than the others. */
function readRadii(value) {
  const entries = Object.entries(value && typeof value === 'object' ? value : {}).filter(([, metres]) => metres !== null && metres !== '');
  if (entries.some(([id, metres]) => !/^\d{1,9}$/.test(id) || !Number.isInteger(Number(metres)) || metres < 10 || metres > 5000)) throw badRequest('The radius of a store must be between 10 and 5000 metres.');
  return Object.fromEntries(entries.map(([id, metres]) => [id, Number(metres)]));
}

const FIELDS = {
  attendance: {
    geofence: f.bool(),
    punch_radius_m: f.int({ min: 10, max: 5000 }),
    store_radius: { convert: readRadii },
    full_day_hours: f.number({ min: 1, max: 16 }),
    half_day_hours: f.number({ min: 0.5, max: 12 }),
    start_time: timeField(),
    end_time: timeField(),
    grace_minutes: f.int({ min: 0, max: 240 }),
    working_days: f.list({ of: f.int({ min: 1, max: 7 }), max: 7 }),
  },
  leave: { casual: f.number({ min: 0, max: 365 }), sick: f.number({ min: 0, max: 365 }), earned: f.number({ min: 0, max: 365 }), maternity: f.number({ min: 0, max: 365 }), paternity: f.number({ min: 0, max: 365 }), paid_days_per_month: f.number({ min: 0, max: 31 }) },
  payroll: {
    default_commission_percent: f.number({ min: 0, max: 100 }),
    // Pay for coming on a holiday or a weekly off: a part of the daily salary, or a fixed amount.
    extra_day_pay: f.bool(), extra_day_method: f.oneOf(['DAILY_RATE', 'FIXED']), extra_day_value: f.number({ min: 0, max: 100000 }), extra_day_min_present: f.int({ min: 0, max: 31 }),
  },
  notifications: { birthday: f.object(), anniversary: f.object(), holiday: f.object() },
};
const RULE = { enabled: f.bool(), title: f.string({ max: 150 }), message: f.string({ max: 1000 }), days_before: f.int({ min: 0, max: 14 }) };
const SECTIONS = Object.keys(DEFAULTS);

async function getSettings(tx = crm) {
  const row = await tx.crmSetting.findUnique({ where: { key: KEY } });
  return Object.fromEntries(SECTIONS.map((section) => [section, { ...DEFAULTS[section], ...(row?.value?.[section] || {}) }]));
}

async function saveSettings(body = {}) {
  const current = await getSettings();
  const value = Object.fromEntries(SECTIONS.map((section) => [section, { ...current[section], ...parseFields(body[section], FIELDS[section], { partial: true }) }]));
  if (value.attendance.half_day_hours >= value.attendance.full_day_hours) throw badRequest('A half day must be shorter than a full day.');
  for (const key of Object.keys(DEFAULTS.notifications)) value.notifications[key] = { ...DEFAULTS.notifications[key], ...current.notifications[key], ...parseFields(body.notifications?.[key], RULE, { partial: true }) };
  if (value.payroll.extra_day_method === 'DAILY_RATE' && value.payroll.extra_day_value > 5) throw badRequest('An extra day can pay at most five times the daily salary.');
  if (!value.attendance.working_days.length) throw badRequest('Choose at least one working day.');
  await crm.crmSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return value;
}

/** Counts for people without a shift of their own. */
const defaultShiftOf = ({ attendance: a }) => ({ name: 'General', start_time: a.start_time, end_time: a.end_time, working_days: a.working_days, grace_minutes: a.grace_minutes, break_minutes: 60 });

module.exports = { DEFAULTS, getSettings, saveSettings, defaultShiftOf };
