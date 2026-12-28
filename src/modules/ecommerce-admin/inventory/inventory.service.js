/** Stock screens of the ecommerce admin. A warehouse there is a branch in the CRM. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { findPage, parsePage, pageMeta } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { dateRange } = require('../audit/audit.service');
const stock = require('../../inventory/stock.service');
const transfers = require('../../inventory/transfer.service');

const EXPORT_LIMIT = 10000;
const PRODUCT_FIELDS = { id: true, name: true, category_id: true, category_name: true, brand_id: true, brand_name: true };
const WITH_PRODUCT = { include: { product: { select: { ...PRODUCT_FIELDS, images: { orderBy: { position: 'asc' }, take: 1 } } } } };
const BRANCH_FIELDS = { select: { name: true, code: true, type: true } };
const LEVEL_INCLUDE = { branch: BRANCH_FIELDS, variant: WITH_PRODUCT };
// The file has no picture, category or brand.
const EXPORT_INCLUDE = {
  branch: BRANCH_FIELDS,
  variant: { select: { id: true, item_code: true, barcode: true, size_name: true, color_name: true, product: { select: PRODUCT_FIELDS } } },
};
const { MOVEMENT } = stock;

const toWarehouseRef = (id, name, branch) => (id || name ? { id: id ? String(id) : null, code: branch?.code ?? null, name, type: branch?.type ?? null } : null);
const reference = (id, name) => (id || name ? { id: id ? String(id) : null, name } : null);

const toVariant = (v) => ({
  id: String(v.id),
  sku: v.item_code,
  title: [v.size_name, v.color_name].filter(Boolean).join(' / '),
  size: v.size_name,
  color: v.color_name,
  barcodes: [{ code: v.barcode, isPrimary: true }],
  product: {
    id: String(v.product.id),
    name: v.product.name,
    images: (v.product.images || []).map((i) => i.url),
    category: reference(v.product.category_id, v.product.category_name),
    brand: reference(v.product.brand_id, v.product.brand_name),
  },
});

const stockStatus = (free, threshold) => (free <= 0 ? 'OUT_OF_STOCK' : free <= threshold ? 'LOW_STOCK' : 'IN_STOCK');

const toRow = (level, incoming = 0) => {
  const free = level.on_hand - level.reserved;
  return {
    id: String(level.id),
    warehouseId: String(level.branch_id),
    variantId: String(level.variant_id),
    quantityOnHand: level.on_hand,
    quantityReserved: level.reserved,
    availableQuantity: free,
    incomingQuantity: incoming,
    lowStockThreshold: level.low_stock_threshold,
    reorderQuantity: level.reorder_quantity,
    stockStatus: stockStatus(free, level.low_stock_threshold),
    primaryBarcode: level.variant.barcode,
    warehouse: toWarehouseRef(level.branch_id, level.branch.name, level.branch),
    variant: toVariant(level.variant),
    updatedAt: level.updatedAt,
  };
};

const STATUS_SQL = {
  OUT_OF_STOCK: 'on_hand - reserved <= 0',
  LOW_STOCK: 'on_hand - reserved > 0 AND on_hand - reserved <= low_stock_threshold',
  IN_STOCK: 'on_hand - reserved > low_stock_threshold',
};
const SORTS = { quantityOnHand: 'l.on_hand', quantityReserved: 'l.reserved', productName: 'v.product_name', sku: 'v.item_code' };

/**
 * The levels of one page and the number of all matches. This is SQL because Prisma can't compare
 * (on_hand - reserved) with another column.
 */
