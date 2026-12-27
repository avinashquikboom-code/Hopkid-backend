/**
 * Dynamic Size Guide / Size Chart Management service.
 * Stored in `crm.crmMasterRecord` under `collection: 'size-guides'` so it works immediately
 * without requiring schema migrations or duplicating product/size master records.
 *
 * Assignment priority for storefront product lookup:
 *   1. Product-specific active size guide
 *   2. Subcategory active size guide
 *   3. Category active size guide (including parent category fallback)
 */
const crypto = require('crypto');
const { crm } = require('../../database');
const { conflict, notFound, badRequest } = require('../../common/http/errors');
const { parsePage, pageMeta } = require('../../common/http/pagination');

const COLLECTION = 'size-guides';
const UNITS = new Set(['INCHES', 'CM']);
const DISPLAY_TYPES = new Set(['TABLE', 'IMAGE', 'BOTH']);

const dataOf = (row) => (row?.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});
const uniqStrings = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((x) => String(x || '').trim()).filter(Boolean))];

function normalizeColumns(rawCols) {
  if (!Array.isArray(rawCols)) return [];
  const seen = new Set();
  const out = [];
  rawCols.forEach((col, idx) => {
    const columnName = String(col?.columnName ?? col?.name ?? col?.label ?? '').trim().slice(0, 60);
    if (!columnName) return;
    const key = columnName.toLowerCase();
    if (seen.has(key)) throw badRequest(`Duplicate measurement column "${columnName}".`);
    seen.add(key);
    out.push({
      id: String(col?.id || `col_${crypto.randomUUID().slice(0, 8)}`),
      columnName,
      displayOrder: Number.isFinite(Number(col?.displayOrder)) ? Number(col.displayOrder) : idx,
    });
  });
  return out.sort((a, b) => a.displayOrder - b.displayOrder).map((c, idx) => ({ ...c, displayOrder: idx }));
}

function normalizeRows(rawRows, columns) {
  if (!Array.isArray(rawRows)) return [];
  const validColIds = new Set(columns.map((c) => c.id));
  const out = [];
  rawRows.forEach((r, idx) => {
    const sizeLabel = String(r?.sizeLabel ?? r?.size ?? '').trim().slice(0, 40);
    if (!sizeLabel) return;
    const rawVals = r?.measurementValues && typeof r.measurementValues === 'object' ? r.measurementValues : {};
    const measurementValues = {};
    for (const [k, v] of Object.entries(rawVals)) {
      if (validColIds.has(k) || columns.some((c) => c.columnName === k)) {
        measurementValues[k] = String(v ?? '').trim().slice(0, 40);
      }
    }
    out.push({
      id: String(r?.id || `row_${crypto.randomUUID().slice(0, 8)}`),
      sizeLabel,
      measurementValues,
      displayOrder: Number.isFinite(Number(r?.displayOrder)) ? Number(r.displayOrder) : idx,
    });
  });
  return out.sort((a, b) => a.displayOrder - b.displayOrder).map((r, idx) => ({ ...r, displayOrder: idx }));
}

function normalizeUnit(raw, fallback = 'INCHES') {
  const u = String(raw ?? fallback).trim().toUpperCase();
  if (u === 'IN' || u === 'INCH') return 'INCHES';
  return UNITS.has(u) ? u : fallback;
}

function normalizeDisplayType(raw, fallback = 'TABLE') {
  const t = String(raw ?? fallback).trim().toUpperCase();
  return DISPLAY_TYPES.has(t) ? t : fallback;
}

