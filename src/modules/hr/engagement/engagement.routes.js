const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { notFound } = require('../../../common/http/errors');
const { can, audit, branchOf, readBranch } = require('../shared/access');
const { dayField } = require('../shared/day');
const { readUpload, storeFile } = require('../shared/files.service');
const { testPush } = require('../shared/push');
const campaigns = require('./campaigns');
const { upcomingBirthdays, wishNow } = require('./greetings');
const surveys = require('./surveys');

const router = express.Router();

// Policies and shift guidelines -------------------------------------------------------------------

const KINDS = ['POLICY', 'SHIFT_RULE'];
const GUIDELINE = {
  kind: f.oneOf(KINDS, { required: true }), title: f.string({ required: true, max: 200 }), category: f.string({ max: 60, default: 'GENERAL' }), content: f.string({ required: true, max: 20000 }), branch_id: f.int({ min: 1, nullable: true }),
  effective_day: dayField({ nullable: true }), priority: f.int({ min: 0, max: 100 }), active: f.bool(),
};
const forBranch = (branch) => (branch ? { OR: [{ branch_id: null }, { branch_id: branch }] } : {});
const findGuideline = async (req) => {
  const own = branchOf(req.crmUser);
  const row = await crm.hrGuideline.findFirst({ where: { id: idOf(req.params.id), ...(own ? { branch_id: own } : {}) } });
  if (!row) throw notFound('Guideline not found');
  return row;
};
const readGuideline = async (req, options) => {
  const input = parseFields(req.body, GUIDELINE, options);
  // What a store manager writes counts for the own store only.
  if (branchOf(req.crmUser)) input.branch_id = branchOf(req.crmUser);
  else if (input.branch_id) input.branch_id = await readBranch(req.crmUser, input.branch_id);
  return input;
};
router.get('/guidelines', can('engagement'), handle(async (req, res) => {
  const kind = String(req.query.kind || '').toUpperCase();
  const items = await crm.hrGuideline.findMany({ where: { ...(KINDS.includes(kind) ? { kind } : {}), ...forBranch(branchOf(req.crmUser)) }, orderBy: [{ priority: 'desc' }, { id: 'desc' }] });
  return res.json({ items });
}));
router.post('/guidelines', can('engagement', 'canCreate'), handle(async (req, res) => {
  const item = await crm.hrGuideline.create({ data: await readGuideline(req) });
  await audit(req, 'CREATE', 'HrGuideline', item.id, `Added ${item.title}`);
  return res.status(201).json({ item });
}));
router.put('/guidelines/:id', can('engagement', 'canEdit'), handle(async (req, res) => {
  const row = await findGuideline(req);
  const item = await crm.hrGuideline.update({ where: { id: row.id }, data: await readGuideline(req, { partial: true }) });
  await audit(req, 'UPDATE', 'HrGuideline', item.id, `Changed ${item.title}`);
  return res.json({ item });
}));
router.delete('/guidelines/:id', can('engagement', 'canDelete'), handle(async (req, res) => {
  const row = await findGuideline(req);
  await crm.hrGuideline.delete({ where: { id: row.id } });
  await audit(req, 'DELETE', 'HrGuideline', row.id, `Deleted ${row.title}`);
  return res.json({ success: true });
}));

// Campaigns ---------------------------------------------------------------------------------------

