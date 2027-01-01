/** Decisions of HR as the old app sends them. */
const { f, parseFields } = require('../../common/validators/fields');
const { crm } = require('../../database');
const { decide } = require('../hr/decisions');

const DECISION = { status: f.oneOf(['APPROVED', 'REJECTED'], { required: true, message: 'Choose to approve or to reject.' }), reviewNote: f.string({ max: 500 }) };
const decision = (body) => {
  const { status, reviewNote } = parseFields(body, DECISION);
  // The old app lets HR reject without a reason, but the person should see one.
  return { decision: status, note: reviewNote || (status === 'REJECTED' ? 'Rejected by HR' : undefined) };
};

/** The app sends a decision again when it got no answer. The same decision twice is no mistake. */
async function decideOnce(req, kind, model, id, body) {
  try {
    return await decide(req, kind, id, body);
  } catch (err) {
    const row = err.statusCode === 409 && (await crm[model].findUnique({ where: { id: Number(id) } }));
    if (row?.status !== body.decision) throw err;
    return row;
  }
}

module.exports = { decision, decideOnce };