function toSizeGuide(row) {
  const d = dataOf(row);
  const columns = Array.isArray(d.columns) ? d.columns : [];
  const rows = Array.isArray(d.rows) ? d.rows : [];
  return {
    id: String(row.id),
    name: row.name,
    code: row.code || null,
    description: d.description || null,
    genderAgeGroup: d.genderAgeGroup || null,
    measurementUnit: normalizeUnit(d.measurementUnit),
    displayType: normalizeDisplayType(d.displayType),
    imageUrl: d.imageUrl || null,
    mobileImageUrl: d.mobileImageUrl || null,
    instructions: d.instructions || null,
    notes: d.notes || null,
    displayOrder: Number.isFinite(Number(d.displayOrder)) ? Number(d.displayOrder) : 0,
    isActive: row.active === 1,
    columns,
    rows,
    categoryIds: uniqStrings(d.categoryIds),
    subcategoryIds: uniqStrings(d.subcategoryIds),
    productIds: uniqStrings(d.productIds),
    sizeCount: rows.length,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const byOrderThenUpdated = (a, b) =>
  a.displayOrder - b.displayOrder ||
  new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();

async function getRow(id) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: COLLECTION } });
  if (!row) throw notFound('Size guide not found.');
  return row;
}

async function listAll({ activeOnly = false } = {}) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: COLLECTION, ...(activeOnly ? { active: 1 } : {}) },
    orderBy: { id: 'desc' },
  });
  return rows.map(toSizeGuide);
}

async function hydrateNames(guides) {
  const catIds = new Set();
  const subIds = new Set();
  const prodIds = new Set();
  for (const g of guides) {
    g.categoryIds.forEach((id) => /^\d+$/.test(id) && catIds.add(Number(id)));
    g.subcategoryIds.forEach((id) => /^\d+$/.test(id) && subIds.add(Number(id)));
    g.productIds.forEach((id) => /^\d+$/.test(id) && prodIds.add(Number(id)));
  }
  const [cats, subs, prods] = await Promise.all([
    catIds.size ? crm.crmMasterRecord.findMany({ where: { id: { in: [...catIds] } }, select: { id: true, name: true } }) : [],
    subIds.size ? crm.crmMasterRecord.findMany({ where: { id: { in: [...subIds] } }, select: { id: true, name: true } }) : [],
    prodIds.size ? crm.crmProduct.findMany({ where: { id: { in: [...prodIds] } }, select: { id: true, name: true } }) : [],
  ]);
  const catMap = new Map(cats.map((c) => [String(c.id), c.name]));
  const subMap = new Map(subs.map((s) => [String(s.id), s.name]));
  const prodMap = new Map(prods.map((p) => [String(p.id), p.name]));

  return guides.map((g) => ({
    ...g,
    categories: g.categoryIds.map((id) => ({ id, name: catMap.get(id) || `#${id}` })),
    subcategories: g.subcategoryIds.map((id) => ({ id, name: subMap.get(id) || `#${id}` })),
    products: g.productIds.map((id) => ({ id, name: prodMap.get(id) || `#${id}` })),
  }));
}

async function listAdmin(query = {}) {
  const all = await listAll();
  const search = String(query.search || '').trim().toLowerCase();
  const categoryId = String(query.categoryId || '').trim();
  const isActiveParam = query.isActive !== undefined && query.isActive !== '' ? String(query.isActive) : null;

  const filtered = all
    .filter((g) => !search || `${g.name} ${g.description || ''} ${g.genderAgeGroup || ''}`.toLowerCase().includes(search))
    .filter((g) => !categoryId || g.categoryIds.includes(categoryId) || g.subcategoryIds.includes(categoryId))
    .filter((g) => isActiveParam === null || String(g.isActive) === isActiveParam)
    .sort(byOrderThenUpdated);

  const paging = parsePage(query, 20);
  const pageItems = filtered.slice(paging.skip, paging.skip + paging.take);
  const data = await hydrateNames(pageItems);
  return { data, meta: pageMeta(paging, filtered.length) };
}

async function getById(id) {
  const row = await getRow(id);
  const [hydrated] = await hydrateNames([toSizeGuide(row)]);
  return hydrated;
}

