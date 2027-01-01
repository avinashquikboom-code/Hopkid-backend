/** What the routes of the old HRM app have in common. The rules themselves live in modules/hr. */
const crypto = require('crypto');
const env = require('../../config/env');
const { crm } = require('../../database');
const { badRequest, forbidden, unauthorized } = require('../../common/http/errors');
const { SUPER_ADMIN, authenticateCrm } = require('../crm/middleware/crmAuth');
const { requireEmployee } = require('../hr/shared/access');
const { dayOf, isDay, monthRange, readMonth } = require('../hr/shared/day');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { storeFile } = require('../hr/shared/files.service');
const { featuresOfEmployee } = require('../hr/me/me.service');

// Who is asking ---------------------------------------------------------------------------------

const isHr = ({ roleName, permissions }) => roleName === SUPER_ADMIN || Object.entries(permissions || {}).some(([area, rights]) => area.startsWith('hr_') && rights?.canView === true);

/** The role names of the old app. They choose which screens it shows and give no rights here. */
function roleOf(user, employee) {
  if (user.roleName === SUPER_ADMIN) return 'SUPER_ADMIN';
  const work = `${employee?.designation || ''}`.toLowerCase();
  if (/(store|branch|shop|showroom).*manager/.test(work)) return 'STORE_MANAGER';
  if (isHr(user)) return 'HR';
  if (work.includes('sales')) return 'SALESMAN';
  return work.includes('helper') ? 'HELPER' : 'EMPLOYEE';
}

/**
 * The old app opens downloads in the browser of the phone, with the token in the address. It is only
 * accepted on those routes, and is taken out of the address before that reaches the logs.
 */
const tokenInAddress = (req, _res, next) => {
  // The app writes "?month=2027-01?token=…" as well.
  for (const [key, value] of Object.entries(req.query)) {
    const [, before, hidden] = /^(.*?)\?token=(.+)$/.exec(String(value)) || [];
    if (hidden) Object.assign(req.query, { [key]: before, token: hidden });
  }
  const { token } = req.query;
  if (typeof token === 'string' && token) {
    req.originalUrl = req.originalUrl.replace(/([?&]token=|%3Ftoken=)[^&]*/g, '$1hidden');
    req.url = req.url.replace(/([?&]token=|%3Ftoken=)[^&]*/g, '$1hidden');
    if (!req.headers.authorization) req.headers.authorization = `Bearer ${token}`;
  }
  next();
};

const signedIn = authenticateCrm;
const hrOnly = (req, _res, next) => next(isHr(req.crmUser) ? undefined : forbidden('This page is for HR.'));
const employeeOnly = [signedIn, requireEmployee];

/** HR can close parts of the app for a person. */
const feature = (name) => async (req, _res, next) => {
  try {
    const open = (await featuresOfEmployee(req.employee.id)).some((row) => row.feature === name && row.enabled);
    next(open ? undefined : forbidden('HR has closed this part of the app for you.', { code: 'FEATURE_CLOSED' }));
  } catch (err) {
    next(err);
  }
};
/** An employee with this part of the app open. */
const mine = (name) => [...employeeOnly, ...(name ? [feature(name)] : [])];
const changes = rateLimit({ max: 60, by: (req) => req.crmUser.id });

/** Our forms want a reason of five letters. The old app takes any. */
const reasonOf = (text, what) => {
  const reason = String(text ?? '').trim();
  return reason && reason.length < 5 ? `${what}: ${reason}` : reason;
};

// Pages -----------------------------------------------------------------------------------------

const whole = (value, fallback) => (Number.isFinite(Number(value)) && value !== '' && value !== null ? Math.trunc(Number(value)) : fallback);
/** limit with offset, or limit with page. Lists never come back whole. */
function pageOf(query = {}, { limit: standard = 30, max = 100 } = {}) {
  const limit = Math.min(max, Math.max(1, whole(query.limit ?? query.pageSize, standard)));
  const page = Math.max(1, whole(query.page, 1));
  const offset = Math.min(1e6, Math.max(0, whole(query.offset, (page - 1) * limit)));
  return { limit, offset, skip: offset, take: limit };
}
const pagination = ({ limit, offset }, total) => ({ total, limit, offset, page: Math.floor(offset / limit) + 1, totalPages: Math.max(1, Math.ceil(total / limit)), hasMore: offset + limit < total });

