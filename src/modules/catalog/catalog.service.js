/** Catalogue as customers see it: only active, visible products. */
const { crm } = require('../../database');
const { notFound } = require('../../common/http/errors');
const { findPage, parsePage, pageMeta } = require('../../common/http/pagination');
const taxonomy = require('./taxonomy.service');

const CARD_INCLUDE = {
  images: { orderBy: [{ position: 'asc' }, { id: 'asc' }] },
  variants: { where: { active: 1 }, orderBy: { id: 'asc' } },
};

const visibleWhere = (channel) => ({
  active: 1,
  status: 'ACTIVE',
  ...(String(channel || '').toUpperCase().includes('APP') ? { app_visible: true } : { website_visible: true }),
});

const toBuyableVariant = (v) => ({
  id: String(v.id),
  sku: v.item_code,
  size: v.size_name,
  color: v.color_name,
  sellingPrice: v.selling_price,
  mrp: v.mrp,
  stockQty: Math.max(0, v.stock_qty),
});

const ref = (item) => (item ? { id: item.id, name: item.name, slug: item.slug } : null);

function toStoreProduct(p, { brands, categories, ratings }) {
  const variants = p.variants.map(toBuyableVariant);
  const stockCount = variants.reduce((sum, v) => sum + v.stockQty, 0);
  const rating = ratings.get(p.id);
  return {
    id: String(p.id),
    slug: p.slug,
    name: p.name,
    shortDescription: p.short_description,
    description: p.description,
    productType: p.product_type,
    ageGroup: p.age_group,
    images: p.images.map((i) => i.url),
    tags: Array.isArray(p.tags) ? p.tags : [],
    basePrice: p.selling_price,
    mrp: p.mrp,
    inStock: stockCount > 0 || p.allow_backorders || !p.track_inventory,
    stockCount,
    isFeatured: p.is_featured,
    isNewArrival: p.is_new_arrival,
    isBestSeller: p.is_best_seller,
    averageRating: rating ? Math.round(rating.average * 10) / 10 : 0,
    approvedReviewCount: rating?.count || 0,
    seoTitle: p.seo_title,
    seoDescription: p.seo_description,
    brand: ref(brands.get(p.brand_id)),
    category: ref(categories.get(p.category_id)),
    variants,
  };
}

const mapById = (items) => new Map(items.map((i) => [Number(i.id), i]));

/** Adds brand, category and rating with one query each, whatever the number of products. */
async function present(products) {
  if (!products.length) return [];
  const [brands, categories, groups] = await Promise.all([
    taxonomy.listAll('brands'),
    taxonomy.listAll('categories'),
    crm.productReview.groupBy({
      by: ['product_id'],
      where: { status: 'APPROVED', product_id: { in: products.map((p) => p.id) } },
      _avg: { rating: true },
      _count: true,
    }),
  ]);
  const context = {
    brands: mapById(brands),
    categories: mapById(categories),
    ratings: new Map(groups.map((g) => [g.product_id, { average: g._avg.rating || 0, count: g._count }])),
  };
  return products.map((p) => toStoreProduct(p, context));
}

const SORTS = {
  newest: { id: 'desc' },
  createdat: { id: 'desc' },
  price_asc: { selling_price: 'asc' },
  price_desc: { selling_price: 'desc' },
  price: { selling_price: 'asc' },
  name: { name: 'asc' },
};

const isTrue = (value) => ['true', '1'].includes(String(value).toLowerCase());
const priceOf = (value) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined);

async function buildWhere(query) {
  const and = [visibleWhere(query.channel)];
  if (query.search) {
    const contains = { contains: String(query.search).trim().slice(0, 100), mode: 'insensitive' };
    and.push({
      OR: [
        { name: contains }, { sku: contains }, { short_description: contains }, { brand_name: contains }, { category_name: contains },
        { variants: { some: { OR: [{ item_code: contains }, { barcode: contains }] } } },
      ],
    });
  }
  if (query.categoryId) and.push({ category_id: { in: await taxonomy.categoryTreeIds(query.categoryId) } });
  if (query.brandId) {
    const brand = await taxonomy.findByIdOrSlug('brands', query.brandId);
    and.push({ brand_id: brand ? Number(brand.id) : -1 });
  }
  if (isTrue(query.featured)) and.push({ is_featured: true });
  if (isTrue(query.bestSeller)) and.push({ is_best_seller: true });
  if (isTrue(query.newArrival)) and.push({ is_new_arrival: true });
  const [min, max] = [priceOf(query.minPrice), priceOf(query.maxPrice)];
  if (min !== undefined || max !== undefined) and.push({ selling_price: { gte: min, lte: max } });
  const availability = String(query.availability || '').toLowerCase();
  if (availability === 'in_stock') and.push({ OR: [{ total_stock: { gt: 0 } }, { allow_backorders: true }, { track_inventory: false }] });
  if (availability === 'out_of_stock') and.push({ total_stock: { lte: 0 }, allow_backorders: false, track_inventory: true });
  return { AND: and };
}