async function findLevels(query, { take, skip = 0, include, count = true }) {
  const params = [];
  const where = [`p.status <> 'ARCHIVED'`];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (STATUS_SQL[query.stockStatus]) where.push(STATUS_SQL[query.stockStatus]);
  if (query.warehouseId) add('l.branch_id = ?', idOf(query.warehouseId, 'warehouse'));
  if (query.categoryId) add('p.category_id = ?', idOf(query.categoryId, 'category'));
  if (query.brandId) add('p.brand_id = ?', idOf(query.brandId, 'brand'));
  if (query.search) add('(v.product_name ILIKE ? OR v.item_code ILIKE ? OR v.barcode ILIKE ?)', `%${String(query.search).trim()}%`);
  const from = `FROM "CrmInventoryLevel" l JOIN "CrmVariant" v ON v.id = l.variant_id JOIN "CrmProduct" p ON p.id = v.product_id WHERE ${where.join(' AND ')}`;
  const order = `${SORTS[query.sortBy] || 'l."updatedAt"'} ${query.sortOrder === 'asc' ? 'ASC' : 'DESC'}, l.id DESC`;
  const [page, total] = await Promise.all([
    crmPool.query(`SELECT l.id ${from} ORDER BY ${order} LIMIT ${take} OFFSET ${skip}`, params),
    count ? crmPool.query(`SELECT COUNT(*)::int AS total ${from}`, params) : null,
  ]);
  const ids = page.rows.map((r) => r.id);
  const byId = new Map((ids.length ? await crm.crmInventoryLevel.findMany({ where: { id: { in: ids } }, include }) : []).map((l) => [l.id, l]));
  return { rows: ids.map((id) => byId.get(id)).filter(Boolean), total: total?.rows[0].total };
}

/** Units on their way, keyed "branch:variant". */
async function incomingStock() {
  const incoming = new Map();
  for (const t of await crm.crmStockTransfer.findMany({ where: { status: 'IN_TRANSIT' } })) {
    for (const item of t.items) {
      const key = `${t.to_branch_id}:${item.variant_id}`;
      incoming.set(key, (incoming.get(key) || 0) + item.qty);
    }
  }
  return incoming;
}
const presentRows = async (rows) => {
  const incoming = await incomingStock();
  return rows.map((r) => toRow(r, incoming.get(`${r.branch_id}:${r.variant_id}`)));
};

async function list(query) {
  const paging = parsePage(query);
  const { rows, total } = await findLevels(query, { ...paging, include: LEVEL_INCLUDE });
  return { data: await presentRows(rows), meta: pageMeta(paging, total) };
}

const exportRows = async (query) => presentRows((await findLevels(query, { take: EXPORT_LIMIT, include: EXPORT_INCLUDE, count: false })).rows);

async function stats(query) {
  const { rows } = await crmPool.query(
    `SELECT COALESCE(SUM(l.on_hand), 0)::int AS "totalStockUnits",
            COUNT(DISTINCT v.product_id)::int AS "totalInventoryProducts",
            COUNT(*) FILTER (WHERE ${STATUS_SQL.LOW_STOCK})::int AS "lowStockItems",
            COUNT(*) FILTER (WHERE ${STATUS_SQL.OUT_OF_STOCK})::int AS "outOfStockItems",
            COALESCE(SUM(l.reserved), 0)::int AS "reservedStock",
            COALESCE(SUM(l.on_hand - l.reserved), 0)::int AS "availableStock",
            (SELECT COUNT(*)::int FROM "CrmBranch" WHERE active = 1) AS "totalWarehouses"
     FROM "CrmInventoryLevel" l JOIN "CrmVariant" v ON v.id = l.variant_id JOIN "CrmProduct" p ON p.id = v.product_id
     WHERE p.status <> 'ARCHIVED' AND ($1::int IS NULL OR l.branch_id = $1)`,
    [query.warehouseId ? idOf(query.warehouseId, 'warehouse') : null]
  );
  return rows[0];
}

async function byBarcode(code) {
  const variant = await crm.crmVariant.findFirst({ where: { OR: [{ barcode: code }, { item_code: code }] } });
  if (!variant) throw notFound('No product has this barcode.');
  const rows = await presentRows(await crm.crmInventoryLevel.findMany({ where: { variant_id: variant.id }, include: LEVEL_INCLUDE, orderBy: { on_hand: 'desc' } }));
  const { product, ...details } = toVariant(await crm.crmVariant.findUnique({ where: { id: variant.id }, ...WITH_PRODUCT }));
  return { ...details, variantId: details.id, productName: product.name, product, variant: { ...details, product }, inventory: rows };
}