async function listOf(model, query, { limit, max, ...args }) {
  const paging = pageOf(query, { limit, max });
  const [rows, total] = await Promise.all([crm[model].findMany({ ...args, skip: paging.skip, take: paging.take }), crm[model].count({ where: args.where })]);
  return { rows, total, pagination: pagination(paging, total) };
}

/** Requests for HR, or tasks. The app loads only one page, so what still waits comes first and is never cut off by what is done. */
async function requestsOf(model, query, { where, limit = 100, orderBy = { id: 'desc' }, waitsWhen = { status: 'PENDING' }, ...args }) {
  const status = String(query.status || 'ALL').trim().toUpperCase();
  if (status !== 'ALL') return listOf(model, query, { ...args, where: { ...where, status }, orderBy, limit });
  const paging = pageOf(query, { limit });
  const [waits, done] = [{ AND: [where, waitsWhen] }, { AND: [where, { NOT: waitsWhen }] }];
  const [waiting, finished] = await Promise.all([crm[model].count({ where: waits }), crm[model].count({ where: done })]);
  const rows = paging.skip < waiting ? await crm[model].findMany({ ...args, where: waits, orderBy, skip: paging.skip, take: paging.take }) : [];
  if (rows.length < paging.take) rows.push(...(await crm[model].findMany({ ...args, where: done, orderBy, skip: Math.max(0, paging.skip - waiting), take: paging.take - rows.length })));
  return { rows, total: waiting + finished, pagination: pagination(paging, waiting + finished) };
}

// Dates -----------------------------------------------------------------------------------------

/** The old app reads every date as a moment. */
const moment = (day) => (day ? `${day}T00:00:00.000Z` : null);
const iso = (value) => (value ? new Date(value).toISOString() : null);
/** A day of a request: 2027-01-31, or a moment, which counts as the day it is in India. */
const dayFrom = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value);
  if (isDay(text)) return text;
  // Moments without a zone were written by the clock of the phone, which shows the time in India.
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(text)) return text.slice(0, 10);
  const time = Date.parse(text);
  return Number.isNaN(time) ? text : dayOf(time);
};
const monthOf = (query = {}) => {
  // Some screens send month as 2027-01.
  const joined = /^(\d{4})-(\d{1,2})$/.exec(String(query.month ?? ''));
  return readMonth(joined ? { year: joined[1], month: joined[2] } : { year: query.year || undefined, month: query.month || undefined });
};
const periodOfMonth = (query) => {
  const month = monthOf(query);
  return { ...month, ...monthRange(month.year, month.month) };
};

// Files -----------------------------------------------------------------------------------------

const LINK_DAYS = 7;
const DAY_S = 86400;
const signatureOf = (id, until) => crypto.createHmac('sha256', env.crmJwtSecret).update(`old-app-file:${id}:${until}`).digest('hex').slice(0, 40);

/** Pictures are shown without a sign-in header, so their address carries a signature that ends after a week. */
function fileUrl(req, id) {
  if (!id) return null;
  // The same address for a whole day, so that phones can keep the picture.
  const until = (Math.floor(Date.now() / 1000 / DAY_S) + LINK_DAYS) * DAY_S;
  return `${env.publicApiUrl || `${req.protocol}://${req.get('host')}`}/api/files/${id}?until=${until}&key=${signatureOf(id, until)}`;
}
function assertFileKey(id, { until, key }) {
  const right = Buffer.from(signatureOf(id, String(until)));
  const given = Buffer.from(String(key || ''));
  if (given.length !== right.length || !crypto.timingSafeEqual(given, right) || Number(until) * 1000 < Date.now()) throw unauthorized('This link is no longer valid.');
}

/** Keeps a photo or paper that came as "data:image/jpeg;base64,…". Returns the id of the file. */
async function keepFile(text, { employee, userId, name = 'file', imagesOnly = false }) {
  const buffer = Buffer.from(String(text || '').replace(/^data:[\w/+.-]+;base64,/, ''), 'base64');
  if (!buffer.length) throw badRequest('The file could not be read.');
  if (buffer.length > 5 * 1024 * 1024) throw badRequest('Files can be at most 5 MB.');
  return (await storeFile({ file: { buffer, size: buffer.length, originalname: name }, employeeId: employee.id, userId, imagesOnly })).id;
}

module.exports = {
  reasonOf, keepFile,
  isHr, roleOf, tokenInAddress, signedIn, hrOnly, employeeOnly, feature, mine, changes, pageOf, pagination, listOf, requestsOf, moment, iso, dayFrom, monthOf, periodOfMonth, fileUrl, assertFileKey,
};
