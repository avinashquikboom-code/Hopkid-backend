/** Products as the ecommerce admin shows and edits them. */
const { crm } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const products = require('../../catalog/product.service');
const {
  ensureProductMasterSchema,
  formatVariantSku,
  allocateNextItemCode,
  allocateNextPatternCode,
  allocateNextProductCode,
  allocateNextBarcode,
} = require('../../catalog/productCodes.service');

const STATUSES = ['ACTIVE', 'DRAFT', 'INACTIVE', 'ARCHIVED'];
const LOW_STOCK = 5;
const EXPORT_LIMIT = 10000;

const ADMIN_INCLUDE = {
  variants: { orderBy: { id: 'asc' }, include: { inventory: { include: { branch: true } } } },
  images: { orderBy: [{ position: 'asc' }, { id: 'asc' }] },
};

const reference = (id, name) => (id || name ? { id: id ? String(id) : null, name } : null);

const toInventory = (level) => ({
  id: String(level.id),
  warehouseId: String(level.branch_id),
  warehouse: level.branch ? { id: String(level.branch_id), code: level.branch.code, name: level.branch.name } : undefined,
  quantityOnHand: level.on_hand,
  quantityReserved: level.reserved,
  availableQuantity: level.on_hand - level.reserved,
  lowStockThreshold: level.low_stock_threshold,
});

const toVariant = (v) => ({
  id: String(v.id),
  sku: v.item_code,
  itemCode: v.item_code,
  title: [v.size_name, v.color_name].filter(Boolean).join(' / ') || null,
  size: v.size_name,
  onlineSize: v.online_size || v.size_name,
  color: v.color_name,
  imageUrl: v.image_url || null,
  sellingPrice: v.selling_price,
  onlinePrice: v.online_price ?? v.selling_price,
  mrp: v.mrp,
  costPrice: v.purchase_price,
  landingCost: v.landing_cost ?? v.purchase_price,
  discountPercent: v.discount_percent ?? 0,
  sellingMargin: v.selling_margin ?? 0,
  taxRate: v.tax_rate,
  minQty: v.min_qty ?? 1,
  stockQty: v.stock_qty,
  isActive: v.active === 1,
  barcodes: [{ id: String(v.id), code: v.barcode, isPrimary: true }],
  inventory: v.inventory.map(toInventory),
});

const toImage = (i) => ({ id: String(i.id), url: i.url, fileName: i.file_name, isPrimary: i.is_primary, position: i.position });

