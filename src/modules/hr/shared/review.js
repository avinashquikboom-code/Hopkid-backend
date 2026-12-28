/** Requests that somebody approves or rejects: leave, corrections, claims, advances and the like. */
const { crm, crmTransaction } = require('../../../database');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { PERSON, staffWhere, withPerson } = require('./access');

const DECISION = { decision: f.oneOf(['APPROVED', 'REJECTED'], { required: true, message: 'Choose to approve or to reject.' }), note: f.string({ max: 500 }) };

const readDecision = (body) => {
  const input = parseFields(body, DECISION);
  if (input.decision === 'REJECTED' && !input.note) throw badRequest('Please say why this is rejected.');
  return input;
};

/**
 * Decides one request exactly once. onApprove and onReject run in the same transaction, so that a
 * leave is never approved without its balance being used.
 */
async function review({ model, id, user, body, name = 'Request', from = ['PENDING'], onApprove, onReject }) {
  const input = readDecision(body);
  return crmTransaction(async (tx) => {
    const where = { id: idOf(id), employee: staffWhere(user) };
    const row = await tx[model].findFirst({ where, include: { employee: { select: { ...PERSON, userId: true } } } });
    if (!row) throw notFound(`${name} not found`);
    // Nobody signs off their own money or leave.
    if (row.employee.userId === user.id) throw forbidden('You cannot decide on your own request.');
    const { count } = await tx[model].updateMany({
      where: { id: row.id, status: { in: from } },
      data: { status: input.decision, reviewed_by_id: user.id, reviewed_by_name: user.name || user.username, reviewed_at: new Date(), review_note: input.note ?? null },
    });
    if (!count) throw conflict(`This request is already ${row.status.toLowerCase()}.`);
    await (input.decision === 'APPROVED' ? onApprove : onReject)?.(tx, row, input);
    const saved = await tx[model].findUnique({ where: { id: row.id }, include: { employee: { select: PERSON } } });
    return withPerson(saved);
  });
}

/** One page of requests of the staff that this user may see, with how many are in each status. */
async function listRequests({ model, user, query, where = {}, include, orderBy = [{ id: 'desc' }], map = (row) => row }) {
  const status = String(query.status || '').toUpperCase();
  const scope = { ...where, employee: staffWhere(user, query) };
  const [{ rows, meta }, counts] = await Promise.all([
    findPage(crm[model], query, { where: { ...scope, ...(status && status !== 'ALL' ? { status } : {}) }, include: { employee: { select: PERSON }, ...include }, orderBy, defaultLimit: 20, maxLimit: 100 }),
    crm[model].groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
  ]);
  return { items: rows.map((row) => map(withPerson(row))), ...meta, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) };
}

async function listMine({ model, employee, query, where = {}, include, orderBy = [{ id: 'desc' }], map = (row) => row }) {
  const status = String(query.status || '').toUpperCase();
  const { rows, meta } = await findPage(crm[model], query, { where: { ...where, employee_id: employee.id, ...(status && status !== 'ALL' ? { status } : {}) }, include, orderBy, defaultLimit: 20, maxLimit: 100 });
  return { items: rows.map(map), ...meta };
}

/** Takes back a request of one's own that nobody has decided on yet. */
async function cancelMine({ model, employee, id, name = 'Request' }) {
  const row = await crm[model].findFirst({ where: { id: idOf(id), employee_id: employee.id } });
  if (!row) throw notFound(`${name} not found`);
  const { count } = await crm[model].updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  if (!count) throw conflict(`This request is already ${row.status.toLowerCase()}.`);
  return { ...row, status: 'CANCELLED' };
}

module.exports = { review, listRequests, listMine, cancelMine };
