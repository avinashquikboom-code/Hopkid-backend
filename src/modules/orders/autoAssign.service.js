/**
 * Conditional Automatic Store Assignment Service.
 *
 * Strict business rule:
 * Automatically assign an online order ONLY when EXACTLY ONE active store/branch
 * has sufficient free available stock (on_hand - reserved) to fulfil the COMPLETE
 * order (every product/variant line and full quantity).
 *
 * In ALL other cases (0 eligible stores, 2+ eligible stores, partial availability
 * across different stores, or stock race/conflict), DO NOT auto-assign and leave
 * the order in the existing manual store-assignment workflow (`PENDING_STORE_ASSIGNMENT`).
 *
 * Never performs nearest-store, priority, random selection, or order splitting.
 */
const { logger } = require('../../common/logging');
const stock = require('../inventory/stock.service');

const AUTO_ASSIGN_ACTOR = 'AUTO_SYSTEM';

/** Merges duplicate variant lines into [{ variantId, qty }] sorted by variantId. */
function normalizeOrderLines(lines = []) {
  const totals = new Map();
  for (const item of lines) {
    const variantId = Number(item?.variant_id ?? item?.variantId);
    const qty = Math.trunc(Number(item?.qty ?? item?.quantity) || 0);
    if (!Number.isInteger(variantId) || variantId <= 0 || qty <= 0) continue;
    totals.set(variantId, (totals.get(variantId) || 0) + qty);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a - b)
    .map(([variantId, qty]) => ({ variantId, qty }));
}

/**
 * Pure, deterministic evaluator (easily unit-tested without DB).
 *
 * Returns:
 * - outcome: 'AUTO_ASSIGN' | 'MANUAL_MULTIPLE_ELIGIBLE' | 'MANUAL_NO_ELIGIBLE_STORE' | 'SKIPPED_NO_TRACKED_ITEMS'
 * - branch: sole eligible branch object when outcome === 'AUTO_ASSIGN', else null
 * - eligibleBranches: array of all eligible branches
 * - availabilityByBranch: per-branch eligibility summary for diagnostics/logs
 */
function evaluateAutoAssignment({ branches = [], lines = [], inventoryLevels = [] }) {
  const required = normalizeOrderLines(lines);
  if (!required.length) {
    return {
      outcome: 'SKIPPED_NO_TRACKED_ITEMS',
      branch: null,
      eligibleBranches: [],
      availabilityByBranch: [],
    };
  }

  const activeBranches = branches.filter((b) => Number(b.active) === 1 || b.active === true);
  if (!activeBranches.length) {
    return {
      outcome: 'MANUAL_NO_ELIGIBLE_STORE',
      branch: null,
      eligibleBranches: [],
      availabilityByBranch: [],
    };
  }

  // Map `${branchId}:${variantId}` -> available (on_hand - reserved)
  const stockMap = new Map();
  for (const lvl of inventoryLevels) {
    const bId = Number(lvl.branch_id);
    const vId = Number(lvl.variant_id);
    const onHand = Number(lvl.on_hand) || 0;
    const reserved = Number(lvl.reserved) || 0;
    stockMap.set(`${bId}:${vId}`, Math.max(0, onHand - reserved));
  }

  const eligibleBranches = [];
  const availabilityByBranch = [];

  for (const branch of activeBranches) {
    const bId = Number(branch.id);
    let canFulfilAll = true;
    const perLine = [];

    for (const { variantId, qty } of required) {
      const available = stockMap.get(`${bId}:${variantId}`) ?? 0;
      const sufficient = available >= qty;
      if (!sufficient) canFulfilAll = false;
      perLine.push({ variantId, required: qty, available, sufficient });
    }

    availabilityByBranch.push({
      branchId: bId,
      branchName: branch.name,
      eligible: canFulfilAll,
      lines: perLine,
    });

    if (canFulfilAll) eligibleBranches.push(branch);
  }

  if (eligibleBranches.length === 1) {
    return {
      outcome: 'AUTO_ASSIGN',
      branch: eligibleBranches[0],
      eligibleBranches,
      availabilityByBranch,
    };
  }

  return {
    outcome: eligibleBranches.length >= 2 ? 'MANUAL_MULTIPLE_ELIGIBLE' : 'MANUAL_NO_ELIGIBLE_STORE',
    branch: null,
    eligibleBranches,
    availabilityByBranch,
  };
}

/**
 * Transactional runner called inside placeOrder's crmTransaction.
 * Locks all required CrmVariant and CrmInventoryLevel rows (in deterministic ID order)
 * before evaluating eligibility and atomically reserving stock for the sole eligible store.
 */