router.get('/campaigns', can('engagement'), handle(async (req, res) => res.json(await campaigns.list(req.crmUser, req.query))));
router.post('/campaigns/audience', can('engagement'), handle(async (req, res) => res.json({ count: await campaigns.audienceSize(req.crmUser, req.body) })));
router.post('/campaigns', can('engagement', 'canCreate'), handle(async (req, res) => {
  const item = await campaigns.create(req.crmUser, req.body);
  await audit(req, item.status === 'SENT' ? 'SEND' : 'CREATE', 'HrCampaign', item.id, `${item.status === 'SENT' ? `Sent to ${item.recipient_count} people` : 'Wrote'}: ${item.title}`);
  return res.status(201).json({ item });
}));
router.post('/campaigns/images', can('engagement', 'canCreate'), readUpload, handle(async (req, res) => res.status(201).json({ item: await storeFile({ file: req.file, userId: req.crmUser.id, imagesOnly: true }) })));
router.get('/campaigns/birthdays', can('engagement'), handle(async (req, res) => res.json({ items: await upcomingBirthdays(req.crmUser) })));
router.post('/campaigns/birthdays', can('engagement', 'canCreate'), handle(async (req, res) => {
  const result = await wishNow(req.crmUser, parseFields(req.body, { title: f.string({ max: 150 }), message: f.string({ max: 1000 }) }));
  await audit(req, 'SEND', 'HrCampaign', null, `Sent ${result.sent} birthday wishes`);
  return res.json(result);
}));
router.post('/campaigns/test-push', can('engagement', 'canCreate'), handle(async (req, res) => res.json(await testPush(req.crmUser))));
router.get('/campaigns/:id/recipients', can('engagement'), handle(async (req, res) => res.json(await campaigns.recipients(req.crmUser, req.params.id, req.query))));
router.put('/campaigns/:id', can('engagement', 'canEdit'), handle(async (req, res) => {
  const item = await campaigns.update(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrCampaign', item.id, `Changed ${item.title}`);
  return res.json({ item });
}));
router.post('/campaigns/:id/send', can('engagement', 'canCreate'), handle(async (req, res) => {
  const item = await campaigns.sendNow(req.crmUser, req.params.id);
  await audit(req, 'SEND', 'HrCampaign', item.id, `Sent to ${item.recipient_count} people: ${item.title}`);
  return res.json({ item });
}));
router.delete('/campaigns/:id', can('engagement', 'canDelete'), handle(async (req, res) => {
  const row = await campaigns.remove(req.crmUser, req.params.id);
  await audit(req, 'DELETE', 'HrCampaign', row.id, `Deleted ${row.title}`);
  return res.json({ success: true });
}));

// Partner forms -------------------------------------------------------------------------------------

router.get('/surveys', can('engagement'), handle(async (_req, res) => res.json({ items: await surveys.list() })));
router.post('/surveys', can('engagement', 'canCreate'), handle(async (req, res) => {
  const item = await surveys.create(req.crmUser, req.body);
  await audit(req, 'CREATE', 'HrSurvey', item.id, `Added the form ${item.title}`);
  return res.status(201).json({ item });
}));
router.get('/surveys/submissions', can('engagement'), handle(async (req, res) => res.json(await surveys.submissions(req.query))));
router.get('/surveys/submissions/export', can('engagement'), handle(async (req, res) => {
  const { items } = await surveys.submissions({ ...req.query, page: 1, limit: 5000 }, { maxLimit: 5000 });
  await audit(req, 'EXPORT', 'HrSurveySubmission', null, 'Exported the partner forms');
  return sendCsv(res, 'partner-forms', [
    ['Code', (r) => r.code], ['Date', (r) => r.createdAt], ['Status', (r) => r.status], ['Organization', (r) => r.organization], ['Type', (r) => r.answers.organization_type], ['City', (r) => r.city], ['Contact', (r) => r.contact_name], ['Designation', (r) => r.answers.designation],
    ['Mobile', (r) => r.mobile], ['Email', (r) => r.email], ['Interests', (r) => (r.answers.interests || []).join(', ')], ['Notes', (r) => r.answers.notes],
  ], items);
}));
router.patch('/surveys/submissions/:id', can('engagement', 'canEdit'), handle(async (req, res) => {
  const item = await surveys.reviewSubmission(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrSurveySubmission', item.id, `Changed the partner form ${item.code}`);
  return res.json({ item });
}));
router.put('/surveys/:id', can('engagement', 'canEdit'), handle(async (req, res) => {
  const item = await surveys.update(req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrSurvey', item.id, `Changed the form ${item.title}`);
  return res.json({ item });
}));
router.delete('/surveys/:id', can('engagement', 'canDelete'), handle(async (req, res) => {
  const item = await surveys.remove(req.params.id);
  await audit(req, 'DELETE', 'HrSurvey', item.id, `Deleted the form ${item.title}`);
  return res.json({ success: true });
}));

module.exports = { router, forBranch };