function buildData(body = {}, existing = {}) {
  const columns = body.columns !== undefined ? normalizeColumns(body.columns) : (existing.columns || []);
  const rows = body.rows !== undefined ? normalizeRows(body.rows, columns) : (existing.rows || []);
  return {
    ...existing,
    description: body.description !== undefined ? (body.description ? String(body.description).trim().slice(0, 2000) : null) : (existing.description ?? null),
    genderAgeGroup: body.genderAgeGroup !== undefined ? (body.genderAgeGroup ? String(body.genderAgeGroup).trim().slice(0, 80) : null) : (existing.genderAgeGroup ?? null),
    measurementUnit: body.measurementUnit !== undefined ? normalizeUnit(body.measurementUnit) : normalizeUnit(existing.measurementUnit),
    displayType: body.displayType !== undefined ? normalizeDisplayType(body.displayType) : normalizeDisplayType(existing.displayType),
    imageUrl: body.imageUrl !== undefined ? (body.imageUrl ? String(body.imageUrl).trim().slice(0, 1000) : null) : (existing.imageUrl ?? null),
    mobileImageUrl: body.mobileImageUrl !== undefined ? (body.mobileImageUrl ? String(body.mobileImageUrl).trim().slice(0, 1000) : null) : (existing.mobileImageUrl ?? null),
    instructions: body.instructions !== undefined ? (body.instructions ? String(body.instructions).trim().slice(0, 2000) : null) : (existing.instructions ?? null),
    notes: body.notes !== undefined ? (body.notes ? String(body.notes).trim().slice(0, 1000) : null) : (existing.notes ?? null),
    displayOrder: body.displayOrder !== undefined ? (Number.isFinite(Number(body.displayOrder)) ? Number(body.displayOrder) : 0) : (existing.displayOrder ?? 0),
    columns,
    rows,
    categoryIds: body.categoryIds !== undefined ? uniqStrings(body.categoryIds) : uniqStrings(existing.categoryIds),
    subcategoryIds: body.subcategoryIds !== undefined ? uniqStrings(body.subcategoryIds) : uniqStrings(existing.subcategoryIds),
    productIds: body.productIds !== undefined ? uniqStrings(body.productIds) : uniqStrings(existing.productIds),
  };
}

async function create(body = {}) {
  const name = String(body.name || '').trim().slice(0, 140);
  if (!name) throw badRequest('Size Guide Name is required.');
  const data = buildData(body, {});
  const active = body.isActive === false || body.active === 0 ? 0 : 1;
  const created = await crm.crmMasterRecord.create({
    data: {
      collection: COLLECTION,
      name,
      code: body.code ? String(body.code).trim().slice(0, 60) : null,
      active,
      data,
    },
  });
  const [hydrated] = await hydrateNames([toSizeGuide(created)]);
  return hydrated;
}

async function update(id, body = {}) {
  const existingRow = await getRow(id);
  const existingData = dataOf(existingRow);
  const name = body.name !== undefined ? String(body.name || '').trim().slice(0, 140) : existingRow.name;
  if (!name) throw badRequest('Size Guide Name is required.');
  const data = buildData(body, existingData);
  const active =
    body.isActive !== undefined
      ? (body.isActive ? 1 : 0)
      : body.active !== undefined
        ? (Number(body.active) ? 1 : 0)
        : existingRow.active;
  const updated = await crm.crmMasterRecord.update({
    where: { id: existingRow.id },
    data: {
      name,
      code: body.code !== undefined ? (body.code ? String(body.code).trim().slice(0, 60) : null) : existingRow.code,
      active,
      data,
    },
  });
  const [hydrated] = await hydrateNames([toSizeGuide(updated)]);
  return hydrated;
}

async function setStatus(id, isActive) {
  return update(id, { isActive: Boolean(isActive) });
}

async function setImage(id, url, target = 'desktop') {
  return update(id, target === 'mobile' ? { mobileImageUrl: url } : { imageUrl: url });
}

