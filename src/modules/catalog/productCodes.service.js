/**
 * Single source of truth for concurrency-safe product & variant code generation.
 * Shared by both CRM Inventory APIs and Ecommerce Admin Catalog APIs.
 */
const { crmPool } = require('../../database');

const PATTERN_CODE_PREFIX = 'PT-';
const PRODUCT_CODE_PREFIX = 'PRD-';
const ITEM_CODE_PREFIX = 'ITM-';
const BARCODE_PREFIX = '890123'; // 6-digit prefix + 6-digit sequence + 1 EAN-13 check digit

const ean13CheckDigit = (twelveDigits) => {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(twelveDigits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return String((10 - (sum % 10)) % 10);
};

const formatPatternCode = (num) => `${PATTERN_CODE_PREFIX}${String(num).padStart(4, '0')}`;
const formatProductCode = (num) => `${PRODUCT_CODE_PREFIX}${String(num).padStart(4, '0')}`;
const formatItemCode = (num) => `${ITEM_CODE_PREFIX}${String(num).padStart(4, '0')}`;
const formatBarcode = (num) => {
  const body = `${BARCODE_PREFIX}${String(num).padStart(6, '0')}`.slice(0, 12);
  return `${body}${ean13CheckDigit(body)}`;
};
const codeToken = (val, fallback) => {
  const clean = String(val || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (clean || fallback).slice(0, 3);
};
const formatVariantSku = (productCode, sizeName, colorName, suffix = '') =>
  `HK-${productCode}-${codeToken(sizeName, 'FRE')}-${codeToken(colorName, 'DEF')}${suffix ? `-${suffix}` : ''}`;

let schemaPromise = null;

const syncSequence = async (seqName, maxSql) => {
  await crmPool.query(`CREATE SEQUENCE IF NOT EXISTS ${seqName} START 1 MINVALUE 1 INCREMENT 1;`);
  const maxRes = await crmPool.query(maxSql);
  const maxNum = Number(maxRes.rows[0]?.max_num || 0);
  if (maxNum > 0) {
    await crmPool.query(
      `SELECT setval('${seqName}', GREATEST($1, (SELECT last_value FROM ${seqName})), true);`,
      [maxNum]
    );
  }
};

const ensureProductMasterSchema = () => {
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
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
    await syncSequence(
      'crm_product_item_code_seq',
      `SELECT COALESCE(MAX(CAST(SUBSTRING(UPPER("item_code") FROM '^ITM-([0-9]+)$') AS INTEGER)), 0) AS max_num
       FROM "CrmProduct" WHERE "item_code" IS NOT NULL AND UPPER("item_code") ~ '^ITM-[0-9]+$';`
    );
    await syncSequence(
      'crm_product_pattern_code_seq',
      `SELECT COALESCE(MAX(CAST(SUBSTRING(UPPER("pattern_code") FROM '^PT-([0-9]+)$') AS INTEGER)), 0) AS max_num
       FROM "CrmProduct" WHERE "pattern_code" IS NOT NULL AND UPPER("pattern_code") ~ '^PT-[0-9]+$';`
    );
    await syncSequence(
      'crm_product_sku_seq',
      `SELECT COALESCE(MAX(CAST(SUBSTRING(UPPER("sku") FROM '^PRD-([0-9]+)$') AS INTEGER)), 0) AS max_num
       FROM "CrmProduct" WHERE "sku" IS NOT NULL AND UPPER("sku") ~ '^PRD-[0-9]+$';`
    );
    await syncSequence(
      'crm_variant_barcode_seq',
      `SELECT GREATEST(
         COALESCE((SELECT MAX(CAST(SUBSTRING("barcode" FROM '^890123([0-9]{6})[0-9]$') AS INTEGER)) FROM "CrmProduct" WHERE "barcode" ~ '^890123[0-9]{7}$'), 0),
         COALESCE((SELECT MAX(CAST(SUBSTRING("barcode" FROM '^890123([0-9]{6})[0-9]$') AS INTEGER)) FROM "CrmVariant" WHERE "barcode" ~ '^890123[0-9]{7}$'), 0)
       ) AS max_num;`
    );
  })().catch((err) => {
    schemaPromise = null;
    throw err;
  });
  return schemaPromise;
};

const previewFromSeq = async (seqName, formatFn, existsFn) => {
  await ensureProductMasterSchema();
  const { rows } = await crmPool.query(`SELECT last_value::int AS last_val, is_called FROM ${seqName}`);
  let nextNum = rows[0]?.is_called ? Number(rows[0].last_val) + 1 : Number(rows[0]?.last_val || 1);
  for (let i = 0; i < 200; i += 1) {
    const candidate = formatFn(nextNum);
    if (!(await existsFn(candidate))) return candidate;
    nextNum += 1;
  }
  return formatFn(nextNum);
};

const allocateFromSeq = async (seqName, formatFn, existsFn) => {
  await ensureProductMasterSchema();
  for (;;) {
    const { rows } = await crmPool.query(`SELECT nextval('${seqName}')::int AS num`);
    const candidate = formatFn(rows[0].num);
    if (!(await existsFn(candidate))) return candidate;
  }
};

const itemCodeExists = async (c) =>
  (await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(item_code) = UPPER($1) LIMIT 1`, [c])).rowCount > 0;
const patternCodeExists = async (c) =>
  (await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(pattern_code) = UPPER($1) LIMIT 1`, [c])).rowCount > 0;
const skuExists = async (c) =>
  (await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(sku) = UPPER($1) LIMIT 1`, [c])).rowCount > 0;
const barcodeExists = async (c) =>
  (await crmPool.query(`SELECT 1 FROM "CrmProduct" WHERE UPPER(barcode) = UPPER($1) LIMIT 1`, [c])).rowCount > 0 ||
  (await crmPool.query(`SELECT 1 FROM "CrmVariant" WHERE UPPER(barcode) = UPPER($1) LIMIT 1`, [c])).rowCount > 0;

const previewNextItemCode = () => previewFromSeq('crm_product_item_code_seq', formatItemCode, itemCodeExists);
const previewNextPatternCode = () => previewFromSeq('crm_product_pattern_code_seq', formatPatternCode, patternCodeExists);
const previewNextProductCode = () => previewFromSeq('crm_product_sku_seq', formatProductCode, skuExists);
const previewNextBarcode = () => previewFromSeq('crm_variant_barcode_seq', formatBarcode, barcodeExists);

const allocateNextItemCode = () => allocateFromSeq('crm_product_item_code_seq', formatItemCode, itemCodeExists);
const allocateNextPatternCode = () => allocateFromSeq('crm_product_pattern_code_seq', formatPatternCode, patternCodeExists);
const allocateNextProductCode = () => allocateFromSeq('crm_product_sku_seq', formatProductCode, skuExists);
const allocateNextBarcode = () => allocateFromSeq('crm_variant_barcode_seq', formatBarcode, barcodeExists);

const previewNextCodes = async () => {
  const [patternCode, productCode, itemCode, barcode] = await Promise.all([
    previewNextPatternCode(),
    previewNextProductCode(),
    previewNextItemCode(),
    previewNextBarcode(),
  ]);
  return { patternCode, productCode, itemCode, sku: productCode, barcode };
};

module.exports = {
  ensureProductMasterSchema,
  formatPatternCode,
  formatProductCode,
  formatItemCode,
  formatBarcode,
  formatVariantSku,
  previewNextItemCode,
  previewNextPatternCode,
  previewNextProductCode,
  previewNextBarcode,
  previewNextCodes,
  allocateNextItemCode,
  allocateNextPatternCode,
  allocateNextProductCode,
  allocateNextBarcode,
};
