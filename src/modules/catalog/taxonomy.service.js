/**
 * Categories, brands, sizes and colours. They are CrmMasterRecord rows, the same ones the CRM
 * edits on its Masters screens, so both panels and the storefront always show one list.
 * The fields only the online store needs (slug, image, parent...) are kept in `data`.
 */
const { crm } = require('../../database');
const { conflict, notFound, badRequest } = require('../../common/http/errors');
const { parsePage, pageMeta } = require('../../common/http/pagination');
const { slugify } = require('../../common/utils/slug');

const dataOf = (row) => (row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});
const dataUrlFields = { categories: 'imageUrl', brands: 'logoUrl' };

const toCategory = (row) => {
  const d = dataOf(row);
  return {
    id: String(row.id),
    code: row.code,
    name: row.name,
    slug: d.slug || slugify(row.name) || String(row.id),
    description: d.description || null,
    commission: Number.isFinite(Number(d.commission)) ? Number(d.commission) : 0,
    createdBy: d.createdBy || d.created_by || 'System',
    parentId: d.parentId ? String(d.parentId) : null,
    displayOrder: Number(d.displayOrder || 0),
    isActive: row.active === 1,
    isFeatured: Boolean(d.isFeatured),
    showOnWebsite: d.showOnWebsite !== false,
    showOnCustomerApp: d.showOnCustomerApp !== false,
    imageUrl: d.imageUrl || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const toBrand = (row) => {
  const d = dataOf(row);
  return {
    id: String(row.id),
    code: row.code,
    name: row.name,
    slug: d.slug || slugify(row.name) || String(row.id),
    description: d.description || null,
    websiteUrl: d.websiteUrl || null,
    logoUrl: d.logoUrl || null,
    bannerUrl: d.bannerUrl || null,
    displayOrder: Number(d.displayOrder || 0),
    isActive: row.active === 1,
    isFeatured: Boolean(d.isFeatured),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const toSize = (row) => {
  const d = dataOf(row);
  return {
    id: String(row.id),
    label: row.name,
    value: row.name,
    name: row.name,
    code: row.code,
    sizeGroupId: d.sizeGroupId || d.size_group_id ? String(d.sizeGroupId || d.size_group_id) : null,
    sizeGroupName: d.sizeGroupName || d.size_group_name || null,
    displayOrder: Number(d.sort_order || 0),
    isActive: row.active === 1,
    active: row.active,
  };
};

const toColor = (row) => {
  const d = dataOf(row);
  return {
    ...toSize(row),
    colorHex: d.hex_code || null,
    swatchUrl: d.swatchUrl || d.swatch_url || d.imageUrl || null,
  };
};

const MAPPERS = { categories: toCategory, brands: toBrand, sizes: toSize, colors: toColor };
const PRODUCT_LINK = { categories: 'category_id', brands: 'brand_id' };

const byOrderThenName = (a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name);

async function listAll(collection, { activeOnly = false } = {}) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection, ...(activeOnly ? { active: 1 } : {}) },
    orderBy: { id: 'asc' },
  });
  return rows.map(MAPPERS[collection]);
}

/** Number of products per category or brand id. */
async function productCounts(collection, where = {}) {
  const field = PRODUCT_LINK[collection];
  const groups = await crm.crmProduct.groupBy({ by: [field], where: { active: 1, ...where }, _count: true });
  return new Map(groups.filter((g) => g[field]).map((g) => [String(g[field]), g._count]));
}

async function getRow(collection, id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id, collection } });
  if (!row) throw notFound('Record not found.');
  return row;
}

/** Page of categories or brands with their counts, for the admin tables. */
async function adminList(collection, query = {}) {
  const [all, counts] = await Promise.all([listAll(collection), productCounts(collection)]);
  const byId = new Map(all.map((c) => [c.id, c]));
  const children = new Map();
  all.forEach((c) => c.parentId && children.set(c.parentId, (children.get(c.parentId) || 0) + 1));

  const search = String(query.search || '').trim().toLowerCase();
  const rows = all
    .filter((c) => !search || `${c.name} ${c.slug} ${c.code || ''}`.toLowerCase().includes(search))
    .filter((c) => !query.isActive || String(c.isActive) === String(query.isActive))
    .filter((c) => {
      if (!query.parentId) return true;
      return ['root', 'none'].includes(String(query.parentId).toLowerCase()) ? !c.parentId : c.parentId === String(query.parentId);
    })
    .sort(byOrderThenName);

  const paging = parsePage(query, 50);
  const data = rows.slice(paging.skip, paging.skip + paging.take).map((c) => ({
    ...c,
    productCount: counts.get(c.id) || 0,
    ...(collection === 'categories'
      ? {
          subcategoryCount: children.get(c.id) || 0,
          parent: c.parentId && byId.has(c.parentId) ? { id: c.parentId, name: byId.get(c.parentId).name } : null,
        }
      : {}),
  }));
  return { data, meta: pageMeta(paging, rows.length) };
}