async function updateThreshold(id, body) {
  const input = parseFields(body, { lowStockThreshold: f.int({ min: 0 }), reorderQuantity: f.int({ min: 0 }) });
  if (!(await crm.crmInventoryLevel.findUnique({ where: { id } }))) throw notFound('Inventory row not found.');
  const level = await crm.crmInventoryLevel.update({
    where: { id }, data: { low_stock_threshold: input.lowStockThreshold, reorder_quantity: input.reorderQuantity }, include: LEVEL_INCLUDE,
  });
  return toRow(level);
}

const ADJUSTMENTS = {
  STOCK_INCREASE: { add: true, type: MOVEMENT.ADJUSTMENT },
  FOUND_STOCK: { add: true, type: MOVEMENT.ADJUSTMENT },
  STOCK_DECREASE: { type: MOVEMENT.ADJUSTMENT },
  DAMAGED_STOCK: { type: MOVEMENT.DAMAGE },
  LOST_STOCK: { type: MOVEMENT.ADJUSTMENT },
  EXPIRED_STOCK: { type: MOVEMENT.DAMAGE },
  PHYSICAL_CORRECTION: { set: true, type: MOVEMENT.STOCK_CORRECTION },
};

/** Stock never goes below zero, so allowNegative takes what is left instead of refusing. */
async function adjust(body, actor) {
  const input = parseFields(body, {
    warehouseId: f.int({ required: true, min: 1 }),
    variantId: f.int({ required: true, min: 1 }),
    adjustmentType: f.oneOf(Object.keys(ADJUSTMENTS), { required: true }),
    quantity: f.int({ required: true, min: 0 }),
    reason: f.string({ max: 500 }),
    referenceNumber: f.string({ max: 100 }),
    notes: f.string({ max: 1000 }),
    allowNegative: f.bool(),
  });
  const rule = ADJUSTMENTS[input.adjustmentType];
  if (!rule.set && input.quantity < 1) throw badRequest('Quantity must be at least 1.');
  return crmTransaction(async (tx) => {
    const branch = await stock.resolveBranch(tx, input.warehouseId);
    const info = {
      type: rule.type, reference: input.referenceNumber, referenceType: input.adjustmentType, reason: [input.reason, input.notes].filter(Boolean).join('. ') || null, actor: actor.name,
    };
    const { variantId } = input;
    if (rule.set) {
      await stock.setOnHand(tx, { variantId, branch, quantity: input.quantity, info });
    } else if (rule.add) {
      await stock.addStock(tx, { lines: [{ variantId, qty: input.quantity }], branch, info });
    } else {
      await stock.lockVariants(tx, [variantId]);
      const level = await stock.levelOf(tx, variantId, branch.id);
      const qty = input.allowNegative ? Math.min(input.quantity, level.on_hand - level.reserved) : input.quantity;
      if (qty < 1) throw conflict('There is no free stock to take off.', { code: 'INSUFFICIENT_STOCK' });
      await stock.removeStock(tx, { lines: [{ variantId, qty }], branch, info });
    }
    return toRow(await tx.crmInventoryLevel.findUnique({ where: { variant_id_branch_id: { variant_id: variantId, branch_id: branch.id } }, include: LEVEL_INCLUDE }));
  });
}

/** Goods from a supplier. Only the accepted part goes on the shelf. */
async function receive(body, actor) {
  const input = parseFields(body, {
    warehouseId: f.int({ required: true, min: 1 }),
    purchaseReference: f.string({ max: 100 }),
    supplierReference: f.string({ max: 100 }),
    notes: f.string({ max: 1000 }),
    items: f.list({ required: true, max: 200 }),
  });
  const lines = input.items.map((raw) => {
    const item = parseFields(raw, { variantId: f.int({ required: true, min: 1 }), receivedQuantity: f.int({ required: true, min: 0 }), damagedQuantity: f.int({ min: 0, default: 0 }), acceptedQuantity: f.int({ min: 0 }) });
    const accepted = item.acceptedQuantity ?? item.receivedQuantity - item.damagedQuantity;
    if (accepted < 0 || accepted + item.damagedQuantity > item.receivedQuantity) throw badRequest('Accepted and damaged items together cannot be more than what was received.');
    return { variantId: item.variantId, qty: accepted, damaged: item.damagedQuantity };
  });
  const accepted = lines.filter((l) => l.qty > 0);
  if (!accepted.length) throw badRequest('No accepted items to add to stock.');
  const damaged = lines.reduce((sum, l) => sum + l.damaged, 0);
  return crmTransaction(async (tx) => {
    const branch = await stock.resolveBranch(tx, input.warehouseId);
    await stock.addStock(tx, {
      lines: accepted,
      branch,
      info: {
        type: MOVEMENT.STOCK_IN,
        reference: input.purchaseReference || input.supplierReference,
        referenceType: 'GOODS_RECEIPT',
        reason: [input.supplierReference && `Supplier ref ${input.supplierReference}`, damaged && `${damaged} damaged items not added`, input.notes].filter(Boolean).join('. ') || 'Goods received',
        actor: actor.name,
      },
    });
    return { warehouseId: String(branch.id), acceptedQuantity: accepted.reduce((sum, l) => sum + l.qty, 0), damagedQuantity: damaged };
  });
}