async function assignCategory(id, categoryId, isSubcategory = false) {
  const existingRow = await getRow(id);
  const existingData = dataOf(existingRow);
  const cid = String(categoryId || '').trim();
  if (!cid) throw badRequest('categoryId is required.');
  const field = isSubcategory ? 'subcategoryIds' : 'categoryIds';
  const nextIds = uniqStrings([...(existingData[field] || []), cid]);
  return update(id, { [field]: nextIds });
}

async function assignProduct(id, productId) {
  const existingRow = await getRow(id);
  const existingData = dataOf(existingRow);
  const pid = String(productId || '').trim();
  if (!pid) throw badRequest('productId is required.');
  const nextIds = uniqStrings([...(existingData.productIds || []), pid]);
  return update(id, { productIds: nextIds });
}

async function remove(id, { force = false } = {}) {
  const row = await getRow(id);
  const guide = toSizeGuide(row);
  if (!force && guide.productIds.length > 0) {
    throw conflict(
      `"${guide.name}" is currently assigned to ${guide.productIds.length} product(s). Unassign them before deleting.`
    );
  }
  await crm.crmMasterRecord.delete({ where: { id: row.id } });
  return { deleted: true, id: String(row.id) };
}

/**
 * Resolves the active size guide for a storefront product by priority:
 *   1. Product-specific guide
 *   2. Subcategory guide
 *   3. Category guide (including parent category)
 */
async function getForProduct(idOrSlug) {
  const raw = String(idOrSlug || '').trim();
  if (!raw) return null;
  const where = /^\d{1,9}$/.test(raw)
    ? { OR: [{ id: Number(raw) }, { slug: raw }] }
    : { slug: raw.toLowerCase() };

  const product = await crm.crmProduct.findFirst({
    where,
    select: { id: true, category_id: true, sub_category_id: true },
  });
  if (!product) return null;

  const activeGuides = (await listAll({ activeOnly: true })).sort(byOrderThenUpdated);
  if (!activeGuides.length) return null;

  const pid = String(product.id);
  const subId = product.sub_category_id ? String(product.sub_category_id) : null;
  const catId = product.category_id ? String(product.category_id) : null;

  // 1. Product-specific
  const byProduct = activeGuides.find((g) => g.productIds.includes(pid));
  if (byProduct) return toPublicSizeGuide(byProduct, 'product');

  // 2. Subcategory
  if (subId) {
    const bySub = activeGuides.find((g) => g.subcategoryIds.includes(subId) || g.categoryIds.includes(subId));
    if (bySub) return toPublicSizeGuide(bySub, 'subcategory');
  }

  // 3. Category (+ parent category walk)
  if (catId) {
    const byCat = activeGuides.find((g) => g.categoryIds.includes(catId));
    if (byCat) return toPublicSizeGuide(byCat, 'category');

    // Check parent category if category has a parentId
    const catRow = await crm.crmMasterRecord.findFirst({ where: { id: Number(catId), collection: 'categories' } });
    const parentId = dataOf(catRow)?.parentId ? String(dataOf(catRow).parentId) : null;
    if (parentId) {
      const byParent = activeGuides.find((g) => g.categoryIds.includes(parentId));
      if (byParent) return toPublicSizeGuide(byParent, 'category');
    }
  }

  return null;
}

function toPublicSizeGuide(g, matchedBy) {
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    genderAgeGroup: g.genderAgeGroup,
    measurementUnit: g.measurementUnit,
    displayType: g.displayType,
    imageUrl: g.imageUrl,
    mobileImageUrl: g.mobileImageUrl,
    instructions: g.instructions,
    notes: g.notes,
    columns: g.columns,
    rows: g.rows,
    matchedBy,
  };
}

module.exports = {
  COLLECTION,
  listAdmin,
  getById,
  create,
  update,
  setStatus,
  setImage,
  assignCategory,
  assignProduct,
  remove,
  getForProduct,
};
