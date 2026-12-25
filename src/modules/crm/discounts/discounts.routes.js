/**
 * Discount Management API & centralized calculation service.
 * Reuses CrmMasterRecord (collection: 'crm_discounts') — zero destructive schema migration.
 */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { idOf } = require('../../../common/validators/fields');
const { money } = require('../../../common/utils/documentNumber');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('crm', action)];
const COLLECTION = 'crm_discounts';

const MODES = ['NORMAL', 'RANGE_WISE', 'BUY_X_GET_Y', 'PRODUCT_FIXED_AMOUNT'];

function effectiveStatus(row) {
  const d = row.data || {};
  if (row.active === 0 || d.is_active === false) return 'INACTIVE';
  if (d.has_end_date && d.end_at) {
    const endMs = new Date(d.end_at).getTime();
    if (!Number.isNaN(endMs) && endMs < Date.now()) return 'EXPIRED';
  }
  return 'ACTIVE';
}

function presentDiscount(row) {
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  const status = effectiveStatus(row);
  return {
    id: row.id,
    code: row.code || d.discount_code || '',
    title: row.name || d.title || '',
    discount_code: d.discount_code || row.code || '',
    discount_mode: d.discount_mode || 'NORMAL',
    discount_applicable: d.discount_applicable || 'PRODUCT_WISE',
    discount_type: d.discount_type || 'PERCENTAGE',
    discount_value: Number(d.discount_value || d.value || 0),
    auto_apply: Boolean(d.auto_apply),
    exclude_already_discounted: Boolean(d.exclude_already_discounted),
    ranges: Array.isArray(d.ranges) ? d.ranges : [],
    buy_get: d.buy_get || { buy_qty: 2, get_qty: 1, reward_type: 'FREE', reward_value: 100 },
    fixed_price: Number(d.fixed_price || 0),
    branch_ids: Array.isArray(d.branch_ids) ? d.branch_ids.map(Number) : [],
    target_type: d.target_type || 'ENTIRE_SELECTION',
    apply_entire_selection: d.apply_entire_selection !== false,
    target_category_ids: Array.isArray(d.target_category_ids) ? d.target_category_ids.map(Number) : [],
    target_sub_category_ids: Array.isArray(d.target_sub_category_ids) ? d.target_sub_category_ids.map(Number) : [],
    target_brand_ids: Array.isArray(d.target_brand_ids) ? d.target_brand_ids.map(Number) : [],
    target_design_nos: Array.isArray(d.target_design_nos) ? d.target_design_nos : [],
    target_product_ids: Array.isArray(d.target_product_ids) ? d.target_product_ids.map(Number) : [],
    excluded_product_ids: Array.isArray(d.excluded_product_ids) ? d.excluded_product_ids.map(Number) : [],
    barcodes: {
      applied: Array.isArray(d.barcodes?.applied) ? d.barcodes.applied : [],
      given_to: Array.isArray(d.barcodes?.given_to) ? d.barcodes.given_to : [],
      exclude: Array.isArray(d.barcodes?.exclude) ? d.barcodes.exclude : [],
      exclude_given: Array.isArray(d.barcodes?.exclude_given) ? d.barcodes.exclude_given : [],
    },
    min_requirement_type: d.min_requirement_type || 'NONE',
    min_purchase_amount: Number(d.min_purchase_amount || 0),
    min_quantity: Number(d.min_quantity || d.min_qty || 0),
    start_at: d.start_at || d.valid_from || '',
    has_end_date: Boolean(d.has_end_date || d.end_at || d.valid_to),
    end_at: d.end_at || d.valid_to || '',
    is_active: row.active !== 0 && d.is_active !== false,
    status,
    created_by: d.created_by || 'Admin',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validateAndNormalizePayload(body, user) {
  const title = String(body.title || body.name || '').trim();
  if (!title) throw badRequest('Discount title is required.');

  const mode = String(body.discount_mode || 'NORMAL').toUpperCase();
  if (!MODES.includes(mode)) throw badRequest(`discount_mode must be one of: ${MODES.join(', ')}`);

  const discountType = String(body.discount_type || 'PERCENTAGE').toUpperCase() === 'FIXED' ? 'FIXED' : 'PERCENTAGE';
  const discountValue = Number(body.discount_value || 0);
  if (mode === 'NORMAL') {
    if (!Number.isFinite(discountValue) || discountValue <= 0) throw badRequest('Discount value must be greater than 0.');
    if (discountType === 'PERCENTAGE' && discountValue > 100) throw badRequest('Percentage discount cannot exceed 100%.');
  }

  const ranges = Array.isArray(body.ranges) ? body.ranges : [];
  if (mode === 'RANGE_WISE') {
    if (ranges.length === 0) throw badRequest('Add at least one slab for Range-wise discount.');
    for (const r of ranges) {
      if (Number(r.min_amount) < 0) throw badRequest('Range minimum amount cannot be negative.');
      if (r.max_amount !== '' && r.max_amount !== null && r.max_amount !== undefined && Number(r.max_amount) < Number(r.min_amount)) {
        throw badRequest('Range maximum amount must be greater than or equal to minimum amount.');
      }
      if (String(r.discount_type || 'PERCENTAGE').toUpperCase() === 'PERCENTAGE' && Number(r.discount_value) > 100) {
        throw badRequest('Range percentage discount cannot exceed 100%.');
      }
    }
  }

  const hasEndDate = Boolean(body.has_end_date);
  const startAt = String(body.start_at || '').trim();
  const endAt = hasEndDate ? String(body.end_at || '').trim() : '';
  if (hasEndDate && startAt && endAt && new Date(endAt) <= new Date(startAt)) {
    throw badRequest('End Date & Time must be later than Start Date & Time.');
  }

  const discountCode = String(body.discount_code || body.code || '').trim().toUpperCase();
  const isActive = body.is_active !== false;

  return {
    title,
    discount_code: discountCode,
    discount_mode: mode,
    discount_applicable: String(body.discount_applicable || 'PRODUCT_WISE').toUpperCase() === 'ENTIRE_BILL' ? 'ENTIRE_BILL' : 'PRODUCT_WISE',
    discount_type: discountType,
    discount_value: discountValue,
    auto_apply: Boolean(body.auto_apply),
    exclude_already_discounted: Boolean(body.exclude_already_discounted),
    ranges: ranges.map((r) => ({
      min_amount: Number(r.min_amount || 0),
      max_amount: r.max_amount === '' || r.max_amount === null || r.max_amount === undefined ? null : Number(r.max_amount),
      discount_type: String(r.discount_type || 'PERCENTAGE').toUpperCase() === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
      discount_value: Number(r.discount_value || 0),
    })),
    buy_get: {
      buy_qty: Math.max(1, Math.floor(Number(body.buy_get?.buy_qty || 1))),
      get_qty: Math.max(1, Math.floor(Number(body.buy_get?.get_qty || 1))),
      reward_type: String(body.buy_get?.reward_type || 'FREE').toUpperCase(),
      reward_value: Math.max(0, Number(body.buy_get?.reward_value ?? 100)),
    },
    fixed_price: Math.max(0, Number(body.fixed_price || 0)),
    branch_ids: Array.isArray(body.branch_ids) ? body.branch_ids.map(Number).filter((n) => n > 0) : [],
    target_type: String(body.target_type || 'ENTIRE_SELECTION').toUpperCase(),
    apply_entire_selection: Boolean(body.apply_entire_selection ?? true),
    target_category_ids: Array.isArray(body.target_category_ids) ? body.target_category_ids.map(Number).filter((n) => n > 0) : [],
    target_sub_category_ids: Array.isArray(body.target_sub_category_ids) ? body.target_sub_category_ids.map(Number).filter((n) => n > 0) : [],
    target_brand_ids: Array.isArray(body.target_brand_ids) ? body.target_brand_ids.map(Number).filter((n) => n > 0) : [],
    target_design_nos: Array.isArray(body.target_design_nos) ? body.target_design_nos.map((s) => String(s).trim()).filter(Boolean) : [],
    target_product_ids: Array.isArray(body.target_product_ids) ? body.target_product_ids.map(Number).filter((n) => n > 0) : [],
    excluded_product_ids: Array.isArray(body.excluded_product_ids) ? body.excluded_product_ids.map(Number).filter((n) => n > 0) : [],
    barcodes: {
      applied: Array.isArray(body.barcodes?.applied) ? body.barcodes.applied.map((s) => String(s).trim()).filter(Boolean) : [],
      given_to: Array.isArray(body.barcodes?.given_to) ? body.barcodes.given_to.map((s) => String(s).trim()).filter(Boolean) : [],
      exclude: Array.isArray(body.barcodes?.exclude) ? body.barcodes.exclude.map((s) => String(s).trim()).filter(Boolean) : [],
      exclude_given: Array.isArray(body.barcodes?.exclude_given) ? body.barcodes.exclude_given.map((s) => String(s).trim()).filter(Boolean) : [],
    },
    min_requirement_type: ['NONE', 'AMOUNT', 'QUANTITY'].includes(String(body.min_requirement_type || 'NONE').toUpperCase())
      ? String(body.min_requirement_type).toUpperCase()
      : 'NONE',
    min_purchase_amount: Math.max(0, Number(body.min_purchase_amount || 0)),
    min_quantity: Math.max(0, Math.floor(Number(body.min_quantity || 0))),
    start_at: startAt,
    has_end_date: hasEndDate,
    end_at: endAt,
    is_active: isActive,
    created_by: body.created_by || user?.name || 'Admin',
  };
}

/** Reusable backend discount evaluation engine for POS & Ecommerce checkout. */
async function evaluateDiscounts({ branchId = null, billAmount = 0, totalQty = 0, items = [], code = '' }) {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: COLLECTION, active: 1 } });
  const now = Date.now();
  const applied = [];

  for (const row of rows) {
    const d = presentDiscount(row);
    if (d.status !== 'ACTIVE') continue;
    if (d.start_at && new Date(d.start_at).getTime() > now) continue;
    if (d.branch_ids.length > 0 && branchId && !d.branch_ids.includes(Number(branchId))) continue;
    if (code && d.discount_code && d.discount_code !== String(code).trim().toUpperCase()) continue;
    if (!code && !d.auto_apply) continue;
    if (d.min_requirement_type === 'AMOUNT' && billAmount < d.min_purchase_amount) continue;
    if (d.min_requirement_type === 'QUANTITY' && totalQty < d.min_quantity) continue;

    let discountAmount = 0;
    if (d.discount_mode === 'NORMAL') {
      discountAmount = d.discount_type === 'PERCENTAGE'
        ? money((billAmount * d.discount_value) / 100)
        : money(Math.min(billAmount, d.discount_value));
    } else if (d.discount_mode === 'RANGE_WISE') {
      const slab = d.ranges.find((r) => billAmount >= r.min_amount && (r.max_amount === null || billAmount <= r.max_amount));
      if (slab) {
        discountAmount = slab.discount_type === 'PERCENTAGE'
          ? money((billAmount * slab.discount_value) / 100)
          : money(Math.min(billAmount, slab.discount_value));
      }
    } else if (d.discount_mode === 'BUY_X_GET_Y') {
      const bundle = d.buy_get.buy_qty + d.buy_get.get_qty;
      const freeUnits = Math.floor(totalQty / bundle) * d.buy_get.get_qty;
      if (freeUnits > 0 && items.length > 0) {
        const sortedPrices = items
          .flatMap((it) => Array.from({ length: Math.max(1, Number(it.qty || 1)) }, () => Number(it.unit_price || it.mrp || 0)))
          .sort((a, b) => a - b);
        const rawSavings = sortedPrices.slice(0, freeUnits).reduce((s, p) => s + p, 0);
        discountAmount = d.buy_get.reward_type === 'FREE' ? money(rawSavings) : money((rawSavings * d.buy_get.reward_value) / 100);
      }
    } else if (d.discount_mode === 'PRODUCT_FIXED_AMOUNT' && d.fixed_price > 0) {
      for (const it of items) {
        const price = Number(it.unit_price || it.mrp || 0);
        if (price > d.fixed_price) {
          discountAmount = money(discountAmount + (price - d.fixed_price) * Number(it.qty || 1));
        }
      }
    }

    if (discountAmount > 0) {
      applied.push({ id: d.id, title: d.title, code: d.discount_code, mode: d.discount_mode, discount_amount: discountAmount });
    }
  }
  return applied;
}

