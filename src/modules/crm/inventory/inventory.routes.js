/** Products, variants, barcodes and stock checks of the CRM. */
const express = require('express');
const { crm, crmPool, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { singleImage, saveImage } = require('../../../common/http/upload');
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

// Schema guard & auto item code ---------------------------------------------------------------

const ITEM_CODE_PREFIX = 'ITM-';
const formatItemCode = (num) => `${ITEM_CODE_PREFIX}${String(num).padStart(4, '0')}`;

let productSchemaPromise = null;
const ensureProductMasterSchema = () => {
  if (productSchemaPromise) return productSchemaPromise;
  productSchemaPromise = (async () => {
    await crmPool.query(`
      ALTER TABLE "CrmProduct"
        ADD COLUMN IF NOT EXISTS "website_display_name" TEXT,
        ADD COLUMN IF NOT EXISTS "item_code" TEXT,
        ADD COLUMN IF NOT EXISTS "pattern_code" TEXT,
        ADD COLUMN IF NOT EXISTS "sub_category_id" INTEGER,
        ADD COLUMN IF NOT EXISTS "sub_category_name" TEXT,
        ADD COLUMN IF NOT EXISTS "alert_stock" INTEGER NOT NULL DEFAULT 5,
        ADD COLUMN IF NOT EXISTS "opening_stock" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "unit" TEXT DEFAULT 'PCS',
        ADD COLUMN IF NOT EXISTS "tax_type" TEXT DEFAULT 'Exclusive',
        ADD COLUMN IF NOT EXISTS "gst_tax_type" TEXT DEFAULT 'GST',
        ADD COLUMN IF NOT EXISTS "purchase_tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "sales_tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "is_woocommerce" BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "is_gift" BOOLEAN NOT NULL DEFAULT false;
    `);
    await crmPool.query(`
      ALTER TABLE "CrmVariant"
        ADD COLUMN IF NOT EXISTS "online_size" TEXT,
        ADD COLUMN IF NOT EXISTS "image_url" TEXT,
        ADD COLUMN IF NOT EXISTS "landing_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "discount_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "selling_margin" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "online_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "min_qty" INTEGER NOT NULL DEFAULT 1;
    `);
    await crmPool.query(`CREATE SEQUENCE IF NOT EXISTS crm_product_item_code_seq START 1 MINVALUE 1 INCREMENT 1;`);
    const maxRes = await crmPool.query(`
      SELECT COALESCE(MAX(CAST(SUBSTRING(UPPER("item_code") FROM '^ITM-([0-9]+)$') AS INTEGER)), 0) AS max_num
      FROM "CrmProduct"
      WHERE "item_code" IS NOT NULL AND UPPER("item_code") ~ '^ITM-[0-9]+$';
    `);
    const maxNum = Number(maxRes.rows[0]?.max_num || 0);
    if (maxNum > 0) {
      await crmPool.query(
        `SELECT setval('crm_product_item_code_seq', GREATEST($1, (SELECT last_value FROM crm_product_item_code_seq)), true);`,
        [maxNum]
      );
    }
  })().catch((err) => {
    productSchemaPromise = null;
    throw err;
  });
  return productSchemaPromise;
};

const previewNextItemCode = async () => {
  await ensureProductMasterSchema();
  const { rows } = await crmPool.query(`SELECT last_value::int AS last_val, is_called FROM crm_product_item_code_seq`);
  let nextNum = rows[0]?.is_called ? Number(rows[0].last_val) + 1 : Number(rows[0]?.last_val || 1);
  for (let i = 0; i < 100; i += 1) {
    const candidate = formatItemCode(nextNum);
    const exists = await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(item_code) = UPPER($1) LIMIT 1`, [candidate]);
    if (exists.rowCount === 0) return candidate;
    nextNum += 1;
  }
  return formatItemCode(nextNum);
};

const allocateNextItemCode = async () => {
  await ensureProductMasterSchema();
  for (;;) {
    const { rows } = await crmPool.query(`SELECT nextval('crm_product_item_code_seq')::int AS num`);
    const candidate = formatItemCode(rows[0].num);
    const exists = await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(item_code) = UPPER($1) LIMIT 1`, [candidate]);
    if (exists.rowCount === 0) return candidate;
  }
};

// Products ------------------------------------------------------------------------------------

