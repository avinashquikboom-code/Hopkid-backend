/**
 * The only code that changes stock.
 *
 * Every variant has one CrmInventoryLevel per branch (on_hand and reserved). Selling, buying,
 * transferring, counting and online orders all go through here, so that:
 *   - CrmVariant.stock_qty is always the free stock (on_hand - reserved) of all branches,
 *   - CrmProduct.total_stock is always the sum of its variants,
 *   - each change leaves a CrmStockMovement row.
 *
 * Call these inside a transaction. lockVariants takes the row locks in id order, which keeps
 * two checkouts with the same items from deadlocking each other.
 */
const { badRequest, conflict } = require('../../common/http/errors');

const MOVEMENT = {
  STOCK_IN: 'STOCK_IN',
  STOCK_OUT: 'STOCK_OUT',
  ADJUSTMENT: 'ADJUSTMENT',
  TRANSFER_OUT: 'TRANSFER_OUT',
  TRANSFER_IN: 'TRANSFER_IN',
  ORDER_RESERVED: 'ORDER_RESERVED',
  ORDER_RELEASED: 'ORDER_RELEASED',
  ORDER_FULFILLED: 'ORDER_FULFILLED',
  ORDER_CANCELLATION_RETURN: 'ORDER_CANCELLATION_RETURN',
  RETURN_RESTOCKED: 'RETURN_RESTOCKED',
  DAMAGE: 'DAMAGE',
  STOCK_CORRECTION: 'STOCK_CORRECTION',
};

const positiveQty = (qty) => {
  const num = Number(qty);
  if (!Number.isInteger(num) || num <= 0) throw badRequest('Quantity must be a whole number greater than zero.');
  return num;
};

/** [{ variantId, qty }] with one entry per variant, in id order. */
const mergeLines = (lines) => {
  const totals = new Map();
  for (const { variantId, qty } of lines) {
    totals.set(Number(variantId), (totals.get(Number(variantId)) || 0) + positiveQty(qty));
  }
  return [...totals].sort(([a], [b]) => a - b).map(([variantId, qty]) => ({ variantId, qty }));
};

