/**
 * Creating and changing products. The ecommerce admin and the CRM both save through here, so
 * a product always has a slug, at least one variant, and stock that matches its stock levels.
 */
const crypto = require('crypto');
const { crm, crmTransaction } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { slugify } = require('../../common/utils/slug');
const stock = require('../inventory/stock.service');

const PRODUCT_INCLUDE = {
  variants: { orderBy: { id: 'asc' }, include: { inventory: true } },
  images: { orderBy: [{ position: 'asc' }, { id: 'asc' }] },
};

const uniqueCode = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

async function uniqueSlug(tx, wanted, exceptId = 0) {
  const base = slugify(wanted) || 'product';
  const taken = new Set(
    (await tx.crmProduct.findMany({ where: { slug: { startsWith: base }, id: { not: exceptId } }, select: { slug: true } })).map((p) => p.slug)
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

async function getProduct(id, tx = crm) {
  const product = await tx.crmProduct.findUnique({ where: { id }, include: PRODUCT_INCLUDE });
  if (!product) throw notFound('Product not found.');
  return product;
}

/** Fills brand_name / category_name from the ids (or keeps the names when only those are given). */
async function withTaxonomyNames(tx, data) {
  const out = { ...data };
  for (const [idField, nameField, collection] of [
    ['brand_id', 'brand_name', 'brands'],
    ['category_id', 'category_name', 'categories'],
  ]) {
    if (out[idField]) {
      const row = await tx.crmMasterRecord.findFirst({ where: { id: out[idField], collection } });
      if (!row) throw badRequest(collection === 'brands' ? 'Brand not found.' : 'Category not found.');
      out[nameField] = row.name;
    } else if (out[idField] === null) {
      out[nameField] = null;
    } else if (out[nameField]) {
      const row = await tx.crmMasterRecord.findFirst({
        where: { collection, name: { equals: out[nameField], mode: 'insensitive' } },
      });
      if (row) out[idField] = row.id;
    }
  }
  return out;
}

async function assertCodesFree(tx, variants) {
  const seenItemCodes = new Set();
  const seenBarcodes = new Set();
  for (const v of variants) {
    const itemCode = typeof v.item_code === 'string' ? v.item_code.trim() : '';
    const barcode = typeof v.barcode === 'string' ? v.barcode.trim() : '';
    const excludeSelf = v.id ? { id: { not: Number(v.id) } } : {};

    if (itemCode) {
      const key = itemCode.toLowerCase();
      if (seenItemCodes.has(key)) {
        throw conflict(`Variant Item Code "${itemCode}" is used more than once in this product.`, {
          code: 'DUPLICATE_ITEM_CODE',
          field: 'item_code',
        });
      }
      seenItemCodes.add(key);

      const clash = await tx.crmVariant.findFirst({
        where: {
          OR: [
            { item_code: { equals: itemCode, mode: 'insensitive' } },
            { barcode: { equals: itemCode, mode: 'insensitive' } },
          ],
          ...excludeSelf,
        },
        select: { id: true, product_id: true, product_name: true, item_code: true, barcode: true },
      });
      if (clash) {
        const matchedField = clash.item_code?.toLowerCase() === key ? 'item_code' : 'barcode';
        throw conflict(
          `Variant Item Code "${itemCode}" is already assigned to product "${clash.product_name}" (${matchedField === 'barcode' ? 'barcode' : 'item code'}).`,
          { code: 'DUPLICATE_ITEM_CODE', field: 'item_code', conflictProductId: clash.product_id }
        );
      }
    }

    if (barcode) {
      const key = barcode.toLowerCase();
      if (seenBarcodes.has(key)) {
        throw conflict(`Barcode "${barcode}" is used more than once in this product.`, {
          code: 'DUPLICATE_BARCODE',
          field: 'barcode',
        });
      }
      seenBarcodes.add(key);

      const clash = await tx.crmVariant.findFirst({
        where: {
          OR: [
            { barcode: { equals: barcode, mode: 'insensitive' } },
            { item_code: { equals: barcode, mode: 'insensitive' } },
          ],
          ...excludeSelf,
        },
        select: { id: true, product_id: true, product_name: true, item_code: true, barcode: true },
      });
      if (clash) {
        const matchedField = clash.barcode?.toLowerCase() === key ? 'barcode' : 'item_code';
        throw conflict(
          `Barcode "${barcode}" is already assigned to product "${clash.product_name}" (${matchedField === 'barcode' ? 'barcode' : 'item code'}).`,
          { code: 'DUPLICATE_BARCODE', field: 'barcode', conflictProductId: clash.product_id }
        );
      }
    }
  }
}

const variantData = (v, product) => ({
  product_name: product.name,
  item_code: v.item_code,
  barcode: v.barcode,
  color_name: v.color_name,
  size_name: v.size_name,
  mrp: v.mrp,
  purchase_price: v.purchase_price,
  selling_price: v.selling_price,
  tax_rate: v.tax_rate,
  commission_percent: v.commission_percent,
});

async function insertVariant(tx, product, variant, { branch, actor }) {
  const itemCode = variant.item_code || uniqueCode(product.sku_prefix || 'HK');
  const row = await tx.crmVariant.create({
    data: {
      ...variantData({ ...variant, item_code: itemCode, barcode: variant.barcode || itemCode }, product),
      mrp: variant.mrp ?? product.mrp,
      selling_price: variant.selling_price ?? product.selling_price,
      purchase_price: variant.purchase_price ?? product.purchase_price,
      tax_rate: variant.tax_rate ?? product.tax_rate,
      commission_percent: variant.commission_percent ?? product.commission_percent,
      branch_name: branch?.name,
      product_id: product.id,
    },
  });
  const shelf = branch || (await tx.crmBranch.findFirst({ where: { active: 1 }, orderBy: [{ is_default: 'desc' }, { id: 'asc' }] }));
  // Items without stock are listed in the inventory too, as out of stock.
  if (shelf) await stock.levelOf(tx, row.id, shelf.id);
  if (variant.stock > 0) {
    await stock.addStock(tx, {
      lines: [{ variantId: row.id, qty: variant.stock }],
      branch: shelf || (await stock.defaultBranch(tx)),
      info: { type: stock.MOVEMENT.STOCK_IN, reference: product.sku, referenceType: 'OPENING_STOCK', reason: 'Opening stock', actor },
    });
  }
  return row;
}

/**
 * product: CrmProduct columns. variants: [{ item_code, barcode, size_name, color_name, mrp,
 * selling_price, stock }]. images: URLs already uploaded.
 */
async function createProduct({ product, variants = [], images = [], branchId, actor }) {
  return crmTransaction(async (tx) => {
    const data = await withTaxonomyNames(tx, product);
    const sku = data.sku || variants[0]?.item_code || uniqueCode(data.sku_prefix || 'HK');
    await assertCodesFree(tx, variants);
    const created = await tx.crmProduct.create({
      data: { ...data, sku, barcode: data.barcode || sku, slug: await uniqueSlug(tx, data.slug || data.name), active: data.status === 'ARCHIVED' ? 0 : 1 },
    });

    const branch = branchId ? await stock.resolveBranch(tx, branchId) : null;
    const rows = variants.length ? variants : [{ item_code: `${sku}-STD`, barcode: data.barcode || sku, size_name: 'Free', color_name: 'Default' }];
    for (const variant of rows) await insertVariant(tx, created, variant, { branch, actor });
    await tx.crmProduct.update({ where: { id: created.id }, data: { variant_count: rows.length } });

    if (images.length) {
      await tx.productImage.createMany({
        data: images.map((url, position) => ({ product_id: created.id, url, position, is_primary: position === 0 })),
      });
    }
    return getProduct(created.id, tx);
  });
}

/** Only the given columns change. `variants` (optional) are matched by id, then by SKU; new ones are added. */
async function updateProduct(id, { product, variants, actor }) {
  return crmTransaction(async (tx) => {
    const current = await getProduct(id, tx);
    const data = await withTaxonomyNames(tx, product);
    if (data.slug) data.slug = await uniqueSlug(tx, data.slug, id);
    if (data.status) data.active = data.status === 'ARCHIVED' ? 0 : 1;
    else if (data.active !== undefined) data.status = data.active ? (current.status === 'ARCHIVED' ? 'ACTIVE' : current.status) : 'ARCHIVED';
    const updated = await tx.crmProduct.update({ where: { id }, data });
    if (data.name && data.name !== current.name) {
      await tx.crmVariant.updateMany({ where: { product_id: id }, data: { product_name: data.name } });
    }

    // One-variant products are edited as a single thing in both panels: its price is the product's price.
    const only = current.variants.length === 1 ? current.variants[0] : null;
    if (only && !variants) {
      const prices = Object.fromEntries(
        ['mrp', 'selling_price', 'purchase_price', 'commission_percent', 'tax_rate'].filter((k) => data[k] !== undefined).map((k) => [k, data[k]])
      );
      if (Object.keys(prices).length) await tx.crmVariant.update({ where: { id: only.id }, data: prices });
    }

    for (const variant of variants || []) {
      const existing = current.variants.find((v) => v.id === variant.id || (!variant.id && v.item_code === variant.item_code));
      await assertCodesFree(tx, [{ ...variant, id: existing?.id }]);
      if (!existing) {
        await insertVariant(tx, updated, variant, { actor });
        continue;
      }
      await tx.crmVariant.update({ where: { id: existing.id }, data: variantData(variant, updated) });
      if (variant.stock !== undefined) await setVariantStock(tx, existing, variant.stock, actor);
    }
    await tx.crmProduct.update({ where: { id }, data: { variant_count: await tx.crmVariant.count({ where: { product_id: id } }) } });
    return getProduct(id, tx);
  });
}

async function setVariantStock(tx, variant, quantity, actor) {
  const level = await tx.crmInventoryLevel.findFirst({ where: { variant_id: variant.id }, orderBy: { on_hand: 'desc' }, include: { branch: true } });
  await stock.setFreeStock(tx, {
    variantId: variant.id,
    branch: level?.branch || (await stock.defaultBranch(tx)),
    quantity,
    info: { type: stock.MOVEMENT.STOCK_CORRECTION, referenceType: 'PRODUCT_EDIT', reason: 'Stock changed on the product form', actor },
  });
}

/** Archived products disappear from the shop and the till but stay on old bills and orders. */
const archiveProducts = (ids) =>
  crm.crmProduct.updateMany({ where: { id: { in: ids } }, data: { status: 'ARCHIVED', active: 0 } });

async function duplicateProduct(id, actor) {
  const source = await getProduct(id);
  const { id: _id, createdAt, updatedAt, variants, images, slug, sku, barcode, total_stock, variant_count, active, ...fields } = source;
  return createProduct({
    product: { ...fields, tags: fields.tags ?? [], name: `${source.name} (Copy)`, status: 'DRAFT' },
    variants: variants.map((v) => ({
      size_name: v.size_name, color_name: v.color_name, mrp: v.mrp, selling_price: v.selling_price,
      purchase_price: v.purchase_price, tax_rate: v.tax_rate, commission_percent: v.commission_percent, stock: 0,
    })),
    images: images.map((i) => i.url),
    actor,
  });
}

/** Images: the first by position is what lists show; `is_primary` always marks that one. */
async function renumberImages(tx, productId, orderedIds) {
  // One after the other: a transaction has a single connection.
  for (const [position, imageId] of orderedIds.entries()) {
    await tx.productImage.update({ where: { id: imageId, product_id: productId }, data: { position, is_primary: position === 0 } });
  }
}

const imageIds = async (tx, productId) =>
  (await tx.productImage.findMany({ where: { product_id: productId }, orderBy: [{ position: 'asc' }, { id: 'asc' }] })).map((i) => i.id);

async function addImage(productId, { url, fileName }, isPrimary) {
  return crmTransaction(async (tx) => {
    await getProduct(productId, tx);
    const existing = await imageIds(tx, productId);
    const image = await tx.productImage.create({ data: { product_id: productId, url, file_name: fileName, position: existing.length } });
    await renumberImages(tx, productId, isPrimary ? [image.id, ...existing] : [...existing, image.id]);
    return tx.productImage.findUnique({ where: { id: image.id } });
  });
}

async function reorderImages(productId, wantedIds) {
  return crmTransaction(async (tx) => {
    const existing = await imageIds(tx, productId);
    const known = wantedIds.filter((id) => existing.includes(id));
    await renumberImages(tx, productId, [...new Set([...known, ...existing])]);
    return tx.productImage.findMany({ where: { product_id: productId }, orderBy: { position: 'asc' } });
  });
}

async function findImage(productId, imageId) {
  const image = await crm.productImage.findFirst({ where: { id: imageId, product_id: productId } });
  if (!image) throw notFound('Image not found.');
  return image;
}

async function removeImage(productId, imageId) {
  await findImage(productId, imageId);
  await crmTransaction(async (tx) => {
    await tx.productImage.delete({ where: { id: imageId } });
    await renumberImages(tx, productId, await imageIds(tx, productId));
  });
}

module.exports = {
  PRODUCT_INCLUDE, getProduct, createProduct, updateProduct, archiveProducts, duplicateProduct, setVariantStock, assertCodesFree,
  addImage, reorderImages, findImage, removeImage,
};