const optionalId = f.int({ min: 1, nullable: true });
const price = f.number({ min: 0 });
const PRODUCT_FIELDS = {
  name: f.string({ required: true, max: 200 }),
  website_display_name: f.string({ max: 200, nullable: true }),
  sku: f.string({ max: 80 }),
  pattern_code: f.string({ max: 80, nullable: true }),
  barcode: f.string({ max: 80 }),
  brand_id: optionalId,
  brand_name: f.string({ max: 150 }),
  category_id: optionalId,
  category_name: f.string({ max: 150 }),
  sub_category_id: optionalId,
  sub_category_name: f.string({ max: 150, nullable: true }),
  department_id: optionalId,
  tax_group_id: optionalId,
  hsn_code: f.string({ max: 20, nullable: true }),
  short_description: f.string({ max: 1000, nullable: true }),
  description: f.string({ max: 25000, nullable: true }),
  mrp: price,
  purchase_price: price,
  selling_price: price,
  discount: f.number({ min: 0, max: 100 }),
  alert_stock: f.int({ min: 0 }),
  opening_stock: f.int({ min: 0 }),
  unit: f.string({ max: 30, nullable: true }),
  tax_type: f.string({ max: 30, nullable: true }),
  gst_tax_type: f.string({ max: 40, nullable: true }),
  purchase_tax: f.number({ min: 0, max: 100 }),
  sales_tax: f.number({ min: 0, max: 100 }),
  commission_percent: f.number({ min: 0, max: 100 }),
  track_inventory: f.bool(),
  is_woocommerce: f.bool(),
  is_gift: f.bool(),
  active: f.bool(),
};

async function readProduct(body, options) {
  const { active, ...data } = parseFields(body, PRODUCT_FIELDS, options);
  if (active !== undefined) {
    data.active = Number(active);
    data.status = active ? 'ACTIVE' : 'INACTIVE';
  }
  if (data.tax_group_id) {
    const group = await findOr404(crm.crmMasterRecord, { id: data.tax_group_id, collection: 'tax-groups' }, 'Tax group');
    if (Number.isFinite(Number(group.data?.rate))) data.tax_rate = Number(group.data.rate);
  } else if (data.sales_tax !== undefined) {
    data.tax_rate = data.sales_tax;
  }
  if (data.sub_category_id && !data.sub_category_name) {
    const sub = await crm.crmMasterRecord.findFirst({ where: { id: data.sub_category_id, collection: 'sub-categories' } });
    if (sub) data.sub_category_name = sub.name;
  }
  // item_code is ALWAYS auto-generated by the backend and never taken from client
  delete data.item_code;
  return data;
}

const stockFrom = (body) => f.int({ min: 0 }).convert(body.opening_stock ?? body.stock_qty ?? body.total_stock ?? 0, 'stock');
const toRow = ({ variants, images, ...product }) => product;
const toVariant = ({ inventory, ...variant }) => variant;

async function assertSkuFree({ sku, barcode }, exceptId = 0) {
  const cleanSku = typeof sku === 'string' ? sku.trim() : '';
  const cleanBarcode = typeof barcode === 'string' ? barcode.trim() : '';
  if (cleanSku) {
    const skuClash = await crm.crmProduct.findFirst({
      where: { sku: { equals: cleanSku, mode: 'insensitive' }, id: { not: exceptId } },
      select: { id: true, name: true, item_code: true, sku: true },
    });
    if (skuClash) {
      const ref = skuClash.item_code ? ` (${skuClash.item_code})` : '';
      throw conflict(`SKU "${cleanSku}" is already assigned to product "${skuClash.name}"${ref}.`, {
        code: 'DUPLICATE_SKU',
        field: 'sku',
        conflictProductId: skuClash.id,
        conflictProductName: skuClash.name,
      });
    }
  }
  if (cleanBarcode) {
    const barcodeClash = await crm.crmProduct.findFirst({
      where: { barcode: { equals: cleanBarcode, mode: 'insensitive' }, id: { not: exceptId } },
      select: { id: true, name: true, item_code: true, barcode: true },
    });
    if (barcodeClash) {
      const ref = barcodeClash.item_code ? ` (${barcodeClash.item_code})` : '';
      throw conflict(`Barcode "${cleanBarcode}" is already assigned to product "${barcodeClash.name}"${ref}.`, {
        code: 'DUPLICATE_BARCODE',
        field: 'barcode',
        conflictProductId: barcodeClash.id,
        conflictProductName: barcodeClash.name,
      });
    }
  }
}

const sanitizeImages = (raw) => {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((img, idx) => {
      if (typeof img === 'string') return { url: img.trim(), isPrimary: idx === 0, position: idx };
      if (img && typeof img === 'object' && typeof img.url === 'string' && img.url.trim()) {
        return { url: img.url.trim(), isPrimary: Boolean(img.isPrimary), position: Number.isFinite(Number(img.position)) ? Number(img.position) : idx };
      }
      return null;
    })
    .filter(Boolean);
};

const syncImages = async (productId, rawImages) => {
  const images = sanitizeImages(rawImages);
  if (!Array.isArray(rawImages)) return;
  try {
    await crm.productImage.deleteMany({ where: { productId } });
    if (images.length > 0) {
      const hasPrimary = images.some((img) => img.isPrimary);
      await crm.productImage.createMany({
        data: images.map((img, idx) => ({
          productId,
          url: img.url,
          position: idx,
          isPrimary: hasPrimary ? img.isPrimary : idx === 0,
        })),
      });
    }
  } catch {
    // Image sync failure should not corrupt the saved product record
  }
};