/** Locks the variants and returns them by id. Unknown ids are an error. */
async function lockVariants(tx, variantIds) {
  const ids = [...new Set(variantIds.map(Number))].sort((a, b) => a - b);
  if (!ids.length) return new Map();
  await tx.$queryRaw`SELECT id FROM "CrmVariant" WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`;
  const variants = await tx.crmVariant.findMany({ where: { id: { in: ids } } });
  const byId = new Map(variants.map((v) => [v.id, v]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw badRequest(`Unknown product variant: ${missing.join(', ')}.`);
  return byId;
}

async function defaultBranch(tx) {
  const branch = await tx.crmBranch.findFirst({ where: { active: 1 }, orderBy: [{ is_default: 'desc' }, { id: 'asc' }] });
  if (!branch) throw conflict('Add an active branch before changing stock.');
  return branch;
}

/** The given branch, or the default one when none is given. */
async function resolveBranch(tx, branchId) {
  if (!branchId) return defaultBranch(tx);
  const branch = await tx.crmBranch.findUnique({ where: { id: Number(branchId) } });
  if (!branch) throw badRequest('Branch not found.');
  return branch;
}

/** The stock level of a variant in a branch, created with zero stock when it is missing. */
const levelOf = (tx, variantId, branchId) =>
  tx.crmInventoryLevel.upsert({
    where: { variant_id_branch_id: { variant_id: variantId, branch_id: branchId } },
    create: { variant_id: variantId, branch_id: branchId },
    update: {},
  });

/**
 * Changes one level and logs it. `info` = { type, reference, referenceType, reason, actor }.
 * The log shows free stock for reservations and stock on hand for everything else.
 */
async function applyChange(tx, { variant, branch, onHand = 0, reserved = 0, info }) {
  const level = await levelOf(tx, variant.id, branch.id);
  const { next, movement } = changeOf(level, { variant, branch, onHand, reserved, info });
  const updated = await tx.crmInventoryLevel.update({ where: { id: level.id }, data: next });
  await tx.crmStockMovement.create({ data: movement });
  return updated;
}

/** What a change makes of a level, and the line it leaves in the log. */
function changeOf(level, { variant, branch, onHand = 0, reserved = 0, info }) {
  const next = { on_hand: level.on_hand + onHand, reserved: level.reserved + reserved };
  if (next.on_hand < 0 || next.reserved < 0 || next.on_hand < next.reserved) {
    throw conflict(`Not enough stock of ${variant.product_name} (${variant.item_code}) in ${branch.name}.`, {
      code: 'INSUFFICIENT_STOCK',
    });
  }
  const isReservation = onHand === 0;
  const before = isReservation ? level.on_hand - level.reserved : level.on_hand;
  const after = isReservation ? next.on_hand - next.reserved : next.on_hand;
  return {
    next,
    movement: {
      variant_id: variant.id,
      item_code: variant.item_code,
      product_name: variant.product_name,
      branch_id: branch.id,
      branch_name: branch.name,
      type: info.type,
      qty_change: after - before,
      previous_quantity: before,
      balance_after: after,
      reference: info.reference ?? null,
      reference_type: info.referenceType ?? null,
      reason: info.reason ?? null,
      created_by: info.actor ?? null,
    },
  };
}

const levelsIn = async (tx, variantIds, branch) =>
  new Map((await tx.crmInventoryLevel.findMany({ where: { branch_id: branch.id, variant_id: { in: variantIds } } })).map((l) => [l.variant_id, l]));

/**
 * applyChange for several variants of one branch, with the same number of queries for one item as
 * for a hundred. A variant may be in `changes` only once, and all of them must be locked.
 */
async function applyChanges(tx, { changes, branch, info }) {
  if (!changes.length) return;
  const ids = changes.map((c) => c.variant.id);
  let levels = await levelsIn(tx, ids, branch);
  const missing = ids.filter((id) => !levels.has(id));
  if (missing.length) {
    await tx.crmInventoryLevel.createMany({ data: missing.map((id) => ({ variant_id: id, branch_id: branch.id })), skipDuplicates: true });
    levels = await levelsIn(tx, ids, branch);
  }
  const done = changes.map((c) => ({ id: levels.get(c.variant.id).id, ...changeOf(levels.get(c.variant.id), { ...c, branch, info }) }));
  await tx.$executeRaw`
    UPDATE "CrmInventoryLevel" l SET on_hand = n.on_hand, reserved = n.reserved, "updatedAt" = CURRENT_TIMESTAMP
    FROM unnest(${done.map((d) => d.id)}::int[], ${done.map((d) => d.next.on_hand)}::int[], ${done.map((d) => d.next.reserved)}::int[]) AS n(id, on_hand, reserved)
    WHERE l.id = n.id`;
  await tx.crmStockMovement.createMany({ data: done.map((d) => d.movement) });
}

/** True when the branch has every line itself, so nothing has to come from other branches. */
async function hasAll(tx, merged, branch) {
  const levels = await levelsIn(tx, merged.map((l) => l.variantId), branch);
  return merged.every(({ variantId, qty }) => {
    const level = levels.get(variantId);
    return level && level.on_hand - level.reserved >= qty;
  });
}

/** Recomputes the totals kept on the variant and its product. */
async function syncTotals(tx, variantIds) {
  const ids = [...new Set(variantIds.map(Number))];
  if (!ids.length) return;
  await tx.$executeRaw`
    UPDATE "CrmVariant" v
    SET stock_qty = COALESCE((SELECT SUM(l.on_hand - l.reserved)::int FROM "CrmInventoryLevel" l WHERE l.variant_id = v.id), 0),
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE v.id = ANY(${ids}::int[])`;
  await tx.$executeRaw`
    UPDATE "CrmProduct" p
    SET total_stock = s.qty, variant_count = s.n
    FROM (
      SELECT product_id, SUM(stock_qty)::int AS qty, COUNT(*)::int AS n FROM "CrmVariant"
      WHERE product_id IN (SELECT product_id FROM "CrmVariant" WHERE id = ANY(${ids}::int[]))
      GROUP BY product_id
    ) s
    WHERE s.product_id = p.id`;
}

/**
 * Makes sure the branch has `qty` free by moving what is missing from the other branches.
 * Returns the quantity that is really available, which can be lower than asked.
 */
async function gatherStock(tx, { variant, branch, qty, info }) {
  const levels = await tx.crmInventoryLevel.findMany({ where: { variant_id: variant.id }, include: { branch: true } });
  const free = (l) => l.on_hand - l.reserved;
  const here = levels.find((l) => l.branch_id === branch.id);
  let available = here ? free(here) : 0;

  const others = levels.filter((l) => l.branch_id !== branch.id && free(l) > 0).sort((a, b) => free(b) - free(a));
  for (const other of others) {
    if (available >= qty) break;
    const moved = Math.min(qty - available, free(other));
    const transfer = { ...info, reason: `Moved to ${branch.name} to cover ${info.reference || 'a sale'}` };
    await applyChange(tx, { variant, branch: other.branch, onHand: -moved, info: { ...transfer, type: MOVEMENT.TRANSFER_OUT } });
    await applyChange(tx, { variant, branch, onHand: moved, info: { ...transfer, type: MOVEMENT.TRANSFER_IN } });
    available += moved;
  }
  return Math.min(qty, available);
}

/** Adds stock to a branch: purchases, returns, corrections upwards. */
async function addStock(tx, { lines, branch, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), onHand: l.qty })), branch, info });
  await syncTotals(tx, merged.map((l) => l.variantId));
}

