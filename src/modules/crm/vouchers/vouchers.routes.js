/** Gift vouchers. How they are spent is in modules/coupons/voucher.service. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { findVoucher, statusOf } = require('../../coupons/voucher.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, searchIn, findOr404 } = require('../shared/records');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('gift_cards', action)];

const FIELDS = {
  code: f.string({ required: true, max: 40, pattern: /^[A-Za-z0-9_-]+$/, message: 'Voucher codes can only have letters, numbers, - and _.' }),
  title: f.string({ max: 150, nullable: true }),
  style_name: f.string({ max: 150, nullable: true }),
  initial_value: f.number({ required: true, min: 1 }),
  balance_value: f.number({ min: 0 }),
  min_bill_amount: f.number({ min: 0 }),
  expiry_date: f.string({ nullable: true, pattern: /^\d{4}-\d{2}-\d{2}/, message: 'The expiry date is not valid.' }),
  status: f.string({ max: 20 }),
};
/** The list shows what applies today, so EXPIRED and REDEEMED may come back from the form. They are never stored by hand. */
const toVoucher = (v) => ({ ...v, status: statusOf(v) });

function read(body, current) {
  const { status, ...data } = parseFields(body, FIELDS, { partial: Boolean(current) });
  if (data.code) data.code = data.code.toUpperCase();
  if (!current && data.balance_value === undefined) data.balance_value = data.initial_value;
  const next = { ...current, ...data };
  if (next.balance_value > next.initial_value) throw badRequest('The balance cannot be more than the value of the voucher.');
  const cancelled = ['CANCELLED', 'INACTIVE'].includes(String(status || '').toUpperCase());
  return { ...data, ...(status ? { active: cancelled ? 0 : 1 } : {}), status: cancelled ? 'CANCELLED' : next.balance_value > 0 ? 'ACTIVE' : 'REDEEMED' };
}

async function assertCodeFree(code, exceptId) {
  const clash = code && (await findVoucher(code));
  if (clash && clash.id !== exceptId) throw conflict(`The voucher code ${code} already exists.`, { code: 'DUPLICATE' });
}
const audit = (req, action, v, verb) => recordCrmAudit({ req, action, module: 'Gift Cards', entityType: 'CrmVoucher', entityId: v.id, description: `${verb} voucher ${v.code}` });
const find = (req) => findOr404(crm.crmVoucher, { id: idOf(req.params.id) }, 'Voucher');

router.get('/', can('canView'), handle(async (req, res) => res.json(await listItems(crm.crmVoucher, req.query, { where: searchIn(req.query.search, 'code', 'title'), map: toVoucher }))));
router.post('/', can('canCreate'), handle(async (req, res) => {
  const data = read(req.body);
  await assertCodeFree(data.code);
  const item = await crm.crmVoucher.create({ data });
  await audit(req, 'CREATE', item, 'Created');
  return res.status(201).json({ item: toVoucher(item) });
}));
router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const current = await find(req);
  const data = read(req.body, current);
  await assertCodeFree(data.code, current.id);
  const item = await crm.crmVoucher.update({ where: { id: current.id }, data });
  await audit(req, 'UPDATE', item, 'Updated');
  return res.json({ item: toVoucher(item) });
}));
router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const voucher = await find(req);
  if (voucher.balance_value < voucher.initial_value) throw conflict('This voucher has been used and cannot be deleted. Cancel it instead.');
  await crm.crmVoucher.delete({ where: { id: voucher.id } });
  await audit(req, 'DELETE', voucher, 'Deleted');
  return res.json({ ok: true });
}));

module.exports = router;