const buildVariantPayloads = (rawVariants, { sku, itemCode, basePrice, baseMrp, basePurchase, baseStock, defaultSize, defaultColor }) => {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) {
    return [{
      item_code: `${itemCode || sku}-STD`,
      barcode: `${itemCode || sku}-STD`,
      color_name: defaultColor || 'Default',
      size_name: defaultSize || 'Free',
      online_size: defaultSize || 'Free',
      mrp: baseMrp,
      selling_price: basePrice,
      purchase_price: basePurchase,
      stock: baseStock,
    }];
  }
  const seenCombos = new Set();
  return rawVariants.map((v, idx) => {
    const sizeName = String(v.size_name ?? v.size ?? 'Free').trim() || 'Free';
    const colorName = String(v.color_name ?? v.color ?? 'Default').trim() || 'Default';
    const comboKey = `${sizeName.toLowerCase()}::${colorName.toLowerCase()}`;
    if (seenCombos.has(comboKey)) {
      throw badRequest(`Duplicate variant combination: ${sizeName} / ${colorName}`);
    }
    seenCombos.add(comboKey);
    const vCode = String(v.item_code ?? v.sku ?? `${itemCode || sku}-${String(idx + 1).padStart(2, '0')}`).trim();
    const numOr = (val, fallback) => {
      if (val === undefined || val === null || val === '') return fallback;
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    };
    const mrpVal = numOr(v.mrp, baseMrp);
    const sellingVal = numOr(v.selling_price ?? v.price, basePrice);
    const purchaseVal = numOr(v.purchase_price, basePurchase);
    return {
      id: v.id ? Number(v.id) : undefined,
      item_code: vCode,
      barcode: String(v.barcode || vCode).trim(),
      size_name: sizeName,
      online_size: String(v.online_size ?? v.onlineSize ?? sizeName).trim() || sizeName,
      color_name: colorName,
      image_url: v.image_url ?? v.imageUrl ?? null,
      mrp: mrpVal,
      selling_price: sellingVal,
      purchase_price: purchaseVal,
      landing_cost: numOr(v.landing_cost ?? v.landingCost, purchaseVal),
      discount_percent: Math.min(100, numOr(v.discount_percent ?? v.discountPercent, 0)),
      selling_margin: numOr(v.selling_margin ?? v.sellingMargin, 0),
      online_price: numOr(v.online_price ?? v.onlinePrice, sellingVal),
      min_qty: Math.max(1, Math.floor(numOr(v.min_qty ?? v.minQty, 1))),
      stock: Math.max(0, Math.floor(Number(v.stock_qty ?? v.stock ?? 0) || 0)),
    };
  });
};

// Metadata & upload routes BEFORE /:id
router.get('/products/next-item-code', can('canView'), handle(async (_req, res) => {
  const nextCode = await previewNextItemCode();
  return res.json({ success: true, itemCode: nextCode, nextCode, data: { itemCode: nextCode, nextCode } });
}));

router.post('/products/upload-image', can('canEdit'), singleImage, handle(async (req, res) => {
  const uploaded = await saveImage(req);
  return res.status(201).json({ success: true, data: uploaded, ...uploaded });
}));

const buildProductWhere = (q = {}) => {
  const where = {};
  const search = String(q.search ?? '').trim();
  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { sku: { contains: search, mode: 'insensitive' } },
      { barcode: { contains: search, mode: 'insensitive' } },
      { item_code: { contains: search, mode: 'insensitive' } },
      { pattern_code: { contains: search, mode: 'insensitive' } },
      { brand_name: { contains: search, mode: 'insensitive' } },
      { category_name: { contains: search, mode: 'insensitive' } },
    ];
  }
  const toInt = (val) => {
    const n = Number(val);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  if (toInt(q.brandId)) where.brand_id = toInt(q.brandId);
  if (toInt(q.departmentId)) where.department_id = toInt(q.departmentId);
  if (toInt(q.categoryId)) where.category_id = toInt(q.categoryId);
  if (toInt(q.subCategoryId)) where.sub_category_id = toInt(q.subCategoryId);
  if (q.designNo && String(q.designNo).trim()) {
    where.pattern_code = { contains: String(q.designNo).trim(), mode: 'insensitive' };
  }
  if (q.itemCode && String(q.itemCode).trim()) {
    where.item_code = { contains: String(q.itemCode).trim(), mode: 'insensitive' };
  }
  if (q.isActive === '1' || q.isActive === 'true') where.active = 1;
  else if (q.isActive === '0' || q.isActive === 'false') where.active = 0;
  if (q.isOnline === '1' || q.isOnline === 'true') where.is_woocommerce = true;
  else if (q.isOnline === '0' || q.isOnline === 'false') where.is_woocommerce = false;
  if (String(q.stockType || '').toLowerCase() === 'current') where.total_stock = { gt: 0 };
  return where;
};