const toProduct = (p) => ({
  id: String(p.id),
  name: p.name,
  websiteDisplayName: p.website_display_name || null,
  sku: p.sku,
  patternCode: p.pattern_code || null,
  itemCode: p.item_code || null,
  barcode: p.barcode || null,
  slug: p.slug,
  skuPrefix: p.sku_prefix,
  hsnCode: p.hsn_code || null,
  unit: p.unit || 'PCS',
  alertStock: p.alert_stock ?? 5,
  openingStock: p.opening_stock ?? 0,
  shortDescription: p.short_description,
  description: p.description,
  productType: p.product_type,
  ageGroup: p.age_group,
  categoryId: p.category_id ? String(p.category_id) : null,
  subCategoryId: p.sub_category_id ? String(p.sub_category_id) : null,
  brandId: p.brand_id ? String(p.brand_id) : null,
  category: reference(p.category_id, p.category_name),
  subCategory: reference(p.sub_category_id, p.sub_category_name),
  brand: reference(p.brand_id, p.brand_name),
  basePrice: p.selling_price,
  mrp: p.mrp,
  costPrice: p.purchase_price,
  taxRate: p.tax_rate,
  taxType: p.tax_type || 'Exclusive',
  gstTaxType: p.gst_tax_type || 'GST',
  purchaseTax: p.purchase_tax ?? p.tax_rate ?? 0,
  salesTax: p.sales_tax ?? p.tax_rate ?? 0,
  discount: p.discount,
  discountType: p.discount_type,
  status: p.status,
  trackInventory: p.track_inventory,
  allowBackorders: p.allow_backorders,
  websiteVisible: p.website_visible,
  appVisible: p.app_visible,
  isFeatured: p.is_featured,
  isBestSeller: p.is_best_seller,
  isNewArrival: p.is_new_arrival,
  seoTitle: p.seo_title,
  seoDescription: p.seo_description,
  tags: Array.isArray(p.tags) ? p.tags : [],
  images: p.images.map((i) => i.url),
  productImages: p.images.map(toImage),
  variants: p.variants.map(toVariant),
  primarySku: p.variants[0]?.item_code || p.sku,
  primaryBarcode: p.variants[0]?.barcode || p.barcode,
  variantCount: p.variants.length,
  totalStock: p.total_stock,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

const amount = f.number({ min: 0, max: 10000000 });
const text = (max) => f.string({ max, nullable: true });

/** Request field -> [column, type] */
const FIELDS = {
  name: ['name', f.string({ required: true, max: 250 })],
  websiteDisplayName: ['website_display_name', text(250)],
  sku: ['sku', f.string({ max: 80 })],
  patternCode: ['pattern_code', text(80)],
  slug: ['slug', f.string({ max: 200 })],
  skuPrefix: ['sku_prefix', text(20)],
  hsnCode: ['hsn_code', text(20)],
  unit: ['unit', text(30)],
  alertStock: ['alert_stock', f.int({ min: 0 })],
  openingStock: ['opening_stock', f.int({ min: 0 })],
  shortDescription: ['short_description', text(500)],
  description: ['description', text(20000)],
  productType: ['product_type', text(100)],
  ageGroup: ['age_group', text(60)],
  categoryId: ['category_id', f.int({ min: 1, nullable: true })],
  subCategoryId: ['sub_category_id', f.int({ min: 1, nullable: true })],
  brandId: ['brand_id', f.int({ min: 1, nullable: true })],
  basePrice: ['selling_price', amount],
  mrp: ['mrp', amount],
  costPrice: ['purchase_price', amount],
  taxRate: ['tax_rate', f.number({ min: 0, max: 100 })],
  taxType: ['tax_type', text(30)],
  gstTaxType: ['gst_tax_type', text(40)],
  purchaseTax: ['purchase_tax', f.number({ min: 0, max: 100 })],
  salesTax: ['sales_tax', f.number({ min: 0, max: 100 })],
  discount: ['discount', amount],
  discountType: ['discount_type', f.oneOf(['NONE', 'PERCENTAGE', 'FIXED'])],
  status: ['status', f.oneOf(STATUSES)],
  trackInventory: ['track_inventory', f.bool()],
  allowBackorders: ['allow_backorders', f.bool()],
  websiteVisible: ['website_visible', f.bool()],
  appVisible: ['app_visible', f.bool()],
  isFeatured: ['is_featured', f.bool()],
  isBestSeller: ['is_best_seller', f.bool()],
  isNewArrival: ['is_new_arrival', f.bool()],
  seoTitle: ['seo_title', text(200)],
  seoDescription: ['seo_description', text(500)],
  tags: ['tags', f.list({ of: f.string({ max: 60 }), max: 50 })],
};
const TYPES = Object.fromEntries(Object.entries(FIELDS).map(([name, [, type]]) => [name, type]));

const VARIANT_TYPES = {
  id: f.int({ min: 1 }),
  sku: f.string({ max: 80 }),
  barcode: f.string({ max: 80 }),
  size: text(60),
  color: text(60),
  mrp: amount,
  sellingPrice: amount,
  costPrice: amount,
  stock: f.int({ min: 0 }),
};

function readProduct(body, options) {
  const input = parseFields(body, TYPES, options);
  const product = Object.fromEntries(Object.entries(input).map(([name, value]) => [FIELDS[name][0], value]));
  if (product.mrp && product.selling_price > product.mrp) throw badRequest('The selling price cannot be higher than the MRP.');
  return product;
}

const readVariants = (list) =>
  f.list({ max: 200 }).convert(list, 'variants').map((raw) => {
    const v = parseFields(raw, VARIANT_TYPES);
    return {
      id: v.id, item_code: v.sku, barcode: v.barcode, size_name: v.size, color_name: v.color, mrp: v.mrp, selling_price: v.sellingPrice, purchase_price: v.costPrice, stock: v.stock,
    };
  });

/** A product saved without an MRP shows no discount, so its MRP is the selling price. */
const create = async (body, actor) => {
  await ensureProductMasterSchema();
  const product = readProduct(body);
  if (!product.selling_price) throw badRequest('Enter a selling price.');
  product.mrp ||= product.selling_price;
  // Use the exact same PostgreSQL sequences as CRM Inventory so both panels stay unified.
  product.item_code = await allocateNextItemCode();
  product.pattern_code = product.pattern_code || (await allocateNextPatternCode());
  product.sku = product.sku || (await allocateNextProductCode());
  product.barcode = product.barcode || (await allocateNextBarcode());
  const rawVariants = body.variants?.length ? readVariants(body.variants) : [];
  for (let i = 0; i < rawVariants.length; i += 1) {
    const v = rawVariants[i];
    if (!v.item_code) {
      v.item_code = formatVariantSku(product.sku, v.size_name, v.color_name, rawVariants.length > 1 ? String(i + 1) : '');
    }
    if (!v.barcode) {
      v.barcode = await allocateNextBarcode();
    }
  }
  const created = await products.createProduct({
    product,
    variants: rawVariants,
    images: f.list({ of: f.string({ max: 1000 }), max: 20 }).convert(body.images ?? [], 'images'),
    actor: actor.name,
  });
  return get(created.id);
};

const update = async (id, body, actor) => {
  await ensureProductMasterSchema();
  const product = readProduct(body, { partial: true });
  // Preserve existing canonical identifiers on edit.
  delete product.pattern_code;
  delete product.sku;
  delete product.barcode;
  delete product.item_code;
  const rawVariants = body.variants?.length ? readVariants(body.variants) : undefined;
  if (rawVariants) {
    const existing = await products.getProduct(id);
    for (let i = 0; i < rawVariants.length; i += 1) {
      const v = rawVariants[i];
      if (!v.id) {
        if (!v.item_code) v.item_code = formatVariantSku(existing.sku || existing.item_code || 'PRD', v.size_name, v.color_name, `${Date.now().toString(36).toUpperCase().slice(-3)}`);
        if (!v.barcode) v.barcode = await allocateNextBarcode();
      }
    }
  }
  await products.updateProduct(id, { product, variants: rawVariants, actor: actor.name });
  return get(id);
};

const get = async (id) => {
  await ensureProductMasterSchema();
  await products.getProduct(id);
  return toProduct(await crm.crmProduct.findUnique({ where: { id }, include: ADMIN_INCLUDE }));
};

const STOCK_FILTERS = {
  OUT_OF_STOCK: { total_stock: { lte: 0 } },
  LOW_STOCK: { total_stock: { gt: 0, lte: LOW_STOCK } },
  IN_STOCK: { total_stock: { gt: 0 } },
};

function buildWhere(query) {
  const contains = { contains: String(query.search || '').trim(), mode: 'insensitive' };
  const status = String(query.status || '').toUpperCase();
  return {
    AND: [
      STATUSES.includes(status) ? { status } : { status: { not: 'ARCHIVED' } },
      STOCK_FILTERS[query.stockStatus] || {},
      query.categoryId ? { category_id: idOf(query.categoryId, 'category') } : {},
      query.brandId ? { brand_id: idOf(query.brandId, 'brand') } : {},
      query.search ? { OR: [{ name: contains }, { sku: contains }, { item_code: contains }, { pattern_code: contains }, { variants: { some: { OR: [{ item_code: contains }, { barcode: contains }] } } }] } : {},
    ],
  };
}

const SORTS = { name: 'name', createdAt: 'createdAt', updatedAt: 'updatedAt', basePrice: 'selling_price', price: 'selling_price', totalStock: 'total_stock', stock: 'total_stock' };
const orderOf = (query) => [{ [SORTS[query.sortBy] || 'createdAt']: query.sortOrder === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];

async function list(query) {
  const { rows, meta } = await findPage(crm.crmProduct, query, { where: buildWhere(query), orderBy: orderOf(query), include: ADMIN_INCLUDE });
  return { data: rows.map(toProduct), meta };
}

/** Only what the file shows. Whole products with their stock per branch would not fit in memory. */
async function exportRows(query) {
  const rows = await crm.crmProduct.findMany({
    where: buildWhere(query),
    orderBy: orderOf(query),
    take: EXPORT_LIMIT,
    select: {
      name: true, sku: true, barcode: true, category_id: true, category_name: true, brand_id: true, brand_name: true, mrp: true, selling_price: true, total_stock: true, status: true,
      variants: { orderBy: { id: 'asc' }, take: 1, select: { item_code: true, barcode: true } },
      _count: { select: { variants: true } },
    },
  });
  return rows.map((p) => ({
    name: p.name,
    primarySku: p.variants[0]?.item_code || p.sku,
    primaryBarcode: p.variants[0]?.barcode || p.barcode,
    category: reference(p.category_id, p.category_name),
    brand: reference(p.brand_id, p.brand_name),
    mrp: p.mrp,
    basePrice: p.selling_price,
    totalStock: p.total_stock,
    variantCount: p._count.variants,
    status: p.status,
  }));
}

async function stats() {
  const count = (where) => crm.crmProduct.count({ where });
  const live = { status: { not: 'ARCHIVED' } };
  const [totalProducts, activeProducts, draftProducts, outOfStock, lowStock, archivedProducts] = await Promise.all([
    count(live),
    count({ status: 'ACTIVE' }),
    count({ status: 'DRAFT' }),
    count({ ...live, ...STOCK_FILTERS.OUT_OF_STOCK }),
    count({ ...live, ...STOCK_FILTERS.LOW_STOCK }),
    count({ status: 'ARCHIVED' }),
  ]);
  return { totalProducts, activeProducts, draftProducts, outOfStock, lowStock, archivedProducts };
}

module.exports = { toImage, list, exportRows, stats, get, create, update };