/** Removes stock from exactly this branch and refuses when it does not have enough. */
async function removeStock(tx, { lines, branch, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), onHand: -l.qty })), branch, info });
  await syncTotals(tx, merged.map((l) => l.variantId));
}

/**
 * A sale at the counter. The goods are physically there, so a wrong count never blocks the
 * sale: stock goes down to zero at most. Returns the quantity taken per variant.
 */
async function sellStock(tx, { lines, branch, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  if (await hasAll(tx, merged, branch)) {
    await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), onHand: -l.qty })), branch, info: { ...info, type: MOVEMENT.STOCK_OUT } });
    await syncTotals(tx, merged.map((l) => l.variantId));
    return new Map(merged.map((l) => [l.variantId, l.qty]));
  }
  const taken = new Map();
  for (const { variantId, qty } of merged) {
    const variant = variants.get(variantId);
    const available = await gatherStock(tx, { variant, branch, qty, info });
    if (available > 0) {
      await applyChange(tx, { variant, branch, onHand: -available, info: { ...info, type: MOVEMENT.STOCK_OUT } });
    }
    taken.set(variantId, available);
  }
  await syncTotals(tx, merged.map((l) => l.variantId));
  return taken;
}

/** Holds stock for an online order in the branch that will pack it. */
async function reserveStock(tx, { lines, branch, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  const reservation = { ...info, type: MOVEMENT.ORDER_RESERVED };
  if (await hasAll(tx, merged, branch)) {
    await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), reserved: l.qty })), branch, info: reservation });
  } else {
    for (const { variantId, qty } of merged) {
      const variant = variants.get(variantId);
      await gatherStock(tx, { variant, branch, qty, info });
      await applyChange(tx, { variant, branch, reserved: qty, info: reservation });
    }
  }
  await syncTotals(tx, merged.map((l) => l.variantId));
}

/** Gives reserved stock back when an order is cancelled, rejected or moved to another branch. */
async function releaseStock(tx, { lines, branch, info, type = MOVEMENT.ORDER_RELEASED }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), reserved: -l.qty })), branch, info: { ...info, type } });
  await syncTotals(tx, merged.map((l) => l.variantId));
}

/**
 * Idempotently restores or releases stock on order cancellation / store rejection.
 * Always targets the exact original branch passed in (`branch`) and records ORDER_CANCELLATION_RETURN.
 * Must be called inside a database transaction.
 */