const SORTABLE_PRODUCT_FIELDS = {
  id: 'id',
  name: 'name',
  item_code: 'item_code',
  pattern_code: 'pattern_code',
  mrp: 'mrp',
  selling_price: 'selling_price',
  total_stock: 'total_stock',
  createdAt: 'createdAt',
};

const enrichProducts = async (rows, branchId) => {
  if (!rows.length) return [];
  const productIds = rows.map((r) => r.id);
  const deptIds = [...new Set(rows.map((r) => r.department_id).filter(Boolean))];
  const [images, deptRows, stockRows] = await Promise.all([
    crm.productImage.findMany({
      where: { product_id: { in: productIds } },
      orderBy: [{ is_primary: 'desc' }, { position: 'asc' }, { id: 'asc' }],
    }).catch(() => []),
    deptIds.length
      ? crm.crmMasterRecord.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } }).catch(() => [])
      : Promise.resolve([]),
    branchId
      ? crmPool.query(
        `SELECT v.product_id,
                COALESCE(SUM(CASE WHEN l.branch_id = $2 THEN l.on_hand ELSE 0 END), 0)::int AS current_branch_stock,
                COALESCE(SUM(CASE WHEN l.branch_id <> $2 THEN l.on_hand ELSE 0 END), 0)::int AS other_branch_stock
         FROM "CrmVariant" v
         LEFT JOIN "CrmInventoryLevel" l ON l.variant_id = v.id
         WHERE v.product_id = ANY($1::int[])
         GROUP BY v.product_id`,
        [productIds, Number(branchId)]
      ).then((r) => r.rows).catch(() => [])
      : Promise.resolve([]),
  ]);
  const imageByProduct = new Map();
  for (const img of images) {
    if (!imageByProduct.has(img.product_id)) imageByProduct.set(img.product_id, img.url);
  }
  const deptById = new Map(deptRows.map((d) => [d.id, d.name]));
  const stockByProduct = new Map(stockRows.map((s) => [Number(s.product_id), s]));

  return rows.map((row) => {
    const branchStock = stockByProduct.get(row.id);
    const total = Number(row.total_stock || 0);
    return {
      ...row,
      primary_image: imageByProduct.get(row.id) || null,
      department_name: row.department_id ? deptById.get(row.department_id) || null : null,
      current_branch_stock: branchStock ? branchStock.current_branch_stock : total,
      other_branch_stock: branchStock ? branchStock.other_branch_stock : 0,
      is_online: Boolean(row.is_woocommerce),
    };
  });
};

