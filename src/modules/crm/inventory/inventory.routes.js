/** Products, variants, barcodes and stock checks of the CRM. */
const express = require('express');
const { crm, crmPool, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, money } = require('../../../common/utils/documentNumber');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { createProduct, updateProduct, getProduct, assertCodesFree, setVariantStock } = require('../../catalog/product.service');
const stock = require('../../inventory/stock.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { addMasterRoutes } = require('../masters/masterRoutes');
const { listItems, searchIn, flatten, findOr404 } = require('../shared/records');

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('inventory', action);
const id = (req) => idOf(req.params.id);
const audit = (req, action, product, description) =>
  recordCrmAudit({ req, action, module: 'Products', entityType: 'CrmProduct', entityId: product.id, description });

// Products ------------------------------------------------------------------------------------

const optionalId = f.int({ min: 1, nullable: true });
const price = f.number({ min: 0 });
const PRODUCT_FIELDS = {
  name: f.string({ required: true, max: 200 }),
  sku: f.string({ max: 80 }),
  barcode: f.string({ max: 80 }),
  brand_id: optionalId,
  brand_name: f.string({ max: 150 }),
  category_id: optionalId,
  category_name: f.string({ max: 150 }),
  department_id: optionalId,
  tax_group_id: optionalId,
  hsn_code: f.string({ max: 20, nullable: true }),
  description: f.string({ max: 10000, nullable: true }),
  mrp: price,
  purchase_price: price,
  selling_price: price,
  commission_percent: f.number({ min: 0, max: 100 }),
  active: f.bool(),
};

async function readProduct(body, options) {
  const { active, ...data } = parseFields(body, PRODUCT_FIELDS, options);
  if (active !== undefined) data.active = Number(active);
  if (data.tax_group_id) {
    const group = await findOr404(crm.crmMasterRecord, { id: data.tax_group_id, collection: 'tax-groups' }, 'Tax group');
    if (Number.isFinite(Number(group.data?.rate))) data.tax_rate = Number(group.data.rate);
  }
  return data;
}

const stockFrom = (body) => f.int({ min: 0 }).convert(body.stock_qty ?? body.total_stock ?? 0, 'stock');
/** The list row without the images, reviews and stock levels that the online store needs. */
const toRow = ({ variants, images, ...product }) => product;
const toVariant = ({ inventory, ...variant }) => variant;

async function assertSkuFree({ sku, barcode }, exceptId = 0) {
  const codes = [sku && { sku }, barcode && { barcode }].filter(Boolean);
  const clash = codes.length && (await crm.crmProduct.findFirst({ where: { OR: codes, id: { not: exceptId } } }));
  if (clash) throw conflict(`This SKU or barcode is already used by ${clash.name}.`, { code: 'DUPLICATE' });
}

router.get('/products', can('canView'), handle(async (req, res) =>
  res.json(await listItems(crm.crmProduct, req.query, { where: searchIn(req.query.search, 'name', 'sku', 'barcode') }))));

router.get('/products/:id', can('canView'), handle(async (req, res) => {
  const product = await getProduct(id(req));
  return res.json({ item: toRow(product), variants: product.variants.map(toVariant) });
}));

router.post('/products', can('canCreate'), handle(async (req, res) => {
  const { active = 1, ...data } = await readProduct(req.body);
  await assertSkuFree(data);
  const sku = data.sku || documentNumber('SKU');
  const prices = { mrp: data.mrp ?? 0, selling_price: data.selling_price ?? data.mrp ?? 0 };
  const variant = {
    item_code: `${sku}-STD`, barcode: data.barcode || sku, color_name: req.body.color_name || 'Default', size_name: req.body.size_name || 'Free', stock: stockFrom(req.body),
  };
  let product = await createProduct({ product: { ...data, ...prices, sku }, variants: [variant], branchId: req.crmUser.branchId, actor: req.crmUser.name });
  if (!active) product = await updateProduct(product.id, { product: { active } });
  await audit(req, 'CREATE', product, `Created CRM product ${product.name} (${product.sku})`);
  return res.status(201).json({ item: toRow(product) });
}));

router.put('/products/:id', can('canEdit'), handle(async (req, res) => {
  const current = await getProduct(id(req));
  const data = await readProduct(req.body, { partial: true });
  await assertSkuFree(data, current.id);
  let product = await updateProduct(current.id, { product: data, actor: req.crmUser.name });
  const [only, ...others] = product.variants;
  if (only && !others.length) {
    const changesStock = req.body.stock_qty !== undefined || req.body.total_stock !== undefined;
    const barcode = data.barcode && data.barcode !== only.barcode ? data.barcode : null;
    if (changesStock || barcode) {
      await crmTransaction(async (tx) => {
        if (barcode) {
          await assertCodesFree(tx, [{ id: only.id, barcode }]);
          await tx.crmVariant.update({ where: { id: only.id }, data: { barcode } });
        }
        if (changesStock) await setVariantStock(tx, only, stockFrom(req.body), req.crmUser.name);
      });
      product = await getProduct(product.id);
    }
  }
  await audit(req, 'UPDATE', product, `Updated CRM product ${product.name} (${product.sku})`);
  return res.json({ item: toRow(product) });
}));

router.patch('/products/:id/commission', can('canEdit'), handle(async (req, res) => {
  const data = parseFields(req.body, { commission_percent: f.number({ required: true, min: 0, max: 100 }) });
  const { id: productId } = await getProduct(id(req));
  const [product] = await crm.$transaction([
    crm.crmProduct.update({ where: { id: productId }, data }),
    crm.crmVariant.updateMany({ where: { product_id: productId }, data }),
  ]);
  await audit(req, 'UPDATE', product, `Set the commission of ${product.name} to ${data.commission_percent}%`);
  return res.json({ item: product });
}));

/** Old bills keep their product, so only a product that was never sold or moved can go. */
router.delete('/products/:id', can('canDelete'), handle(async (req, res) => {
  const product = await getProduct(id(req));
  const ids = product.variants.map((v) => v.id);
  const { rows: [{ used }] } = await crmPool.query(
    `SELECT EXISTS (SELECT 1 FROM "CrmStockMovement" WHERE variant_id = ANY($1::int[]) AND reference_type IS DISTINCT FROM 'OPENING_STOCK')
         OR EXISTS (SELECT 1 FROM "CrmInvoice", jsonb_array_elements(CASE WHEN jsonb_typeof(items) = 'array' THEN items ELSE '[]' END) e WHERE e->>'variant_id' = ANY($1::text[]))
         OR EXISTS (SELECT 1 FROM "OnlineOrder", jsonb_array_elements(CASE WHEN jsonb_typeof(items) = 'array' THEN items ELSE '[]' END) e WHERE e->>'variant_id' = ANY($1::text[])) AS used`,
    [ids]
  );
  if (used) throw conflict(`${product.name} has sales or stock history and cannot be deleted. Make it inactive instead.`);
  await crm.$transaction([
    crm.crmStockMovement.deleteMany({ where: { variant_id: { in: ids } } }),
    crm.customerWishlistItem.deleteMany({ where: { product_id: product.id } }),
    crm.crmProduct.delete({ where: { id: product.id } }),
  ]);
  await audit(req, 'DELETE', product, `Deleted CRM product ${product.name} (${product.sku})`);
  return res.json({ ok: true });
}));

// Variants and barcodes -----------------------------------------------------------------------

const listVariants = handle(async (req, res) =>
  res.json(await listItems(crm.crmVariant, req.query, { where: searchIn(req.query.search ?? req.query.q, 'product_name', 'item_code', 'barcode') })));
router.get('/variants', can('canView'), listVariants);
router.get('/variants/search', can('canView'), listVariants);

const findByCode = (code) => crm.crmVariant.findFirst({ where: { OR: [{ barcode: code }, { item_code: code }] } });
const lookup = (codeOf) => handle(async (req, res) => {
  const code = String(codeOf(req) || '').trim();
  if (!code) throw badRequest('barcode is required');
  const variant = await findByCode(code);
  if (!variant) throw notFound('Barcode not found');
  return res.json({ success: true, variant, item: variant });
});
router.get('/lookup', can('canView'), lookup((req) => req.query.barcode || req.query.q));
router.get('/variants/barcode/:code', can('canView'), lookup((req) => req.params.code));

const findVariant = (req) => findOr404(crm.crmVariant, { id: id(req) }, 'Variant');

router.patch('/variants/:id/barcode', can('canEdit'), handle(async (req, res) => {
  const current = await findVariant(req);
  const code = f.string({ max: 80 });
  const data = parseFields(req.body, { barcode: code, item_code: code });
  const item = await crmTransaction(async (tx) => {
    await assertCodesFree(tx, [{ ...data, id: current.id }]);
    return tx.crmVariant.update({ where: { id: current.id }, data });
  });
  await audit(req, 'UPDATE', { id: item.product_id }, `Changed the barcode of ${item.product_name} to ${item.barcode}`);
  return res.json({ item });
}));

router.patch('/variants/:id/mrp', can('canEdit'), handle(async (req, res) => {
  const current = await findVariant(req);
  const data = parseFields(req.body, { mrp: price, selling_price: price });
  const item = await crmTransaction(async (tx) => {
    const variant = await tx.crmVariant.update({ where: { id: current.id }, data });
    // The product shows the price of its only variant.
    if ((await tx.crmVariant.count({ where: { product_id: variant.product_id } })) === 1) {
      await tx.crmProduct.update({ where: { id: variant.product_id }, data });
    }
    return variant;
  });
  await audit(req, 'UPDATE', { id: item.product_id }, `Changed the price of ${item.product_name} (${item.item_code}): MRP ${item.mrp}, selling price ${item.selling_price}`);
  return res.json({ item });
}));

router.get('/scans', can('canView'), handle(async (req, res) => res.json(await listItems(crm.crmBarcodeScan, req.query, { defaultLimit: 100 }))));

router.post('/scan', can('canView'), handle(async (req, res) => {
  const barcode = f.string({ max: 80 }).convert(req.body?.barcode ?? '', 'barcode');
  if (!barcode) throw badRequest('barcode is required');
  const variant = await findByCode(barcode);
  const scan = { barcode, matched: Boolean(variant), scanned_by: req.crmUser.username };
  await crm.crmBarcodeScan.create({ data: { ...scan, variant_id: variant?.id, product_id: variant?.product_id, product_name: variant?.product_name } });
  return res.json({ success: true, matched: scan.matched, variant });
}));

// Stock checks --------------------------------------------------------------------------------

const STOCK_CHECK = 'stock-verification';
const COUNT_FIELDS = { variant_id: f.int({ required: true, min: 1 }), system_qty: f.int({ required: true }), physical_qty: f.int({ required: true, min: 0 }) };

const listChecks = handle(async (req, res) => res.json(await listItems(crm.crmMasterRecord, req.query, { where: { collection: STOCK_CHECK }, map: flatten })));

/** The difference is applied to the stock of this moment, so sales made during the count still count. */
const saveCheck = handle(async (req, res) => {
  const input = parseFields(req.body, {
    branch_id: f.int({ min: 1 }), notes: f.string({ max: 2000 }), items: f.list({ required: true, max: 1000, of: { convert: (item) => parseFields(item, COUNT_FIELDS) } }),
  });
  if (!input.items.length) throw badRequest('Count at least one item.');
  const row = await crmTransaction(async (tx) => {
    const branch = await stock.resolveBranch(tx, input.branch_id || req.crmUser.branchId);
    const variants = await stock.lockVariants(tx, input.items.map((i) => i.variant_id));
    const code = documentNumber('SV');
    const items = [];
    for (const { variant_id, system_qty, physical_qty } of input.items) {
      const variant = variants.get(variant_id);
      const variance = physical_qty - system_qty;
      if (variance) {
        await stock.setFreeStock(tx, {
          variantId: variant_id,
          branch,
          quantity: Math.max(0, variant.stock_qty + variance),
          info: { type: stock.MOVEMENT.ADJUSTMENT, reference: code, referenceType: 'STOCK_VERIFICATION', reason: 'Stock count', actor: req.crmUser.name },
        });
      }
      items.push({ variant_id, item_code: variant.item_code, product_name: variant.product_name, system_qty, physical_qty, variance });
    }
    const data = {
      verification_no: code,
      verification_date: todayIso(),
      branch_id: branch.id,
      branch_name: branch.name,
      total_items: items.length,
      variance_qty: items.reduce((sum, i) => sum + i.variance, 0),
      variance_value: money(items.reduce((sum, i) => sum + i.variance * variants.get(i.variant_id).purchase_price, 0)),
      status: 'COMPLETED',
      notes: input.notes || '',
      verified_by: req.crmUser.name,
      items,
    };
    return tx.crmMasterRecord.create({ data: { collection: STOCK_CHECK, code, name: code, data } });
  });
  await recordCrmAudit({ req, action: 'CREATE', module: 'Inventory', entityType: 'CrmMasterRecord', entityId: row.id, description: `Saved stock count ${row.code}` });
  return res.status(201).json({ item: flatten(row) });
});
for (const path of ['/stock-verification', '/stock-verifications']) {
  router.get(path, can('canView'), listChecks);
  router.post(path, can('canEdit'), saveCheck);
}

const list = (collection) => ({ collectionOf: () => collection, permission: 'inventory' });
addMasterRoutes(router, '/not-found-register', {
  ...list('not-found-register'),
  defaults: (req) => ({ name: req.body?.product_name || req.body?.barcode, reported_by: req.crmUser.name, status: 'OPEN' }),
});
addMasterRoutes(router, '/crm-discounts', list('crm-discounts'));

module.exports = router;