// Movements -----------------------------------------------------------------------------------

function movementWhere(query) {
  const contains = { contains: String(query.search || ''), mode: 'insensitive' };
  return {
    type: query.movementType || undefined,
    branch_id: query.warehouseId ? idOf(query.warehouseId, 'warehouse') : undefined,
    variant_id: query.variantId ? idOf(query.variantId, 'variant') : undefined,
    createdAt: dateRange(query),
    ...(query.search ? { OR: [{ product_name: contains }, { item_code: contains }, { reference: contains }] } : {}),
  };
}

const toMovement = (m) => ({
  id: String(m.id),
  createdAt: m.createdAt,
  type: m.type,
  variant: { id: m.variant_id ? String(m.variant_id) : null, sku: m.item_code, title: m.product_name, product: { name: m.product_name } },
  warehouse: toWarehouseRef(m.branch_id, m.branch_name),
  quantityDelta: m.qty_change,
  previousQuantity: m.previous_quantity,
  balanceAfter: m.balance_after,
  referenceId: m.reference,
  referenceType: m.reference_type,
  reason: m.reason,
  createdBy: m.created_by,
});

async function listMovements(query) {
  const { rows, meta } = await findPage(crm.crmStockMovement, query, { where: movementWhere(query), orderBy: { id: 'desc' } });
  return { data: rows.map(toMovement), meta };
}
const exportMovements = async (query) =>
  (await crm.crmStockMovement.findMany({ where: movementWhere(query), orderBy: { id: 'desc' }, take: EXPORT_LIMIT })).map(toMovement);

// Transfers -----------------------------------------------------------------------------------

const toTransfer = (t) => ({
  id: String(t.id),
  transferNumber: t.transfer_no,
  sourceWarehouse: toWarehouseRef(t.from_branch_id, t.from_branch_name),
  destinationWarehouse: toWarehouseRef(t.to_branch_id, t.to_branch_name),
  items: t.items.map((i) => ({
    variantId: String(i.variant_id),
    quantity: Number(i.qty),
    receivedQuantity: i.received_qty ?? null,
    variant: { id: String(i.variant_id), sku: i.item_code, title: [i.size_name, i.color_name].filter(Boolean).join(' / '), product: { name: i.product_name } },
  })),
  totalQuantity: t.total_qty,
  status: t.status === 'COMPLETED' ? 'RECEIVED' : t.status,
  reference: t.reference,
  notes: t.notes,
  createdBy: t.created_by,
  createdAt: t.createdAt,
  receivedAt: t.received_at,
});

async function listTransfers(query) {
  const status = query.status === 'RECEIVED' ? 'COMPLETED' : query.status;
  const { rows, meta } = await findPage(crm.crmStockTransfer, query, { where: { status: status || undefined }, orderBy: { id: 'desc' } });
  return { data: rows.map(toTransfer), meta };
}