async function restoreCancelledStock(tx, { lines, branch, mode, info }) {
  if (!branch || !branch.id) {
    throw badRequest('Original assigned branch is required to restore cancelled order stock.');
  }
  const merged = mergeLines(lines);
  if (!merged.length) return { restored: [], skipped: [] };

  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  const reference = info?.reference || null;
  const restored = [];
  const skipped = [];

  for (const { variantId, qty } of merged) {
    const variant = variants.get(variantId);

    // Idempotency guard: never restore the same variant for the same cancellation reference twice.
    if (reference) {
      const existing = await tx.crmStockMovement.findFirst({
        where: {
          variant_id: variant.id,
          branch_id: branch.id,
          type: MOVEMENT.ORDER_CANCELLATION_RETURN,
          reference,
        },
        select: { id: true },
      });
      if (existing) {
        skipped.push({ variantId: variant.id, branchId: branch.id, reason: 'ALREADY_RESTORED' });
        continue;
      }
    }

    const level = await levelOf(tx, variant.id, branch.id);
    if (mode === 'DEDUCTED') {
      await applyChange(tx, {
        variant,
        branch,
        onHand: qty,
        info: { ...info, type: MOVEMENT.ORDER_CANCELLATION_RETURN },
      });
      restored.push({ variantId: variant.id, qty, branchId: branch.id, mode: 'DEDUCTED' });
    } else if (mode === 'RESERVED') {
      const releasable = Math.min(qty, Math.max(0, level.reserved));
      if (releasable <= 0) {
        skipped.push({ variantId: variant.id, branchId: branch.id, reason: 'NOTHING_RESERVED' });
        continue;
      }
      await applyChange(tx, {
        variant,
        branch,
        reserved: -releasable,
        info: { ...info, type: MOVEMENT.ORDER_CANCELLATION_RETURN },
      });
      restored.push({ variantId: variant.id, qty: releasable, branchId: branch.id, mode: 'RESERVED' });
    } else {
      skipped.push({ variantId: variant.id, branchId: branch.id, reason: 'NO_STOCK_CHANGE' });
    }
  }

  await syncTotals(tx, merged.map((l) => l.variantId));
  return { restored, skipped };
}

/** Reserved goods leave the branch with the courier. */
async function fulfilStock(tx, { lines, branch, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  await applyChanges(tx, { changes: merged.map((l) => ({ variant: variants.get(l.variantId), onHand: -l.qty, reserved: -l.qty })), branch, info: { ...info, type: MOVEMENT.ORDER_FULFILLED } });
  await syncTotals(tx, merged.map((l) => l.variantId));
}

/** Sets the counted quantity of a variant in a branch. Returns { before, after }. */
async function setOnHand(tx, { variantId, branch, quantity, info }) {
  const target = Number(quantity);
  if (!Number.isInteger(target) || target < 0) throw badRequest('Counted quantity must be zero or more.');
  const variants = await lockVariants(tx, [variantId]);
  const variant = variants.get(Number(variantId));
  const level = await levelOf(tx, variant.id, branch.id);
  if (target < level.reserved) {
    throw conflict(`${level.reserved} of ${variant.item_code} are reserved for online orders, so the count can't be ${target}.`);
  }
  if (target !== level.on_hand) await applyChange(tx, { variant, branch, onHand: target - level.on_hand, info });
  await syncTotals(tx, [variant.id]);
  return { before: level.on_hand, after: target };
}

/**
 * Sets the free stock of a variant over all branches, for forms with one "stock" field.
 * More stock is added to the branch; less is taken from it first, then from the others.
 */
async function setFreeStock(tx, { variantId, branch, quantity, info }) {
  const target = Number(quantity);
  if (!Number.isInteger(target) || target < 0) throw badRequest('Stock must be zero or more.');
  const variants = await lockVariants(tx, [variantId]);
  const variant = variants.get(Number(variantId));
  const difference = target - variant.stock_qty;
  if (difference > 0) {
    await applyChange(tx, { variant, branch, onHand: difference, info });
  } else if (difference < 0) {
    await gatherStock(tx, { variant, branch, qty: -difference, info });
    await applyChange(tx, { variant, branch, onHand: difference, info });
  }
  await syncTotals(tx, [variant.id]);
}

/** Moves stock between two branches. */
async function transferStock(tx, { lines, from, to, info }) {
  const merged = mergeLines(lines);
  const variants = await lockVariants(tx, merged.map((l) => l.variantId));
  for (const { variantId, qty } of merged) {
    const variant = variants.get(variantId);
    await applyChange(tx, { variant, branch: from, onHand: -qty, info: { ...info, type: MOVEMENT.TRANSFER_OUT } });
    await applyChange(tx, { variant, branch: to, onHand: qty, info: { ...info, type: MOVEMENT.TRANSFER_IN } });
  }
  await syncTotals(tx, merged.map((l) => l.variantId));
}

module.exports = {
  MOVEMENT,
  defaultBranch,
  resolveBranch,
  lockVariants,
  levelOf,
  addStock,
  removeStock,
  sellStock,
  reserveStock,
  releaseStock,
  restoreCancelledStock,
  fulfilStock,
  setOnHand,
  setFreeStock,
  transferStock,
  syncTotals,
};
