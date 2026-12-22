/** Cash registers: opening, closing and cash put in or taken out. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const { resolveBranch } = require('../../inventory/stock.service');
const { isUnrestrictedAdmin } = require('../../orders/onlineOrder.service');

const inBranch = (branch) => ({ OR: [{ branch_id: branch.id }, { branch_id: null, branch_name: branch.name }] });
const openRegister = (tx, branch) => tx.crmPosRegister.findFirst({ where: { status: 'OPEN', ...inBranch(branch) }, orderBy: { id: 'desc' } });

/** Sales per payment type of each register. */
async function salesOf(ids) {
  const { rows } = await crmPool.query(
    `SELECT i.register_id AS id, UPPER(p->>'payment_mode') AS mode, SUM((p->>'amount')::float) AS amount
     FROM "CrmInvoice" i, jsonb_array_elements(COALESCE(i.adjustments->'payments', '[]')) p
     WHERE i.register_id = ANY($1::int[]) AND i.status = 'COMPLETED' GROUP BY 1, 2`,
    [ids]
  );
  const sales = new Map();
  for (const { id, mode, amount } of rows) sales.set(id, { ...sales.get(id), [mode]: money(amount) });
  return sales;
}

async function present(registers) {
  const sales = await salesOf(registers.map((r) => r.id));
  return registers.map((r) => ({
    ...r,
    register_no: `REG-${String(r.id).padStart(4, '0')}`,
    cash_sales: sales.get(r.id)?.CASH || 0,
    upi_sales: sales.get(r.id)?.UPI || 0,
    card_sales: sales.get(r.id)?.CARD || 0,
    cash_difference: r.actual_cash === null ? null : money(r.actual_cash - r.expected_cash),
  }));
}

async function list(query = {}, take = 50) {
  const where = Number(query.branchId) > 0 ? { OR: [{ branch_id: Number(query.branchId) }, { branch_id: null }] } : {};
  return present(await crm.crmPosRegister.findMany({ where, orderBy: { id: 'desc' }, take }));
}

async function findOpen(branchId) {
  if (!branchId) return (await list({}, 200)).find((r) => r.status === 'OPEN') || null;
  const register = await openRegister(crm, await resolveBranch(crm, branchId));
  return register ? (await present([register]))[0] : null;
}

const open = (body, user) =>
  crmTransaction(async (tx) => {
    const input = parseFields(body, {
      register_name: f.string({ max: 80, default: 'Main Till' }),
      branch_id: f.int({ min: 1 }),
      branch_name: f.string({ max: 150 }),
      opening_cash: f.number({ required: true, min: 0 }),
      remarks: f.string({ max: 500, nullable: true }),
      notes: f.string({ max: 500, nullable: true }),
    });
    const unrestricted = isUnrestrictedAdmin(user);
    const trustedBranchId = !unrestricted && user?.branchId ? Number(user.branchId) : input.branch_id || user?.branchId;
    const named = unrestricted && !input.branch_id && input.branch_name
      ? await tx.crmBranch.findFirst({ where: { name: { equals: input.branch_name, mode: 'insensitive' } } })
      : null;
    const branch = named || (await resolveBranch(tx, trustedBranchId));
    await tx.$queryRaw`SELECT id FROM "CrmBranch" WHERE id = ${branch.id} FOR UPDATE`;
    if (await openRegister(tx, branch)) throw conflict(`${branch.name} already has an open register. Close it first.`);
    const openingCash = money(input.opening_cash);
    const remarks = String(input.remarks ?? input.notes ?? '').trim() || null;
    const created = await tx.crmPosRegister.create({
      data: {
        register_name: input.register_name,
        branch_id: branch.id,
        branch_name: branch.name,
        opened_by: user.name,
        opening_cash: openingCash,
        expected_cash: openingCash,
      },
    });
    await tx.crmCashControlLog.create({
      data: {
        register_id: created.id,
        type: 'OPENING_CASH',
        amount: openingCash,
        notes: remarks,
      },
    });
    return created;
  });

async function lockOpen(tx, id) {
  await tx.$queryRaw`SELECT id FROM "CrmPosRegister" WHERE id = ${id} FOR UPDATE`;
  const register = await tx.crmPosRegister.findUnique({ where: { id } });
  if (!register) throw notFound('Register not found');
  if (register.status !== 'OPEN') throw conflict('This register is already closed.');
  return register;
}

const close = (id, body, user) =>
  crmTransaction(async (tx) => {
    const { actual_cash } = parseFields(body, { actual_cash: f.number({ required: true, min: 0 }) });
    await lockOpen(tx, id);
    return tx.crmPosRegister.update({ where: { id }, data: { status: 'CLOSED', actual_cash, closed_by: user.name, closed_at: new Date() } });
  });

const cashControl = (id, body) =>
  crmTransaction(async (tx) => {
    const input = parseFields(body, { type: f.oneOf(['CASH_IN', 'CASH_OUT'], { required: true }), amount: f.number({ required: true, min: 0.01 }), notes: f.string({ max: 1000, nullable: true }) });
    const register = await lockOpen(tx, id);
    const change = input.type === 'CASH_IN' ? input.amount : -input.amount;
    if (register.expected_cash + change < 0) throw badRequest(`Only ₹${money(register.expected_cash)} is in the register.`);
    await tx.crmPosRegister.update({ where: { id }, data: { expected_cash: money(register.expected_cash + change) } });
    return tx.crmCashControlLog.create({ data: { ...input, register_id: id } });
  });

module.exports = { openRegister, list, findOpen, open, close, cashControl };