async function createTransfer(body, actor) {
  const input = parseFields(body, {
    sourceWarehouseId: f.int({ required: true, min: 1 }),
    destinationWarehouseId: f.int({ required: true, min: 1 }),
    reference: f.string({ max: 100, nullable: true }),
    notes: f.string({ max: 1000, nullable: true }),
    submitImmediately: f.bool(),
    items: f.list({ required: true, max: 200 }),
  });
  return toTransfer(
    await transfers.createDraft({
      fromBranchId: input.sourceWarehouseId,
      toBranchId: input.destinationWarehouseId,
      lines: input.items.map((i) => ({ variantId: idOf(i.variantId, 'product variant'), qty: Number(i.quantity) })),
      reference: input.reference,
      notes: input.notes,
      submit: input.submitImmediately,
      actor: actor.name,
    })
  );
}

const submitTransfer = async (id, actor) => toTransfer(await transfers.submit(id, actor.name));
const cancelTransfer = async (id, actor) => toTransfer(await transfers.cancel(id, actor.name));
const receiveTransfer = async (id, body, actor) => {
  const items = f.list().convert(body?.items ?? [], 'items');
  const received = new Map(items.map((i) => [idOf(i.variantId, 'product variant'), f.int({ min: 0 }).convert(i.receivedQuantity, 'receivedQuantity')]));
  return toTransfer(await transfers.receive(id, { received, notes: body?.notes || undefined, actor: actor.name }));
};

// Warehouses ----------------------------------------------------------------------------------

async function listWarehouses() {
  const [branches, totals] = await Promise.all([
    crm.crmBranch.findMany({ orderBy: [{ is_default: 'desc' }, { id: 'asc' }] }),
    crmPool.query(
      `SELECT branch_id, COUNT(*)::int AS items, SUM(on_hand)::int AS on_hand, SUM(reserved)::int AS reserved,
              COUNT(*) FILTER (WHERE on_hand - reserved <= low_stock_threshold)::int AS low
       FROM "CrmInventoryLevel" GROUP BY branch_id`
    ),
  ]);
  const byBranch = new Map(totals.rows.map((t) => [t.branch_id, t]));
  return branches.map((b) => toWarehouse(b, byBranch.get(b.id)));
}

const toWarehouse = (b, totals = { items: 0, on_hand: 0, reserved: 0, low: 0 }) => ({
  id: String(b.id),
  code: b.code,
  name: b.name,
  type: b.type,
  address: b.address,
  city: b.city,
  state: b.state,
  phone: b.phone,
  managerName: b.manager_name,
  isDefault: b.is_default === 1,
  isActive: b.active === 1,
  totalInventoryItems: totals.items,
  totalOnHandQuantity: totals.on_hand,
  totalReservedQuantity: totals.reserved,
  availableQuantity: totals.on_hand - totals.reserved,
  lowStockCount: totals.low,
});

const text = (max) => f.string({ max, nullable: true });
function readWarehouse(body, options) {
  const { managerName, isActive, ...input } = parseFields(
    body,
    { code: f.string({ required: true, max: 40 }), name: f.string({ required: true, max: 150 }), type: f.string({ max: 60 }), address: text(500), city: text(100), state: text(100), phone: text(30), managerName: text(150), isActive: f.bool() },
    options
  );
  return { ...input, ...(managerName === undefined ? {} : { manager_name: managerName }), ...(isActive === undefined ? {} : { active: Number(isActive) }) };
}

const createWarehouse = async (body) => toWarehouse(await crm.crmBranch.create({ data: readWarehouse(body) }));

async function updateWarehouse(id, body) {
  const branch = await crm.crmBranch.findUnique({ where: { id } });
  if (!branch) throw notFound('Warehouse not found.');
  const data = readWarehouse(body, { partial: true });
  if (data.active === 0) {
    if (branch.is_default) throw conflict('The default branch cannot be turned off. Choose another default branch in the CRM first.');
    const { _sum: sum } = await crm.crmInventoryLevel.aggregate({ where: { branch_id: id }, _sum: { on_hand: true } });
    if (sum.on_hand > 0) throw conflict(`This warehouse still has ${sum.on_hand} items. Transfer them first.`);
  }
  return toWarehouse(await crm.crmBranch.update({ where: { id }, data }));
}

module.exports = {
  list, exportRows, stats, byBarcode, updateThreshold, adjust, receive, listMovements, exportMovements,
  listTransfers, createTransfer, submitTransfer, cancelTransfer, receiveTransfer, listWarehouses, createWarehouse, updateWarehouse,
};