router.get('/', can('canView'), handle(async (req, res) => {
  const statusFilter = String(req.query.status || 'all').toLowerCase();
  const q = String(req.query.search || '').trim().toLowerCase();
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));

  const rows = await crm.crmMasterRecord.findMany({ where: { collection: COLLECTION }, orderBy: { id: 'desc' } });
  const all = rows.map(presentDiscount);

  const counts = {
    all: all.length,
    active: all.filter((d) => d.status === 'ACTIVE').length,
    inactive: all.filter((d) => d.status !== 'ACTIVE').length,
  };

  const filtered = all.filter((d) => {
    if (statusFilter === 'active' && d.status !== 'ACTIVE') return false;
    if (statusFilter === 'inactive' && d.status === 'ACTIVE') return false;
    if (q) {
      const hay = `${d.title} ${d.discount_code} ${d.discount_mode} ${d.created_by}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const items = filtered.slice((page - 1) * limit, page * limit);
  return res.json({ success: true, items, total, counts, page, limit, totalPages });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: idOf(req.params.id), collection: COLLECTION } });
  if (!row) throw notFound('Discount not found.');
  return res.json({ success: true, item: presentDiscount(row) });
}));

router.post('/', can('canCreate'), handle(async (req, res) => {
  const data = validateAndNormalizePayload(req.body || {}, req.crmUser);
  if (data.discount_code) {
    const clash = await crm.crmMasterRecord.findFirst({ where: { collection: COLLECTION, code: data.discount_code } });
    if (clash) throw conflict(`Discount code "${data.discount_code}" already exists.`);
  }
  const row = await crm.crmMasterRecord.create({
    data: {
      collection: COLLECTION,
      code: data.discount_code || `DISC-${Date.now().toString(36).toUpperCase()}`,
      name: data.title,
      data,
      active: data.is_active ? 1 : 0,
    },
  });
  await recordCrmAudit({ req, action: 'CREATE', module: 'Discounts', entityType: 'CrmDiscount', entityId: row.id, description: `Created discount ${row.name}` });
  return res.status(201).json({ success: true, item: presentDiscount(row) });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!existing) throw notFound('Discount not found.');
  const data = validateAndNormalizePayload({ ...req.body, created_by: existing.data?.created_by }, req.crmUser);
  if (data.discount_code) {
    const clash = await crm.crmMasterRecord.findFirst({ where: { collection: COLLECTION, code: data.discount_code, id: { not: id } } });
    if (clash) throw conflict(`Discount code "${data.discount_code}" already exists.`);
  }
  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: {
      code: data.discount_code || existing.code,
      name: data.title,
      data,
      active: data.is_active ? 1 : 0,
    },
  });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Discounts', entityType: 'CrmDiscount', entityId: id, description: `Updated discount ${updated.name}` });
  return res.json({ success: true, item: presentDiscount(updated) });
}));

router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!existing) throw notFound('Discount not found.');
  const nextActive = req.body?.is_active !== undefined ? Boolean(req.body.is_active) : existing.active === 0;
  const updated = await crm.crmMasterRecord.update({
    where: { id },
    data: { active: nextActive ? 1 : 0, data: { ...(existing.data || {}), is_active: nextActive } },
  });
  return res.json({ success: true, item: presentDiscount(updated) });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: COLLECTION } });
  if (!existing) throw notFound('Discount not found.');
  await crm.crmMasterRecord.delete({ where: { id } });
  await recordCrmAudit({ req, action: 'DELETE', module: 'Discounts', entityType: 'CrmDiscount', entityId: id, description: `Deleted discount ${existing.name}` });
  return res.json({ success: true });
}));

router.post('/calculate', can('canView'), handle(async (req, res) => {
  const applied = await evaluateDiscounts(req.body || {});
  return res.json({ success: true, applied, totalDiscount: money(applied.reduce((s, d) => s + d.discount_amount, 0)) });
}));

router.evaluateDiscounts = evaluateDiscounts;
module.exports = router;
