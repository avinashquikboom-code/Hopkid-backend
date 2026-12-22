/** Products as the ecommerce admin shows and edits them. */
const { crm } = require('../../../database');
const { badRequest } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const products = require('../../catalog/product.service');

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
  title: [v.size_name, v.color_name].filter(Boolean).join(' / ') || null,
  size: v.size_name,
  color: v.color_name,
  sellingPrice: v.selling_price,
  mrp: v.mrp,
  costPrice: v.purchase_price,
  taxRate: v.tax_rate,
  stockQty: v.stock_qty,
  isActive: v.active === 1,
  barcodes: [{ id: String(v.id), code: v.barcode, isPrimary: true }],
  inventory: v.inventory.map(toInventory),
});

const toImage = (i) => ({ id: String(i.id), url: i.url, fileName: i.file_name, isPrimary: i.is_primary, position: i.position });

const toProduct = (p) => ({
  id: String(p.id),
  name: p.name,
  sku: p.sku,
  slug: p.slug,
  skuPrefix: p.sku_prefix,
  shortDescription: p.short_description,
  description: p.description,
  productType: p.product_type,
  ageGroup: p.age_group,
  categoryId: p.category_id ? String(p.category_id) : null,
  brandId: p.brand_id ? String(p.brand_id) : null,
  category: reference(p.category_id, p.category_name),
  brand: reference(p.brand_id, p.brand_name),
  basePrice: p.selling_price,
  mrp: p.mrp,
  costPrice: p.purchase_price,
  taxRate: p.tax_rate,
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
  sku: ['sku', f.string({ max: 80 })],
  slug: ['slug', f.string({ max: 200 })],
  skuPrefix: ['sku_prefix', text(20)],
  shortDescription: ['short_description', text(500)],
  description: ['description', text(20000)],
  productType: ['product_type', text(100)],
  ageGroup: ['age_group', text(60)],
  categoryId: ['category_id', f.int({ min: 1, nullable: true })],
  brandId: ['brand_id', f.int({ min: 1, nullable: true })],
  basePrice: ['selling_price', amount],
  mrp: ['mrp', amount],
  costPrice: ['purchase_price', amount],
  taxRate: ['tax_rate', f.number({ min: 0, max: 100 })],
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
  const product = readProduct(body);
  if (!product.selling_price) throw badRequest('Enter a selling price.');
  product.mrp ||= product.selling_price;
  const created = await products.createProduct({
    product, variants: body.variants?.length ? readVariants(body.variants) : [], images: f.list({ of: f.string({ max: 1000 }), max: 20 }).convert(body.images ?? [], 'images'), actor: actor.name,
  });
  return get(created.id);
};

const update = async (id, body, actor) => {
  await products.updateProduct(id, { product: readProduct(body, { partial: true }), variants: body.variants?.length ? readVariants(body.variants) : undefined, actor: actor.name });
  return get(id);
};

const get = async (id) => {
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
      query.search ? { OR: [{ name: contains }, { sku: contains }, { variants: { some: { OR: [{ item_code: contains }, { barcode: contains }] } } }] } : {},
    ],
  };
}

const SORTS = { name: 'name', createdAt: 'createdAt', updatedAt: 'updatedAt', basePrice: 'selling_price', price: 'selling_price', totalStock: 'total_stock', stock: 'total_stock' };
const orderOf = (query) => [{ [SORTS[query.sortBy] || 'createdAt']: query.sortOrder === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];

async function list(query) {
  const { rows, meta } = await findPage(crm.crmProduct, query, { where: buildWhere(query), orderBy: orderOf(query), include: ADMIN_INCLUDE });
  return { data: rows.map(toProduct), meta };
}

const exportRows = async (query) =>
  (await crm.crmProduct.findMany({ where: buildWhere(query), orderBy: orderOf(query), include: ADMIN_INCLUDE, take: EXPORT_LIMIT })).map(toProduct);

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
