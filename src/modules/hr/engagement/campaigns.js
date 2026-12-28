/** Announcements to the app of many employees, now or later. */
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { pushSoon } = require('../shared/push');
const { ACTIVE, STAFF, PERSON, staffWhere, branchOf, withPerson } = require('../shared/access');

const TYPES = ['ANNOUNCEMENT', 'EVENT', 'REMINDER', 'CELEBRATION', 'POLICY'];
const AUDIENCES = ['ALL', 'BRANCH', 'DEPARTMENT', 'EMPLOYEES'];
const FIELDS = { title: f.string({ required: true, max: 150 }), message: f.string({ required: true, max: 2000 }), type: f.oneOf(TYPES), audience: f.object(), scheduled_at: f.date({ nullable: true }), image_file_id: f.string({ max: 40, nullable: true }), link: f.string({ max: 500, nullable: true, pattern: /^https:\/\/[^\s]+$/, message: 'A link starts with https://' }) };

/** The audience is kept as it was chosen, so that a campaign for a store also reaches who joins until then. */
function readAudience(user, audience = {}) {
  const input = parseFields(audience, { type: f.oneOf(AUDIENCES, { default: 'ALL' }), ids: f.list({ of: f.int({ min: 1 }), max: 1000, default: [] }), names: f.list({ of: f.string({ max: 100 }), max: 100, default: [] }) });
  const own = branchOf(user);
  if (own && input.type === 'ALL') return { type: 'BRANCH', ids: [own], names: [] };
  if (own && input.type === 'BRANCH' && input.ids.some((id) => id !== own)) throw forbidden('You can only write to your own store.');
  if (['BRANCH', 'EMPLOYEES'].includes(input.type) && !input.ids.length) throw badRequest('Choose who gets this message.');
  if (input.type === 'DEPARTMENT' && !input.names.length) throw badRequest('Choose at least one department.');
  return { ...input, ...(own ? { own_branch: own } : {}) };
}
const whereOf = ({ type, ids = [], names = [], own_branch: own }) => ({
  AND: [{ ...STAFF, status: ACTIVE }, ...(own ? [{ branchId: own }] : []), ...(type === 'BRANCH' ? [{ branchId: { in: ids } }] : type === 'EMPLOYEES' ? [{ id: { in: ids } }] : type === 'DEPARTMENT' ? [{ department: { in: names } }] : [])],
});

/** Sends a campaign exactly once, also when two servers look at the same time. */
async function send(id, from = ['DRAFT', 'SCHEDULED']) {
  const sent = await crmTransaction(async (tx) => {
    const { count } = await tx.hrCampaign.updateMany({ where: { id, status: { in: from } }, data: { status: 'SENT', sent_at: new Date() } });
    if (!count) throw conflict('This campaign was already sent.');
    const row = await tx.hrCampaign.findUnique({ where: { id } });
    const people = await tx.crmEmployee.findMany({ where: whereOf(row.audience), select: { id: true } });
    if (people.length) await tx.hrNotification.createMany({ data: people.map((p) => ({ employee_id: p.id, campaign_id: id, category: 'CAMPAIGN', title: row.title, body: row.message, target_type: 'campaign', target_id: id })) });
    return tx.hrCampaign.update({ where: { id }, data: { recipient_count: people.length } });
  });
  pushSoon();
  return sent;
}
async function sendDue() {
  const due = await crm.hrCampaign.findMany({ where: { status: 'SCHEDULED', scheduled_at: { lte: new Date() } }, select: { id: true }, take: 20 });
  for (const { id } of due) await send(id, ['SCHEDULED']).catch((err) => { if (err.statusCode !== 409) throw err; });
  return due.length;
}

/** A store manager sees the campaigns that were made for the own store only. */
const visibleTo = (user, row) => !branchOf(user) || row.audience.own_branch === branchOf(user) || (row.audience.type === 'BRANCH' && row.audience.ids.every((id) => id === branchOf(user)));

async function list(user, query) {
  const status = String(query.status || '').toUpperCase();
  const own = branchOf(user);
  const where = {
    ...(['DRAFT', 'SCHEDULED', 'SENT'].includes(status) ? { status } : {}),
    ...(own ? { OR: [{ audience: { path: ['own_branch'], equals: own } }, { AND: [{ audience: { path: ['type'], equals: 'BRANCH' } }, { audience: { path: ['ids'], equals: [own] } }] }] } : {}),
  };
  const { rows, meta } = await findPage(crm.hrCampaign, query, { where, orderBy: { id: 'desc' }, defaultLimit: 20, maxLimit: 100 });
  const read = new Map((await crm.hrNotification.groupBy({ by: ['campaign_id'], where: { campaign_id: { in: rows.map((r) => r.id) }, read_at: { not: null } }, _count: { _all: true } })).map((r) => [r.campaign_id, r._count._all]));
  return { items: rows.map((row) => ({ ...row, read_count: read.get(row.id) || 0 })), ...meta };
}
async function find(user, id) {
  const row = await crm.hrCampaign.findUnique({ where: { id: idOf(id) } });
  if (!row || !visibleTo(user, row)) throw notFound('Campaign not found');
  return row;
}
const statusOf = (input) => ({ status: input.scheduled_at ? 'SCHEDULED' : 'DRAFT' });
const checkTime = (at) => {
  if (at && at <= new Date()) throw badRequest('Choose a time in the future, or send it now.');
};
async function create(user, body) {
  const input = parseFields(body, FIELDS);
  checkTime(input.scheduled_at);
  const row = await crm.hrCampaign.create({ data: { ...input, audience: readAudience(user, input.audience), ...statusOf(input), created_by: user.name } });
  return body?.send_now === true ? send(row.id) : row;
}
async function update(user, id, body) {
  const row = await find(user, id);
  const input = parseFields(body, FIELDS, { partial: true });
  checkTime(input.scheduled_at);
  if (input.audience) input.audience = readAudience(user, input.audience);
  const { count } = await crm.hrCampaign.updateMany({ where: { id: row.id, status: { not: 'SENT' } }, data: { ...input, ...(input.scheduled_at !== undefined ? statusOf(input) : {}) } });
  if (!count) throw conflict('A campaign that was sent cannot be changed.');
  return find(user, id);
}
const sendNow = async (user, id) => send((await find(user, id)).id);
async function remove(user, id) {
  const row = await find(user, id);
  return crm.hrCampaign.delete({ where: { id: row.id } });
}
/** Who got a campaign, and who opened it. */
async function recipients(user, id, query) {
  const row = await find(user, id);
  const where = { campaign_id: row.id, employee: staffWhere(user, query), ...(query.read === 'yes' ? { read_at: { not: null } } : query.read === 'no' ? { read_at: null } : {}) };
  const { rows, meta } = await findPage(crm.hrNotification, query, { where, select: { id: true, read_at: true, pushed_at: true, employee: { select: PERSON } }, orderBy: { id: 'asc' }, defaultLimit: 20, maxLimit: 100 });
  return { items: rows.map(withPerson), ...meta };
}
const audienceSize = async (user, body) => crm.crmEmployee.count({ where: { AND: [whereOf(readAudience(user, body?.audience)), staffWhere(user)] } });

module.exports = { TYPES, list, create, update, sendNow, sendDue, remove, recipients, audienceSize };