async function tryAutoAssignStore(tx, { orderNo, lines, actor = null, requestId = null }) {
  const required = normalizeOrderLines(lines);
  if (!required.length) {
    return {
      assigned: false,
      outcome: 'SKIPPED_NO_TRACKED_ITEMS',
      branch: null,
      orderFields: {},
    };
  }

  const variantIds = required.map((l) => l.variantId);

  // Lock variants first (same lock order as stock.service.js to prevent deadlocks).
  await stock.lockVariants(tx, variantIds);

  // Lock all inventory level rows for these variants so concurrent orders serialize cleanly.
  await tx.$queryRaw`
    SELECT id FROM "CrmInventoryLevel"
    WHERE variant_id = ANY(${variantIds}::int[])
    ORDER BY branch_id ASC, variant_id ASC
    FOR UPDATE
  `;

  const [branches, inventoryLevels] = await Promise.all([
    tx.crmBranch.findMany({ where: { active: 1 }, orderBy: { id: 'asc' }, select: { id: true, name: true, active: true } }),
    tx.crmInventoryLevel.findMany({
      where: { variant_id: { in: variantIds } },
      select: { branch_id: true, variant_id: true, on_hand: true, reserved: true },
    }),
  ]);

  const evaluation = evaluateAutoAssignment({ branches, lines: required, inventoryLevels });

  if (evaluation.outcome !== 'AUTO_ASSIGN' || !evaluation.branch) {
    logger.info('Order left for manual store assignment', {
      category: 'ORDER_AUTO_ASSIGN',
      requestId,
      orderNo,
      outcome: evaluation.outcome,
      eligibleCount: evaluation.eligibleBranches.length,
      eligibleBranchIds: evaluation.eligibleBranches.map((b) => b.id),
    });
    return {
      assigned: false,
      outcome: evaluation.outcome,
      branch: null,
      eligibleCount: evaluation.eligibleBranches.length,
      orderFields: {},
    };
  }

  const targetBranch = evaluation.branch;
  const info = {
    reference: orderNo,
    referenceType: 'ONLINE_ORDER',
    reason: 'Conditional auto-assignment (sole eligible store)',
    actor: actor?.name || AUTO_ASSIGN_ACTOR,
  };

  try {
    // Revalidate and atomically reserve stock strictly inside the same branch (never gather across stores).
    for (const { variantId, qty } of required) {
      const updated = await tx.$executeRaw`
        UPDATE "CrmInventoryLevel"
        SET reserved = reserved + ${qty}
        WHERE branch_id = ${targetBranch.id}
          AND variant_id = ${variantId}
          AND (on_hand - reserved) >= ${qty}
      `;
      if (Number(updated) !== 1) {
        throw new Error(`Stock changed concurrently for variant ${variantId} in branch ${targetBranch.id}`);
      }
    }

    // Write stock movement logs + sync CrmVariant/CrmProduct aggregate totals.
    const variants = await tx.crmVariant.findMany({ where: { id: { in: variantIds } } });
    const variantMap = new Map(variants.map((v) => [v.id, v]));
    for (const { variantId, qty } of required) {
      const variant = variantMap.get(variantId);
      const level = await tx.crmInventoryLevel.findUnique({
        where: { variant_id_branch_id: { variant_id: variantId, branch_id: targetBranch.id } },
      });
      if (variant && level) {
        const afterFree = Math.max(0, level.on_hand - level.reserved);
        await tx.crmStockMovement.create({
          data: {
            variant_id: variant.id,
            item_code: variant.item_code,
            product_name: variant.product_name,
            type: stock.MOVEMENT.ORDER_RESERVED,
            quantity: qty,
            before_qty: afterFree + qty,
            after_qty: afterFree,
            branch_id: targetBranch.id,
            branch_name: targetBranch.name,
            reference: orderNo,
            reference_type: 'ONLINE_ORDER',
            reason: info.reason,
            actor: info.actor,
          },
        });
      }
    }
    await stock.syncTotals(tx, variantIds);

    logger.info('Order automatically assigned to sole eligible store', {
      category: 'ORDER_AUTO_ASSIGN',
      requestId,
      orderNo,
      outcome: 'AUTO_ASSIGN',
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      eligibleCount: 1,
    });

    return {
      assigned: true,
      outcome: 'AUTO_ASSIGN',
      branch: targetBranch,
      eligibleCount: 1,
      orderFields: {
        assigned_branch_id: targetBranch.id,
        assigned_branch_name: targetBranch.name,
        assigned_at: new Date(),
        assigned_by: AUTO_ASSIGN_ACTOR,
        order_status: 'ASSIGNED_TO_STORE',
        stock_reserved: true,
        stock_branch_id: targetBranch.id,
      },
    };
  } catch (err) {
    logger.warn('Auto-assignment aborted due to concurrent stock change; leaving order unassigned', {
      category: 'ORDER_AUTO_ASSIGN',
      requestId,
      orderNo,
      branchId: targetBranch.id,
      error: err?.message,
    });
    return {
      assigned: false,
      outcome: 'CONCURRENT_STOCK_CHANGE',
      branch: null,
      eligibleCount: 0,
      orderFields: {},
    };
  }
}

module.exports = {
  AUTO_ASSIGN_ACTOR,
  normalizeOrderLines,
  evaluateAutoAssignment,
  tryAutoAssignStore,
};
