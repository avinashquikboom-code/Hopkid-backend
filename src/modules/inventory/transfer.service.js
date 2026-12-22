/**
 * Stock transfers between branches. A transfer is DRAFT, then IN_TRANSIT (stock has left the
 * source), then COMPLETED (stock arrived), or CANCELLED. The CRM moves stock in one step.
 */
const { crmTransaction } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { documentNumber, todayIso } = require('../../common/utils/documentNumber');
const stock = require('./stock.service');

const stockLines = (items) => items.map((i) => ({ variantId: i.variant_id, qty: i.qty }));
const infoOf = (transfer, actor) => ({ reference: transfer.transfer_no, referenceType: 'STOCK_TRANSFER', actor });

async function describeItems(tx, lines) {
  if (!lines.length) throw badRequest('Add at least one item to transfer.');
  const variants = await stock.lockVariants(tx, lines.map((l) => l.variantId));
  return lines.map(({ variantId, qty }) => {
    if (!Number.isInteger(qty) || qty < 1) throw badRequest('Transfer quantities must be whole numbers above zero.');
    const variant = variants.get(variantId);
    return { variant_id: variant.id, item_code: variant.item_code, product_name: variant.product_name, size_name: variant.size_name, color_name: variant.color_name, qty };
  });
}

async function openTransfer(tx, { fromBranchId, toBranchId, lines, reference, notes, actor, status }) {
  if (!fromBranchId || !toBranchId) throw badRequest('Choose the branch to send from and the branch to send to.');
  const [from, to] = [await stock.resolveBranch(tx, fromBranchId), await stock.resolveBranch(tx, toBranchId)];
  if (from.id === to.id) throw badRequest('Choose two different branches.');
  const items = await describeItems(tx, lines);
  const transfer = await tx.crmStockTransfer.create({
    data: {
      transfer_no: documentNumber('TRF'),
      transfer_date: todayIso(),
      from_branch_id: from.id,
      from_branch_name: from.name,
      to_branch_id: to.id,
      to_branch_name: to.name,
      items,
      total_qty: items.reduce((sum, i) => sum + i.qty, 0),
      reference,
      notes,
      created_by: actor,
      status,
    },
  });
  return { transfer, from, to };
}

/** Moves stock at once and records it as a finished transfer. */
async function transferNow(tx, input) {
  const { transfer, from, to } = await openTransfer(tx, { ...input, status: 'COMPLETED' });
  await stock.transferStock(tx, { lines: stockLines(transfer.items), from, to, info: infoOf(transfer, input.actor) });
  return tx.crmStockTransfer.update({ where: { id: transfer.id }, data: { received_at: new Date() } });
}

async function send(tx, transfer, actor) {
  const from = await stock.resolveBranch(tx, transfer.from_branch_id);
  await stock.removeStock(tx, { lines: stockLines(transfer.items), branch: from, info: { ...infoOf(transfer, actor), type: stock.MOVEMENT.TRANSFER_OUT } });
  return tx.crmStockTransfer.update({ where: { id: transfer.id }, data: { status: 'IN_TRANSIT' } });
}

const createDraft = (input) =>
  crmTransaction(async (tx) => {
    const { transfer } = await openTransfer(tx, { ...input, status: 'DRAFT' });
    return input.submit ? send(tx, transfer, input.actor) : transfer;
  });

async function lockTransfer(tx, id, statuses, step) {
  await tx.$queryRaw`SELECT id FROM "CrmStockTransfer" WHERE id = ${id} FOR UPDATE`;
  const transfer = await tx.crmStockTransfer.findUnique({ where: { id } });
  if (!transfer) throw notFound('Stock transfer not found.');
  if (!statuses.includes(transfer.status)) throw conflict(`A transfer that is ${transfer.status.toLowerCase().replace('_', ' ')} cannot be ${step}.`);
  return transfer;
}

const submit = (id, actor) => crmTransaction(async (tx) => send(tx, await lockTransfer(tx, id, ['DRAFT'], 'sent'), actor));

/** received: Map of variant id -> quantity. What is missing was lost on the way and stays out of stock. */
const receive = (id, { received = new Map(), notes, actor }) =>
  crmTransaction(async (tx) => {
    const transfer = await lockTransfer(tx, id, ['IN_TRANSIT'], 'received');
    const items = transfer.items.map((item) => {
      const qty = received.get(item.variant_id) ?? item.qty;
      if (qty < 0 || qty > item.qty) throw badRequest(`Between 0 and ${item.qty} of ${item.item_code} can be received.`);
      return { ...item, received_qty: qty };
    });
    const lines = items.filter((i) => i.received_qty > 0).map((i) => ({ variantId: i.variant_id, qty: i.received_qty }));
    const to = await stock.resolveBranch(tx, transfer.to_branch_id);
    if (lines.length) await stock.addStock(tx, { lines, branch: to, info: { ...infoOf(transfer, actor), type: stock.MOVEMENT.TRANSFER_IN } });
    return tx.crmStockTransfer.update({ where: { id }, data: { status: 'COMPLETED', items, received_at: new Date(), notes: notes ?? transfer.notes } });
  });

const cancel = (id, actor) =>
  crmTransaction(async (tx) => {
    const transfer = await lockTransfer(tx, id, ['DRAFT', 'IN_TRANSIT'], 'cancelled');
    if (transfer.status === 'IN_TRANSIT') {
      const from = await stock.resolveBranch(tx, transfer.from_branch_id);
      await stock.addStock(tx, { lines: stockLines(transfer.items), branch: from, info: { ...infoOf(transfer, actor), type: stock.MOVEMENT.TRANSFER_IN, reason: 'Transfer cancelled' } });
    }
    return tx.crmStockTransfer.update({ where: { id }, data: { status: 'CANCELLED' } });
  });

module.exports = { describeItems, transferNow, createDraft, submit, receive, cancel };