const csvCell = (val) => {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

router.get('/products/export', can('canView'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const where = buildProductWhere(req.query);
  const rows = await crm.crmProduct.findMany({
    where,
    orderBy: { id: 'desc' },
    include: { variants: { orderBy: { id: 'asc' } } },
  });
  const enriched = await enrichProducts(rows, req.crmUser.branchId);
  const header = [
    'Item Code', 'Design No', 'Product Code (SKU)', 'Product Name', 'Department', 'Category',
    'Sub Category', 'Brand', 'MRP', 'Selling Price', 'Discount (%)', 'HSN Code', 'Unit',
    'Current Branch Stock', 'Other Branch Stock', 'Total Stock', 'Variants', 'Is Active', 'Is Online',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const p of enriched) {
    lines.push([
      p.item_code || '',
      p.pattern_code || '',
      p.sku || '',
      p.name || '',
      p.department_name || '',
      p.category_name || '',
      p.sub_category_name || '',
      p.brand_name || '',
      p.mrp ?? 0,
      p.selling_price ?? 0,
      p.discount ?? 0,
      p.hsn_code || '',
      p.unit || 'PCS',
      p.current_branch_stock ?? 0,
      p.other_branch_stock ?? 0,
      p.total_stock ?? 0,
      p.variant_count ?? 0,
      Number(p.active) ? 'Yes' : 'No',
      p.is_online ? 'Yes' : 'No',
    ].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req,
    action: 'EXPORT',
    module: 'Products',
    entityType: 'CrmProduct',
    description: `Exported ${enriched.length} product(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-products-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.post('/products/import', can('canCreate'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const dryRun = Boolean(req.body?.dryRun);
  if (!rows.length) throw badRequest('No product rows provided for import.');
  if (rows.length > 500) throw badRequest('Maximum 500 rows can be imported at once.');

  const results = [];
  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i] || {};
    const rowNo = i + 2;
    const name = String(raw.name ?? raw['Product Name'] ?? '').trim();
    const sku = String(raw.sku ?? raw['Product Code (SKU)'] ?? raw['Product Code'] ?? '').trim();
    const patternCode = String(raw.pattern_code ?? raw['Design No'] ?? raw['Pattern Code'] ?? '').trim() || null;
    const mrp = Number(raw.mrp ?? raw['MRP'] ?? 0);
    const sellingPrice = Number(raw.selling_price ?? raw['Selling Price'] ?? mrp);
    const openingStock = Math.max(0, Math.floor(Number(raw.opening_stock ?? raw['Total Stock'] ?? raw['Opening Stock'] ?? 0) || 0));
    const hsnCode = String(raw.hsn_code ?? raw['HSN Code'] ?? '').trim() || null;
    const brandName = String(raw.brand_name ?? raw['Brand'] ?? '').trim() || null;
    const categoryName = String(raw.category_name ?? raw['Category'] ?? '').trim() || null;
    const subCategoryName = String(raw.sub_category_name ?? raw['Sub Category'] ?? '').trim() || null;
    const isOnline = ['yes', 'true', '1'].includes(String(raw.is_online ?? raw['Is Online'] ?? '').trim().toLowerCase());

    if (!name) {
      failed += 1;
      results.push({ row: rowNo, sku, name, status: 'error', message: 'Product Name is required.' });
      continue;
    }
    if (!Number.isFinite(mrp) || mrp < 0) {
      failed += 1;
      results.push({ row: rowNo, sku, name, status: 'error', message: 'Invalid MRP value.' });
      continue;
    }
    if (sku) {
      const existing = await crm.crmProduct.findFirst({ where: { sku }, select: { id: true, name: true } });
      if (existing) {
        skipped += 1;
        results.push({ row: rowNo, sku, name, status: 'duplicate', message: `SKU already exists (${existing.name}).` });
        continue;
      }
    }
    if (dryRun) {
      created += 1;
      results.push({ row: rowNo, sku, name, status: 'valid', message: 'Ready to import.' });
      continue;
    }
    try {
      const autoItemCode = await allocateNextItemCode();
      const finalSku = sku || documentNumber('SKU');
      await createProduct({
        product: {
          name,
          sku: finalSku,
          item_code: autoItemCode,
          pattern_code: patternCode,
          brand_name: brandName,
          category_name: categoryName,
          sub_category_name: subCategoryName,
          hsn_code: hsnCode,
          mrp,
          selling_price: Number.isFinite(sellingPrice) && sellingPrice >= 0 ? sellingPrice : mrp,
          is_woocommerce: isOnline,
          opening_stock: openingStock,
        },
        variants: [{
          item_code: `${autoItemCode}-STD`,
          barcode: `${autoItemCode}-STD`,
          size_name: 'Free',
          color_name: 'Default',
          mrp,
          selling_price: Number.isFinite(sellingPrice) && sellingPrice >= 0 ? sellingPrice : mrp,
          stock: openingStock,
        }],
        branchId: req.crmUser.branchId,
        actor: req.crmUser.name,
      });
      created += 1;
      results.push({ row: rowNo, sku: finalSku, name, item_code: autoItemCode, status: 'created', message: 'Imported successfully.' });
    } catch (err) {
      failed += 1;
      results.push({ row: rowNo, sku, name, status: 'error', message: err?.message || 'Failed to import row.' });
    }
  }

  if (!dryRun && created > 0) {
    await recordCrmAudit({
      req,
      action: 'IMPORT',
      module: 'Products',
      entityType: 'CrmProduct',
      description: `Imported ${created} product(s) from Excel/CSV (${skipped} skipped, ${failed} failed)`,
    });
  }
  return res.json({
    success: true,
    dryRun,
    summary: { total: rows.length, created, skipped, failed },
    results,
  });
}));

router.post('/products/import-design-no', can('canEdit'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const dryRun = Boolean(req.body?.dryRun);
  if (!rows.length) throw badRequest('No rows provided for DesignNo import.');
  if (rows.length > 1000) throw badRequest('Maximum 1000 rows can be updated at once.');

  const results = [];
  let updated = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i] || {};
    const rowNo = i + 2;
    const itemCode = String(raw.item_code ?? raw['Item Code'] ?? '').trim();
    const sku = String(raw.sku ?? raw['Product Code (SKU)'] ?? raw['SKU'] ?? '').trim();
    const designNo = String(raw.design_no ?? raw.pattern_code ?? raw['Design No'] ?? raw['Pattern Code'] ?? '').trim();
    if (!designNo || (!itemCode && !sku)) {
      failed += 1;
      results.push({ row: rowNo, item_code: itemCode, sku, design_no: designNo, status: 'error', message: 'Item Code (or SKU) and Design No are required.' });
      continue;
    }
    const product = await crm.crmProduct.findFirst({
      where: {
        OR: [
          ...(itemCode ? [{ item_code: { equals: itemCode, mode: 'insensitive' } }] : []),
          ...(sku ? [{ sku: { equals: sku, mode: 'insensitive' } }] : []),
        ],
      },
      select: { id: true, name: true, item_code: true, pattern_code: true },
    });
    if (!product) {
      failed += 1;
      results.push({ row: rowNo, item_code: itemCode, sku, design_no: designNo, status: 'error', message: 'Product not found.' });
      continue;
    }
    if (!dryRun) {
      await crm.crmProduct.update({ where: { id: product.id }, data: { pattern_code: designNo } });
    }
    updated += 1;
    results.push({ row: rowNo, item_code: product.item_code || itemCode, sku, design_no: designNo, status: dryRun ? 'valid' : 'updated', message: dryRun ? `Will update ${product.name}` : `Updated ${product.name}` });
  }

  if (!dryRun && updated > 0) {
    await recordCrmAudit({
      req,
      action: 'IMPORT',
      module: 'Products',
      entityType: 'CrmProduct',
      description: `Updated Design No for ${updated} product(s) (${failed} failed)`,
    });
  }
  return res.json({
    success: true,
    dryRun,
    summary: { total: rows.length, updated, failed },
    results,
  });
}));

router.get('/products', can('canView'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const where = buildProductWhere(req.query);
  const sortKey = SORTABLE_PRODUCT_FIELDS[req.query.sortBy] || 'id';
  const sortOrder = String(req.query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 25));
  const skip = (page - 1) * limit;

  const [rows, total, countsRes] = await Promise.all([
    crm.crmProduct.findMany({ where, orderBy: { [sortKey]: sortOrder }, skip, take: limit }),
    crm.crmProduct.count({ where }),
    crmPool.query(`
      SELECT
        COUNT(*)::int AS total_products,
        COUNT(*) FILTER (WHERE COALESCE("total_stock", 0) > 0)::int AS in_stock_products,
        COALESCE(SUM(COALESCE("total_stock", 0)), 0)::int AS all_stock,
        COALESCE(SUM(CASE WHEN COALESCE("total_stock", 0) > 0 THEN "total_stock" ELSE 0 END), 0)::int AS current_stock
      FROM "CrmProduct"
    `),
  ]);

  const enriched = await enrichProducts(rows, req.crmUser.branchId);
  const countsRow = countsRes.rows[0] || {};
  return res.json({
    items: enriched,
    total,
    page,
    limit,
    pageSize: limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    counts: {
      totalProducts: countsRow.total_products || 0,
      inStockProducts: countsRow.in_stock_products || 0,
      allStock: countsRow.all_stock || 0,
      currentStock: countsRow.current_stock || 0,
    },
  });
}));

router.get('/products/:id', can('canView'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const product = await getProduct(id(req));
  return res.json({
    item: toRow(product),
    variants: product.variants.map(toVariant),
    images: product.images || [],
  });
}));

router.post('/products', can('canCreate'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const { active = 1, ...data } = await readProduct(req.body);
  await assertSkuFree(data);
  const autoItemCode = await allocateNextItemCode();
  const sku = data.sku || documentNumber('SKU');
  const baseMrp = data.mrp ?? 0;
  const basePrice = data.selling_price ?? baseMrp;
  const basePurchase = data.purchase_price ?? 0;
  const variants = buildVariantPayloads(req.body?.variants, {
    sku,
    itemCode: autoItemCode,
    basePrice,
    baseMrp,
    basePurchase,
    baseStock: stockFrom(req.body),
    defaultSize: req.body?.size_name,
    defaultColor: req.body?.color_name,
  });

  let product = await createProduct({
    product: { ...data, mrp: baseMrp, selling_price: basePrice, purchase_price: basePurchase, sku, item_code: autoItemCode },
    variants,
    branchId: req.crmUser.branchId,
    actor: req.crmUser.name,
  });

  // Persist variant extra columns (online_size, image_url, pricing breakdown)
  for (const vInput of variants) {
    const match = product.variants.find((pv) => pv.item_code === vInput.item_code);
    if (match) {
      await crm.crmVariant.update({
        where: { id: match.id },
        data: {
          online_size: vInput.online_size || null,
          image_url: vInput.image_url || null,
          landing_cost: vInput.landing_cost ?? 0,
          discount_percent: vInput.discount_percent ?? 0,
          selling_margin: vInput.selling_margin ?? 0,
          online_price: vInput.online_price ?? vInput.selling_price ?? 0,
          min_qty: vInput.min_qty ?? 1,
        },
      });
    }
  }

  if (Array.isArray(req.body?.images)) await syncImages(product.id, req.body.images);
  if (!active) product = await updateProduct(product.id, { product: { active: 0, status: 'INACTIVE' } });
  else product = await getProduct(product.id);

  await audit(req, 'CREATE', product, `Created CRM product ${product.name} (${product.sku} / ${autoItemCode})`);
  return res.status(201).json({
    success: true,
    item: toRow(product),
    variants: product.variants.map(toVariant),
    images: product.images || [],
  });
}));

router.put('/products/:id', can('canEdit'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const current = await getProduct(id(req));
  const data = await readProduct(req.body, { partial: true });
  await assertSkuFree(data, current.id);
  let product = await updateProduct(current.id, { product: data, actor: req.crmUser.name });

  if (Array.isArray(req.body?.variants)) {
    const incoming = buildVariantPayloads(req.body.variants, {
      sku: product.sku,
      itemCode: product.item_code || product.sku,
      basePrice: product.selling_price,
      baseMrp: product.mrp,
      basePurchase: product.purchase_price,
      baseStock: 0,
    });
    const branch = await stock.resolveBranch(crm, req.crmUser.branchId);
    await crmTransaction(async (tx) => {
      const keepIds = [];
      for (const v of incoming) {
        if (v.id && current.variants.some((cv) => cv.id === v.id)) {
          await assertCodesFree(tx, [{ id: v.id, item_code: v.item_code, barcode: v.barcode }]);
          await tx.crmVariant.update({
            where: { id: v.id },
            data: {
              product_name: product.name,
              item_code: v.item_code,
              barcode: v.barcode,
              size_name: v.size_name,
              online_size: v.online_size,
              color_name: v.color_name,
              image_url: v.image_url,
              mrp: v.mrp,
              selling_price: v.selling_price,
              purchase_price: v.purchase_price,
              landing_cost: v.landing_cost ?? 0,
              discount_percent: v.discount_percent ?? 0,
              selling_margin: v.selling_margin ?? 0,
              online_price: v.online_price ?? v.selling_price ?? 0,
              min_qty: v.min_qty ?? 1,
            },
          });
          const existingVar = current.variants.find((cv) => cv.id === v.id);
          if (existingVar && existingVar.stock_qty !== v.stock) {
            await setVariantStock(tx, existingVar, v.stock, req.crmUser.name);
          }
          keepIds.push(v.id);
        } else {
          await assertCodesFree(tx, [{ item_code: v.item_code, barcode: v.barcode }]);
          const created = await tx.crmVariant.create({
            data: {
              product_id: product.id,
              product_name: product.name,
              item_code: v.item_code,
              barcode: v.barcode,
              size_name: v.size_name,
              online_size: v.online_size,
              color_name: v.color_name,
              image_url: v.image_url,
              mrp: v.mrp,
              selling_price: v.selling_price,
              purchase_price: v.purchase_price,
              landing_cost: v.landing_cost ?? 0,
              discount_percent: v.discount_percent ?? 0,
              selling_margin: v.selling_margin ?? 0,
              online_price: v.online_price ?? v.selling_price ?? 0,
              min_qty: v.min_qty ?? 1,
              tax_rate: product.tax_rate,
              commission_percent: product.commission_percent,
              branch_name: branch?.name,
            },
          });
          if (branch) await stock.levelOf(tx, created.id, branch.id);
          if (v.stock > 0 && branch) {
            await stock.addStock(tx, {
              lines: [{ variantId: created.id, qty: v.stock }],
              branch,
              info: { type: stock.MOVEMENT.STOCK_IN, reference: product.sku, referenceType: 'OPENING_STOCK', reason: 'Opening stock', actor: req.crmUser.name },
            });
          }
          keepIds.push(created.id);
        }
      }
      // Recalculate total stock & variant count
      const allVars = await tx.crmVariant.findMany({ where: { product_id: product.id } });
      await tx.crmProduct.update({
        where: { id: product.id },
        data: {
          variant_count: allVars.length,
          total_stock: allVars.reduce((sum, x) => sum + Number(x.stock_qty || 0), 0),
        },
      });
    });
  } else {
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
      }
    }
  }

  if (Array.isArray(req.body?.images)) await syncImages(product.id, req.body.images);
  product = await getProduct(product.id);
  await audit(req, 'UPDATE', product, `Updated CRM product ${product.name} (${product.sku})`);
  return res.json({
    success: true,
    item: toRow(product),
    variants: product.variants.map(toVariant),
    images: product.images || [],
  });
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

// Individual variant CRUD on a product
router.post('/products/:id/variants', can('canEdit'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const product = await getProduct(id(req));
  const [payload] = buildVariantPayloads([req.body || {}], {
    sku: product.sku,
    itemCode: product.item_code || product.sku,
    basePrice: product.selling_price,
    baseMrp: product.mrp,
    basePurchase: product.purchase_price,
    baseStock: 0,
  });
  const branch = await stock.resolveBranch(crm, req.crmUser.branchId);
  const created = await crmTransaction(async (tx) => {
    await assertCodesFree(tx, [{ item_code: payload.item_code, barcode: payload.barcode }]);
    const row = await tx.crmVariant.create({
      data: {
        product_id: product.id,
        product_name: product.name,
        item_code: payload.item_code,
        barcode: payload.barcode,
        size_name: payload.size_name,
        online_size: payload.online_size,
        color_name: payload.color_name,
        image_url: payload.image_url,
        mrp: payload.mrp,
        selling_price: payload.selling_price,
        purchase_price: payload.purchase_price,
        landing_cost: payload.landing_cost ?? 0,
        discount_percent: payload.discount_percent ?? 0,
        selling_margin: payload.selling_margin ?? 0,
        online_price: payload.online_price ?? payload.selling_price ?? 0,
        min_qty: payload.min_qty ?? 1,
        tax_rate: product.tax_rate,
        commission_percent: product.commission_percent,
        branch_name: branch?.name,
      },
    });
    if (branch) await stock.levelOf(tx, row.id, branch.id);
    if (payload.stock > 0 && branch) {
      await stock.addStock(tx, {
        lines: [{ variantId: row.id, qty: payload.stock }],
        branch,
        info: { type: stock.MOVEMENT.STOCK_IN, reference: product.sku, referenceType: 'OPENING_STOCK', reason: 'Opening stock', actor: req.crmUser.name },
      });
    }
    const allVars = await tx.crmVariant.findMany({ where: { product_id: product.id } });
    await tx.crmProduct.update({
      where: { id: product.id },
      data: { variant_count: allVars.length, total_stock: allVars.reduce((sum, x) => sum + Number(x.stock_qty || 0), 0) },
    });
    return row;
  });
  await audit(req, 'CREATE', product, `Added variant ${created.item_code} (${created.size_name}/${created.color_name}) to ${product.name}`);
  return res.status(201).json({ success: true, variant: created });
}));

router.put('/products/:id/variants/:variantId', can('canEdit'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const product = await getProduct(id(req));
  const variantId = idOf(req.params.variantId);
  const existing = product.variants.find((v) => v.id === variantId);
  if (!existing) throw notFound('Variant not found for this product.');
  const [payload] = buildVariantPayloads([{ ...existing, ...req.body, id: variantId }], {
    sku: product.sku,
    itemCode: product.item_code || product.sku,
    basePrice: product.selling_price,
    baseMrp: product.mrp,
    basePurchase: product.purchase_price,
    baseStock: existing.stock_qty,
  });
  const updated = await crmTransaction(async (tx) => {
    await assertCodesFree(tx, [{ id: variantId, item_code: payload.item_code, barcode: payload.barcode }]);
    const row = await tx.crmVariant.update({
      where: { id: variantId },
      data: {
        item_code: payload.item_code,
        barcode: payload.barcode,
        size_name: payload.size_name,
        online_size: payload.online_size,
        color_name: payload.color_name,
        image_url: payload.image_url,
        mrp: payload.mrp,
        selling_price: payload.selling_price,
        purchase_price: payload.purchase_price,
        landing_cost: payload.landing_cost ?? 0,
        discount_percent: payload.discount_percent ?? 0,
        selling_margin: payload.selling_margin ?? 0,
        online_price: payload.online_price ?? payload.selling_price ?? 0,
        min_qty: payload.min_qty ?? 1,
      },
    });
    if (req.body.stock !== undefined || req.body.stock_qty !== undefined) {
      await setVariantStock(tx, existing, payload.stock, req.crmUser.name);
    }
    return row;
  });
  await audit(req, 'UPDATE', product, `Updated variant ${updated.item_code} on ${product.name}`);
  return res.json({ success: true, variant: updated });
}));

router.delete('/products/:id/variants/:variantId', can('canDelete'), handle(async (req, res) => {
  await ensureProductMasterSchema();
  const product = await getProduct(id(req));
  const variantId = idOf(req.params.variantId);
  const existing = product.variants.find((v) => v.id === variantId);
  if (!existing) throw notFound('Variant not found for this product.');
  const { rows: [{ used }] } = await crmPool.query(
    `SELECT EXISTS (SELECT 1 FROM "CrmStockMovement" WHERE variant_id = $1 AND reference_type IS DISTINCT FROM 'OPENING_STOCK')
         OR EXISTS (SELECT 1 FROM "CrmInvoice", jsonb_array_elements(CASE WHEN jsonb_typeof(items) = 'array' THEN items ELSE '[]' END) e WHERE e->>'variant_id' = $2)
         OR EXISTS (SELECT 1 FROM "OnlineOrder", jsonb_array_elements(CASE WHEN jsonb_typeof(items) = 'array' THEN items ELSE '[]' END) e WHERE e->>'variant_id' = $2) AS used`,
    [variantId, String(variantId)]
  );
  if (used) throw conflict(`Variant ${existing.item_code} has sales or stock history and cannot be deleted.`);
  await crmTransaction(async (tx) => {
    await tx.crmStockMovement.deleteMany({ where: { variant_id: variantId } });
    await tx.crmInventoryLevel.deleteMany({ where: { variant_id: variantId } });
    await tx.crmVariant.delete({ where: { id: variantId } });
    const allVars = await tx.crmVariant.findMany({ where: { product_id: product.id } });
    await tx.crmProduct.update({
      where: { id: product.id },
      data: { variant_count: allVars.length, total_stock: allVars.reduce((sum, x) => sum + Number(x.stock_qty || 0), 0) },
    });
  });
  await audit(req, 'DELETE', product, `Deleted variant ${existing.item_code} from ${product.name}`);
  return res.json({ success: true });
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
