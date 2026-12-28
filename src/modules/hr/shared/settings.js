/** The HR settings, kept as one CrmSetting. What was never saved has the default below. */
const { crm } = require('../../../database');
const { f, parseFields } = require('../../../common/validators/fields');
const { badRequest } = require('../../../common/http/errors');
const { timeField } = require('./day');

const KEY = 'hr';
const DEFAULTS = {
  attendance: { geofence: true, punch_radius_m: 50, full_day_hours: 8, half_day_hours: 4, start_time: '10:00', end_time: '19:00', grace_minutes: 15, working_days: [1, 2, 3, 4, 5, 6] },
  leave: { casual: 12, sick: 10, earned: 15, paid_days_per_month: 4 },
  payroll: { default_commission_percent: 0 },
};

const FIELDS = {
  attendance: {
    geofence: f.bool(),
    punch_radius_m: f.int({ min: 10, max: 5000 }),
    full_day_hours: f.number({ min: 1, max: 16 }),
    half_day_hours: f.number({ min: 0.5, max: 12 }),
    start_time: timeField(),
    end_time: timeField(),
    grace_minutes: f.int({ min: 0, max: 240 }),
    working_days: f.list({ of: f.int({ min: 1, max: 7 }), max: 7 }),
  },
  leave: { casual: f.number({ min: 0, max: 365 }), sick: f.number({ min: 0, max: 365 }), earned: f.number({ min: 0, max: 365 }), paid_days_per_month: f.number({ min: 0, max: 31 }) },
  payroll: { default_commission_percent: f.number({ min: 0, max: 100 }) },
};
const SECTIONS = Object.keys(DEFAULTS);

async function getSettings(tx = crm) {
  const row = await tx.crmSetting.findUnique({ where: { key: KEY } });
  return Object.fromEntries(SECTIONS.map((section) => [section, { ...DEFAULTS[section], ...(row?.value?.[section] || {}) }]));
}

async function saveSettings(body = {}) {
  const current = await getSettings();
  const value = Object.fromEntries(SECTIONS.map((section) => [section, { ...current[section], ...parseFields(body[section], FIELDS[section], { partial: true }) }]));
  if (value.attendance.half_day_hours >= value.attendance.full_day_hours) throw badRequest('A half day must be shorter than a full day.');
  if (!value.attendance.working_days.length) throw badRequest('Choose at least one working day.');
  await crm.crmSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return value;
}

/** Counts for people without a shift of their own. */
const defaultShiftOf = ({ attendance: a }) => ({ name: 'General', start_time: a.start_time, end_time: a.end_time, working_days: a.working_days, grace_minutes: a.grace_minutes, break_minutes: 60 });

module.exports = { DEFAULTS, getSettings, saveSettings, defaultShiftOf };