async function stats(collection) {
  const [all, counts] = await Promise.all([listAll(collection), productCounts(collection)]);
  const active = all.filter((c) => c.isActive).length;
  const withProducts = all.filter((c) => counts.get(c.id)).length;
  if (collection === 'brands') {
    return {
      totalBrands: all.length,
      activeBrands: active,
      inactiveBrands: all.length - active,
      brandsWithProducts: withProducts,
      brandsWithoutProducts: all.length - withProducts,
    };
  }
  return {
    totalCategories: all.length,
    activeCategories: active,
    inactiveCategories: all.length - active,
    totalSubcategories: all.filter((c) => c.parentId).length,
    categoriesWithoutProducts: all.length - withProducts,
  };
}

async function assertUnique(collection, { name, slug, code }, exceptId) {
  const all = await listAll(collection);
  const others = all.filter((c) => c.id !== String(exceptId || ''));
  if (name && others.some((c) => (c.name || c.label || '').toLowerCase() === name.toLowerCase())) {
    throw conflict(`"${name}" already exists.`, { code: 'DUPLICATE' });
  }
  if (code && others.some((c) => c.code && c.code.toLowerCase() === String(code).trim().toLowerCase())) {
    throw conflict(`Code "${code}" is already used.`, { code: 'DUPLICATE_CODE' });
  }
  if (slug && others.some((c) => c.slug === slug)) throw conflict(`The URL name "${slug}" is already used.`, { code: 'DUPLICATE' });
}

/** A category can't sit under itself or under one of its own subcategories. */
async function assertParent(id, parentId) {
  if (!parentId) return;
  const byId = new Map((await listAll('categories')).map((c) => [c.id, c]));
  if (!byId.has(String(parentId))) throw badRequest('Parent category not found.');
  for (let cursor = byId.get(String(parentId)), steps = 0; cursor && steps < 50; cursor = byId.get(cursor.parentId), steps += 1) {
    if (cursor.id === String(id)) throw badRequest('A category cannot be placed under itself or its own subcategory.');
  }
}

async function create(collection, { name, code, active = 1, ...data }) {
  const slug = MAPPERS[collection] === toSize || MAPPERS[collection] === toColor ? undefined : slugify(data.slug || name);
  await assertUnique(collection, { name, slug, code });
  if (collection === 'categories') await assertParent(null, data.parentId);
  const row = await crm.crmMasterRecord.create({
    data: { collection, name, code: code || null, active, data: { ...data, ...(slug ? { slug } : {}) } },
  });
  return MAPPERS[collection](row);
}

async function update(collection, id, { name, code, active, ...data }) {
  const row = await getRow(collection, id);
  const slug = data.slug ? slugify(data.slug) : undefined;
  await assertUnique(collection, { name, slug, code }, id);
  if (collection === 'categories' && data.parentId) await assertParent(id, data.parentId);
  const updated = await crm.$transaction(async (tx) => {
    const saved = await tx.crmMasterRecord.update({
      where: { id },
      data: { name, code, active, data: { ...dataOf(row), ...data, ...(slug ? { slug } : {}) } },
    });
    // Products keep a copy of the name for the CRM lists and reports.
    if (name && name !== row.name && PRODUCT_LINK[collection]) {
      const nameField = collection === 'brands' ? 'brand_name' : 'category_name';
      await tx.crmProduct.updateMany({ where: { [PRODUCT_LINK[collection]]: id }, data: { [nameField]: name } });
    }
    return saved;
  });
  return MAPPERS[collection](updated);
}

async function remove(collection, id) {
  const row = await getRow(collection, id);
  if (PRODUCT_LINK[collection]) {
    const used = await crm.crmProduct.count({ where: { [PRODUCT_LINK[collection]]: id } });
    if (used) throw conflict(`${row.name} is used by ${used} product${used === 1 ? '' : 's'}. Move them first or make it inactive.`);
  } else {
    const field = collection === 'sizes' ? 'size_name' : 'color_name';
    const used = await crm.crmVariant.count({ where: { [field]: row.name } });
    if (used) throw conflict(`${row.name} is used by ${used} product variant${used === 1 ? '' : 's'}.`);
  }
  if (collection === 'categories') {
    const children = (await listAll('categories')).filter((c) => c.parentId === String(id)).length;
    if (children) throw conflict(`${row.name} has ${children} subcategories. Delete or move them first.`);
  }
  await crm.crmMasterRecord.delete({ where: { id } });
}

const setImage = (collection, id, url) => update(collection, id, { [dataUrlFields[collection]]: url });

/** Finds a category or brand by id or slug. */
async function findByIdOrSlug(collection, idOrSlug) {
  const key = String(idOrSlug).toLowerCase();
  return (await listAll(collection)).find((c) => c.id === key || c.slug === key) || null;
}

/** The ids of a category and everything below it. */
async function categoryTreeIds(idOrSlug) {
  const all = await listAll('categories');
  const key = String(idOrSlug).toLowerCase();
  const root = all.find((c) => c.id === key || c.slug === key);
  if (!root) return [];
  const ids = new Set([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of all) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return [...ids].map(Number);
}

module.exports = {
  listAll, adminList, stats, create, update, remove, setImage, getRow, findByIdOrSlug, categoryTreeIds, productCounts,
  toCategory, toBrand, byOrderThenName,
};