/** Prisma can't sort by a calculated value, so the ids are sorted here and one page is loaded. */
async function pageByDiscount(where, query) {
  const all = await crm.crmProduct.findMany({ where, select: { id: true, mrp: true, selling_price: true } });
  const off = (p) => (p.mrp > 0 ? (p.mrp - p.selling_price) / p.mrp : 0);
  const paging = parsePage(query);
  const ids = all.sort((a, b) => off(b) - off(a) || b.id - a.id).slice(paging.skip, paging.skip + paging.take).map((p) => p.id);
  const rows = await crm.crmProduct.findMany({ where: { id: { in: ids } }, include: CARD_INCLUDE });
  return { rows: ids.map((id) => rows.find((r) => r.id === id)), meta: pageMeta(paging, all.length) };
}

async function listProducts(query) {
  const where = await buildWhere(query);
  const sortBy = String(query.sortBy || 'newest').toLowerCase();
  let orderBy = SORTS[sortBy] || SORTS.newest;
  if (['price', 'name', 'createdat'].includes(sortBy) && ['asc', 'desc'].includes(String(query.sortOrder).toLowerCase())) {
    orderBy = { [Object.keys(orderBy)[0]]: String(query.sortOrder).toLowerCase() };
  }
  const { rows, meta } =
    sortBy === 'discount'
      ? await pageByDiscount(where, query)
      : await findPage(crm.crmProduct, query, { where, orderBy: [orderBy, { id: 'desc' }], include: CARD_INCLUDE });
  return { data: await present(rows), meta };
}

const idOrSlugWhere = (idOrSlug) =>
  /^\d{1,9}$/.test(idOrSlug) ? { OR: [{ id: Number(idOrSlug) }, { slug: idOrSlug }] } : { slug: String(idOrSlug).toLowerCase() };

async function findVisibleProduct(idOrSlug, channel) {
  const product = await crm.crmProduct.findFirst({
    where: { AND: [visibleWhere(channel), idOrSlugWhere(String(idOrSlug))] },
    include: CARD_INCLUDE,
  });
  if (!product) throw notFound('Product not found.');
  return product;
}

async function getProduct(idOrSlug, channel) {
  const product = await findVisibleProduct(idOrSlug, channel);
  const related = await crm.crmProduct.findMany({
    where: {
      ...visibleWhere(channel),
      id: { not: product.id },
      ...(product.category_id ? { category_id: product.category_id } : product.brand_id ? { brand_id: product.brand_id } : {}),
    },
    orderBy: [{ is_best_seller: 'desc' }, { id: 'desc' }],
    take: 8,
    include: CARD_INCLUDE,
  });
  const [main, ...relatedProducts] = await present([product, ...related]);
  return { ...main, relatedProducts };
}

async function listCategories(channel) {
  const app = String(channel || '').toUpperCase().includes('APP');
  const [all, counts] = await Promise.all([taxonomy.listAll('categories', { activeOnly: true }), taxonomy.productCounts('categories', visibleWhere(channel))]);
  return all
    .filter((c) => (app ? c.showOnCustomerApp : c.showOnWebsite))
    .sort(taxonomy.byOrderThenName)
    .map((c) => ({ ...c, productCount: counts.get(c.id) || 0 }));
}

async function listBrands(channel) {
  const [all, counts] = await Promise.all([taxonomy.listAll('brands', { activeOnly: true }), taxonomy.productCounts('brands', visibleWhere(channel))]);
  return all.sort(taxonomy.byOrderThenName).map((b) => ({ ...b, productCount: counts.get(b.id) || 0 }));
}

/** Home page rows. A row the admin has not curated falls back to sensible products. */
async function home(channel) {
  const where = visibleWhere(channel);
  const pick = async (flag, fallbackOrder) => {
    const args = { orderBy: [{ id: 'desc' }], take: 12, include: CARD_INCLUDE };
    const flagged = await crm.crmProduct.findMany({ ...args, where: { ...where, [flag]: true } });
    return flagged.length ? flagged : crm.crmProduct.findMany({ ...args, where, orderBy: fallbackOrder });
  };
  const [categories, brands, featured, newest, best] = await Promise.all([
    listCategories(channel),
    listBrands(channel),
    pick('is_featured', [{ total_stock: 'desc' }, { id: 'desc' }]),
    pick('is_new_arrival', [{ id: 'desc' }]),
    pick('is_best_seller', [{ total_stock: 'desc' }, { id: 'desc' }]),
  ]);
  const cards = await present([...featured, ...newest, ...best]);
  return {
    categories,
    brands,
    featuredProducts: cards.slice(0, featured.length),
    newArrivals: cards.slice(featured.length, featured.length + newest.length),
    bestSellers: cards.slice(featured.length + newest.length),
  };
}

module.exports = { listProducts, getProduct, findVisibleProduct, listCategories, listBrands, home };
