/** What employees ask HR for and change about themselves. Used by /crm/hr/me and by the routes of the old app. */
const { crm, crmTransaction } = require('../../../database');
const { encrypt } = require('../../../common/security/secretBox');
const { f, parseFields } = require('../../../common/validators/fields');
const { badRequest, conflict } = require('../../../common/http/errors');
const { nameOf } = require('../shared/access');
const { dayField, dayOf, assertPeriod } = require('../shared/day');
const { storeFile } = require('../shared/files.service');
const { notifyHr } = require('../shared/notify');
const { FEATURES, BANK_FIELDS, readBox, maskPrivate, upper, featuresOf } = require('../staff/staff.service');
const { forBranch } = require('../engagement/engagement.routes');

const featuresOfEmployee = async (id) => featuresOf(await crm.hrFeatureAccess.findMany({ where: { employee_id: id } }));
const tellHr = (employee, area, title, message) => notifyHr(area, { title, message: `${nameOf(employee)}: ${message}`, branchId: employee.branchId });

/** Replaces the photo and forgets the old one. Without a file the photo is removed. */
async function saveAvatar(employee, userId, upload) {
  const file = upload ? await storeFile({ file: upload, employeeId: employee.id, userId, imagesOnly: true }) : null;
  const id = file?.id ?? null;
  const old = employee.hrProfile?.avatar_file_id;
  await crm.hrProfile.upsert({ where: { employee_id: employee.id }, create: { employee_id: employee.id, avatar_file_id: id }, update: { avatar_file_id: id } });
  if (old) await crm.hrFile.deleteMany({ where: { id: old, employee_id: employee.id } });
  return id;
}

const REMOTE = { from_day: dayField({ required: true }), to_day: dayField(), reason: f.string({ required: true, min: 5, max: 500, message: 'Please say why you want to work remotely.' }) };
async function requestRemoteWork(employee, body) {
  const input = parseFields(body, REMOTE);
  input.to_day = input.to_day || input.from_day;
  assertPeriod(input.from_day, input.to_day, { max: 60 });
  if (input.from_day < dayOf(Date.now())) throw badRequest('Remote work cannot begin in the past.');
  const overlap = await crm.hrRemoteWorkRequest.findFirst({ where: { employee_id: employee.id, status: { in: ['PENDING', 'APPROVED'] }, from_day: { lte: input.to_day }, to_day: { gte: input.from_day } } });
  if (overlap) throw conflict('You already asked for these days.');
  return crm.hrRemoteWorkRequest.create({ data: { employee_id: employee.id, ...input } });
}

async function requestShift(employee, body) {
  const input = parseFields(body, { shift_id: f.int({ required: true, min: 1 }), from_day: dayField({ required: true }), reason: f.string({ required: true, min: 5, max: 500 }) });
  if (input.from_day <= dayOf(Date.now())) throw badRequest('Choose a day from tomorrow on.');
  if (!(await crm.hrShift.findFirst({ where: { id: input.shift_id, active: true, ...forBranch(employee.branchId) } }))) throw badRequest('This shift does not exist.');
  if (await crm.hrShiftRequest.findFirst({ where: { employee_id: employee.id, status: 'PENDING' } })) throw conflict('You already have a request that waits for HR.');
  return crm.hrShiftRequest.create({ data: { employee_id: employee.id, ...input } });
}

const openBank = ({ details_box: box, ...row }) => ({ ...row, details: maskPrivate(readBox(box)) });
async function requestBankChange(employee, body) {
  const { reason } = parseFields(body, { reason: f.string({ max: 300 }) });
  const details = upper(parseFields(body, { ...BANK_FIELDS, account_holder: { ...BANK_FIELDS.account_holder, required: true }, account_number: { ...BANK_FIELDS.account_number, required: true }, ifsc: { ...BANK_FIELDS.ifsc, required: true } }));
  return crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${employee.id} FOR UPDATE`;
    if (await tx.hrBankChangeRequest.findFirst({ where: { employee_id: employee.id, status: 'PENDING' } })) throw conflict('You already have a change that waits for HR.');
    return tx.hrBankChangeRequest.create({ data: { employee_id: employee.id, details_box: encrypt(JSON.stringify(details)), reason: reason ?? null } });
  });
}

async function requestAccess(employee, body) {
  const input = parseFields(body, { feature: f.oneOf(FEATURES, { required: true }), reason: f.string({ required: true, min: 5, max: 500 }), from_day: dayField({ required: true }), to_day: dayField({ required: true }) });
  assertPeriod(input.from_day, input.to_day, { max: 90 });
  if (input.to_day < dayOf(Date.now())) throw badRequest('This period is already over.');
  if ((await featuresOfEmployee(employee.id)).find((r) => r.feature === input.feature).always) throw badRequest('You can already open this part of the app.');
  if (await crm.hrAccessRequest.findFirst({ where: { employee_id: employee.id, feature: input.feature, status: 'PENDING' } })) throw conflict('You already asked for this.');
  return crm.hrAccessRequest.create({ data: { employee_id: employee.id, ...input } });
}

module.exports = { featuresOfEmployee, tellHr, saveAvatar, requestRemoteWork, requestShift, openBank, requestBankChange, requestAccess };
