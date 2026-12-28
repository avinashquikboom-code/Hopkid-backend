/** Partner registration forms: a public page behind a link, and the answers for HR. */
const crypto = require('crypto');
const { crm } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { searchIn } = require('../../crm/shared/records');
const { orMissing } = require('../shared/access');
const { dayField, dayOf } = require('../shared/day');
const { notifyHr } = require('../shared/notify');

const ORGANIZATIONS = ['School', 'Residential Society', 'Hospital / Clinic', 'Other'];
const INTERESTS = ['Event Collaboration', 'Product Sponsorship', 'Promotional Partnership', 'Discount / Shopping Vouchers', 'Long-term Partnership', 'Other'];
const STATUSES = ['PENDING', 'REVIEWED', 'CONTACTED', 'APPROVED', 'REJECTED'];
const PHONE = { max: 20, pattern: /^\+?[\d\s()-]{10,20}$/, message: 'Please enter a phone number with 10 digits or more.' };

const SURVEY = { title: f.string({ required: true, min: 3, max: 200 }), description: f.string({ max: 1500, nullable: true }), published: f.bool(), expires_day: dayField({ nullable: true }) };
const ANSWERS = {
  organization_type: f.oneOf(ORGANIZATIONS, { required: true }), address: f.string({ required: true, min: 5, max: 500 }), website: f.string({ max: 300 }), designation: f.string({ required: true, max: 120 }), whatsapp: f.string(PHONE),
  interests: f.list({ required: true, of: f.oneOf(INTERESTS), max: 6, message: 'Choose at least one kind of collaboration.' }), participants: f.string({ max: 100 }), preferred_period: f.string({ max: 150 }), event_name: f.string({ max: 200 }), notes: f.string({ max: 2000 }),
  authorized_person: f.string({ required: true, max: 150 }), representative: f.string({ max: 150 }), signature: f.string({ required: true, max: 150 }),
};
const CONTACT = {
  organization: f.string({ required: true, min: 2, max: 200 }), contact_name: f.string({ required: true, min: 2, max: 150 }), mobile: f.string({ required: true, ...PHONE }), email: f.email({ required: true }), city: f.string({ required: true, max: 120 }),
  submission_key: f.string({ max: 64, pattern: /^[\w-]{8,64}$/, message: 'Please load the page again.' }),
};

async function openSurvey(token) {
  const survey = await crm.hrSurvey.findUnique({ where: { token: String(token).slice(0, 64) } });
  if (!survey || !survey.published || (survey.expires_day && survey.expires_day < dayOf(Date.now()))) throw notFound('This form is not open. Please ask for a new link.');
  return survey;
}
const publicForm = async (token) => {
  const { title, description } = await openSurvey(token);
  return { title, description, organization_types: ORGANIZATIONS, interests: INTERESTS };
};

async function submit(token, body) {
  const survey = await openSurvey(token);
  // People never see this field. Programs that fill in every field do.
  if (body?.website_hp) throw badRequest('Please load the page again.');
  if (body?.confirmed !== true) throw badRequest('Please confirm that the details are right.');
  const contact = parseFields(body, CONTACT);
  const answers = parseFields(body, ANSWERS);
  const done = (row) => ({ code: row.code, submitted_at: row.createdAt });
  const find = () => contact.submission_key && crm.hrSurveySubmission.findUnique({ where: { submission_key: contact.submission_key } });
  const before = await find();
  if (before) return done(before);
  try {
    const row = await crm.hrSurveySubmission.create({ data: { survey_id: survey.id, code: `HKP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, ...contact, answers } });
    await notifyHr('engagement', { title: 'New partner form', message: `${row.organization}, ${row.city}` });
    return done(row);
  } catch (err) {
    const same = err.code === 'P2002' && (await find());
    if (same) return done(same);
    throw err;
  }
}

async function list() {
  const rows = await crm.hrSurvey.findMany({ orderBy: { id: 'desc' }, include: { _count: { select: { submissions: true } } } });
  const today = dayOf(Date.now());
  return rows.map(({ _count, ...row }) => ({ ...row, submission_count: _count.submissions, is_open: row.published && (!row.expires_day || row.expires_day >= today) }));
}
const create = (user, body) => crm.hrSurvey.create({ data: { ...parseFields(body, SURVEY), token: crypto.randomBytes(18).toString('base64url'), created_by: user.name } });
const update = (id, body) => orMissing(crm.hrSurvey.update({ where: { id: idOf(id) }, data: parseFields(body, SURVEY, { partial: true }) }), 'Form');
async function remove(id) {
  const surveyId = idOf(id);
  const count = await crm.hrSurveySubmission.count({ where: { survey_id: surveyId } });
  if (count) throw conflict(`This form has ${count} answer${count === 1 ? '' : 's'}. Close it instead of deleting it.`);
  return orMissing(crm.hrSurvey.delete({ where: { id: surveyId } }), 'Form');
}

async function submissions(query, options = {}) {
  const status = String(query.status || '').toUpperCase();
  const where = { ...(query.survey_id ? { survey_id: idOf(query.survey_id) } : {}), ...searchIn(String(query.search || '').slice(0, 100), 'organization', 'contact_name', 'mobile', 'email', 'city', 'code') };
  const [{ rows, meta }, counts] = await Promise.all([
    findPage(crm.hrSurveySubmission, query, { where: { ...where, ...(STATUSES.includes(status) ? { status } : {}) }, include: { survey: { select: { title: true } } }, orderBy: { id: 'desc' }, defaultLimit: 20, maxLimit: 100, ...options }),
    crm.hrSurveySubmission.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ]);
  return { items: rows.map(({ submission_key, ...row }) => row), ...meta, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) };
}
async function reviewSubmission(user, id, body) {
  const row = await crm.hrSurveySubmission.findUnique({ where: { id: idOf(id) } });
  if (!row) throw notFound('Answer not found');
  const input = parseFields(body, { status: f.oneOf(STATUSES), internal_notes: f.string({ max: 2000, nullable: true }) }, { partial: true });
  const history = input.status && input.status !== row.status ? [...row.history, { from: row.status, to: input.status, by: user.name, at: new Date().toISOString() }].slice(-50) : row.history;
  const { submission_key, ...saved } = await crm.hrSurveySubmission.update({ where: { id: row.id }, data: { ...input, history } });
  return saved;
}

module.exports = { publicForm, submit, list, create, update, remove, submissions, reviewSubmission };
