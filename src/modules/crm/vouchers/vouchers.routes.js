/**
 * Gift Vouchers & Voucher Styles API.
 * Reuses CrmVoucher (100% compatible with POS voucher.service) and CrmMasterRecord
 * ('voucher_meta', 'voucher_styles', 'voucher_batches').
 */
const express = require('express');
const crypto = require('crypto');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { todayIso, money } = require('../../../common/utils/documentNumber');
const { findVoucher, statusOf } = require('../../coupons/voucher.service');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { findOr404 } = require('../shared/records');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('gift_cards', action)];

const META_COLLECTION = 'voucher_meta';
const STYLE_COLLECTION = 'voucher_styles';
const BATCH_COLLECTION = 'voucher_batches';

const FIELDS = {
  code: f.string({ required: true, max: 40, pattern: /^[A-Za-z0-9_-]+$/, message: 'Voucher codes can only have letters, numbers, - and _.' }),
  title: f.string({ max: 150, nullable: true }),
  style_name: f.string({ max: 150, nullable: true }),
  initial_value: f.number({ required: true, min: 1 }),
  balance_value: f.number({ min: 0 }),
  min_bill_amount: f.number({ min: 0 }),
  expiry_date: f.string({ nullable: true, pattern: /^\d{4}-\d{2}-\d{2}/, message: 'The expiry date is not valid.' }),
  status: f.string({ max: 20 }),
};

const DEFAULT_STYLE = {
  name: 'Hopkid Classic Teal',
  layout: 'TICKET_STUB',
  bg_color: '#0B4F3F',
  gradient_color: '#3C9F89',
  text_color: '#FFFFFF',
  amount_color: '#FABF14',
  gradient_angle: 135,
  corner_radius: 18,
  font_family: 'Fredoka',
  brand_text: 'HOPKID',
  label_text: 'GIFT VOUCHER',
  logo_url: '',
  show_logo: true,
  show_qr: true,
  show_barcode: true,
  show_terms: true,
  terms_text: 'Valid at Hopkid stores. Non-refundable. Cannot be exchanged for cash.',
  is_default: true,
  active: true,
};

function generateVoucherCode(prefix = 'HKGV') {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${stamp}${rand}`;
}

function computeStatus(voucher, meta = {}) {
  if (String(meta.status_override || '').toUpperCase() === 'BLOCKED') return 'BLOCKED';
  if (String(voucher.status || '').toUpperCase() === 'CANCELLED' || voucher.active === 0) return 'CANCELLED';
  return statusOf(voucher);
}

async function loadMetaMap(codes) {
  if (!codes.length) return new Map();
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: META_COLLECTION, code: { in: codes } },
  });
  const map = new Map();
  for (const r of rows) map.set(String(r.code).toUpperCase(), r.data || {});
  return map;
}

const presentVoucher = (v, meta = {}) => ({
  ...v,
  status: computeStatus(v, meta),
  name_on_voucher: meta.name_on_voucher || v.title || '',
  customer_name: meta.customer_name || '',
  customer_mobile: meta.customer_mobile || '',
  receiver_name: meta.receiver_name || '',
  receiver_mobile: meta.receiver_mobile || '',
  valid_from: meta.valid_from || String(v.createdAt || '').slice(0, 10),
  valid_to: v.expiry_date || meta.valid_to || '',
  whatsapp_status: meta.whatsapp_status || 'NOT_SENT',
  whatsapp_message: meta.whatsapp_message || '',
  payment_status: meta.payment_status || 'UNPAID',
  paid_amount: money(meta.paid_amount || 0),
  payment_mode: meta.payment_mode || '',
  branch_id: meta.branch_id ?? null,
  branch_name: meta.branch_name || '',
  created_by: meta.created_by || 'Admin',
  batch_id: meta.batch_id || null,
  batch_size: Number(meta.batch_size || 1),
  remark: meta.remark || '',
  style_snapshot: meta.style_snapshot || DEFAULT_STYLE,
});

function read(body, current) {
  const { status, ...data } = parseFields(body, FIELDS, { partial: Boolean(current) });
  if (data.code) data.code = data.code.toUpperCase();
  if (!current && data.balance_value === undefined) data.balance_value = data.initial_value;
  const next = { ...current, ...data };
  if (next.balance_value > next.initial_value) throw badRequest('The balance cannot be more than the value of the voucher.');
  const cancelled = ['CANCELLED', 'INACTIVE'].includes(String(status || '').toUpperCase());
  return { ...data, ...(status ? { active: cancelled ? 0 : 1 } : {}), status: cancelled ? 'CANCELLED' : next.balance_value > 0 ? 'ACTIVE' : 'REDEEMED' };
}

async function assertCodeFree(code, exceptId) {
  const clash = code && (await findVoucher(code));
  if (clash && clash.id !== exceptId) throw conflict(`The voucher code ${code} already exists.`, { code: 'DUPLICATE' });
}

const audit = (req, action, v, verb) =>
  recordCrmAudit({ req, action, module: 'Gift Cards', entityType: 'CrmVoucher', entityId: v.id, description: `${verb} voucher ${v.code}` });
const find = (req) => findOr404(crm.crmVoucher, { id: idOf(req.params.id) }, 'Voucher');

// ---------------- Styles API ----------------

const presentStyle = (r) => ({
  id: r.id,
  ...DEFAULT_STYLE,
  ...(r.data && typeof r.data === 'object' ? r.data : {}),
  name: r.name || r.data?.name || DEFAULT_STYLE.name,
  active: r.active !== 0,
  createdAt: r.createdAt,
});

router.get('/styles', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: STYLE_COLLECTION }, orderBy: { id: 'asc' } });
  return res.json({ items: rows.map(presentStyle) });
}));

router.post('/styles', can('canCreate'), handle(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw badRequest('Style name is required.');
  const data = { ...DEFAULT_STYLE, ...(req.body || {}), name };
  const row = await crmTransaction(async (tx) => {
    if (data.is_default) {
      const existing = await tx.crmMasterRecord.findMany({ where: { collection: STYLE_COLLECTION } });
      for (const e of existing) {
        if (e.data?.is_default) {
          await tx.crmMasterRecord.update({ where: { id: e.id }, data: { data: { ...e.data, is_default: false } } });
        }
      }
    }
    return tx.crmMasterRecord.create({
      data: { collection: STYLE_COLLECTION, code: `VSTYLE-${Date.now().toString(36).toUpperCase()}`, name, data, active: data.active === false ? 0 : 1 },
    });
  });
  return res.status(201).json({ item: presentStyle(row) });
}));

router.put('/styles/:id', can('canEdit'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: STYLE_COLLECTION } });
  if (!existing) throw notFound('Voucher style not found.');
  const name = String(req.body?.name || existing.name || '').trim();
  const data = { ...DEFAULT_STYLE, ...(existing.data || {}), ...(req.body || {}), name };
  const saved = await crmTransaction(async (tx) => {
    if (data.is_default) {
      const others = await tx.crmMasterRecord.findMany({ where: { collection: STYLE_COLLECTION, id: { not: id } } });
      for (const e of others) {
        if (e.data?.is_default) {
          await tx.crmMasterRecord.update({ where: { id: e.id }, data: { data: { ...e.data, is_default: false } } });
        }
      }
    }
    return tx.crmMasterRecord.update({ where: { id }, data: { name, data, active: data.active === false ? 0 : 1 } });
  });
  return res.json({ item: presentStyle(saved) });
}));

router.post('/styles/:id/duplicate', can('canCreate'), handle(async (req, res) => {
  const id = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id, collection: STYLE_COLLECTION } });
  if (!existing) throw notFound('Voucher style not found.');
  const copyName = `${existing.name} (Copy)`;
  const data = { ...DEFAULT_STYLE, ...(existing.data || {}), name: copyName, is_default: false };
  const row = await crm.crmMasterRecord.create({
    data: { collection: STYLE_COLLECTION, code: `VSTYLE-${Date.now().toString(36).toUpperCase()}`, name: copyName, data, active: 1 },
  });
  return res.status(201).json({ item: presentStyle(row) });
}));

// ---------------- Summary & List ----------------

router.get('/summary', can('canView'), handle(async (_req, res) => {
  const all = await crm.crmVoucher.findMany({ orderBy: { id: 'desc' } });
  const metaMap = await loadMetaMap(all.map((v) => v.code.toUpperCase()));
  const summary = {
    ACTIVE: { count: 0, value: 0 },
    EXPIRED: { count: 0, value: 0 },
    REDEEMED: { count: 0, value: 0 },
    BLOCKED: { count: 0, value: 0 },
    CANCELLED: { count: 0, value: 0 },
  };
  for (const v of all) {
    const st = computeStatus(v, metaMap.get(v.code.toUpperCase()) || {});
    if (summary[st]) {
      summary[st].count += 1;
      summary[st].value = money(summary[st].value + Number(v.initial_value || 0));
    }
  }
  return res.json({ success: true, summary, total: all.length });
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const q = String(req.query.search || '').trim().toLowerCase();
  const statusFilter = String(req.query.status || 'ALL').trim().toUpperCase();
  const waFilter = String(req.query.whatsappStatus || 'ALL').trim().toUpperCase();
  const tab = String(req.query.tab || 'ALL').trim().toUpperCase();
  const fromDate = String(req.query.fromDate || '').trim();
  const toDate = String(req.query.toDate || '').trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));

  const all = await crm.crmVoucher.findMany({ orderBy: { id: 'desc' } });
  const metaMap = await loadMetaMap(all.map((v) => v.code.toUpperCase()));
  const enriched = all.map((v) => presentVoucher(v, metaMap.get(v.code.toUpperCase()) || {}));

  const filtered = enriched.filter((v) => {
    if (tab === 'BULK' && Number(v.batch_size || 1) < 2) return false;
    if (tab === 'FAILED' && !['FAILED', 'NOT_SENT'].includes(String(v.whatsapp_status || '').toUpperCase())) return false;
    if (statusFilter !== 'ALL' && String(v.status).toUpperCase() !== statusFilter) return false;
    if (waFilter !== 'ALL' && String(v.whatsapp_status).toUpperCase() !== waFilter) return false;
    const issuedDate = String(v.valid_from || v.createdAt || '').slice(0, 10);
    if (fromDate && issuedDate < fromDate) return false;
    if (toDate && issuedDate > toDate) return false;
    if (q) {
      const hay = `${v.code} ${v.name_on_voucher} ${v.title || ''} ${v.customer_name} ${v.customer_mobile} ${v.receiver_name} ${v.receiver_mobile}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const items = filtered.slice((page - 1) * limit, page * limit);
  return res.json({ success: true, items, total, page, limit, totalPages });
}));

// ---------------- Issue Single / Multiple Vouchers ----------------

router.post('/issue', can('canCreate'), handle(async (req, res) => {
  const b = req.body || {};
  const amount = money(Number(b.amount ?? b.initial_value));
  const qty = Math.min(100, Math.max(1, Math.floor(Number(b.quantity) || 1)));
  if (!Number.isFinite(amount) || amount < 1) throw badRequest('Voucher amount must be at least ₹1.');
  const validFrom = String(b.valid_from || todayIso()).slice(0, 10);
  const validTo = String(b.valid_to || b.expiry_date || '').slice(0, 10);
  if (validTo && validTo < validFrom) throw badRequest('Valid To date cannot be earlier than Valid From date.');

  const batchId = qty > 1 ? `VBT-${Date.now().toString(36).toUpperCase()}` : null;
  let styleSnapshot = DEFAULT_STYLE;
  if (b.style_id) {
    const stRow = await crm.crmMasterRecord.findFirst({ where: { id: Number(b.style_id), collection: STYLE_COLLECTION } });
    if (stRow) styleSnapshot = presentStyle(stRow);
  }
  const branch = req.crmUser?.branchId
    ? await crm.crmBranch.findUnique({ where: { id: Number(req.crmUser.branchId) }, select: { id: true, name: true } })
    : null;

  const created = await crmTransaction(async (tx) => {
    const out = [];
    for (let i = 0; i < qty; i += 1) {
      let code = qty === 1 && b.code ? String(b.code).trim().toUpperCase() : generateVoucherCode();
      while (await tx.crmVoucher.findUnique({ where: { code } })) {
        code = generateVoucherCode();
      }
      const v = await tx.crmVoucher.create({
        data: {
          code,
          title: String(b.name_on_voucher || styleSnapshot.label_text || 'Gift Voucher').trim(),
          style_name: styleSnapshot.name,
          initial_value: amount,
          balance_value: amount,
          min_bill_amount: Math.max(0, money(Number(b.min_bill_amount || 0))),
          expiry_date: validTo || null,
          status: 'ACTIVE',
          active: 1,
        },
      });
      const paidAmt = qty === 1 ? Math.max(0, money(Number(b.paid_amount || 0))) : 0;
      const metaData = {
        name_on_voucher: String(b.name_on_voucher || '').trim(),
        customer_name: String(b.customer_name || '').trim(),
        customer_mobile: String(b.customer_mobile || '').trim(),
        receiver_name: String(b.receiver_name || '').trim(),
        receiver_mobile: String(b.receiver_mobile || '').trim(),
        valid_from: validFrom,
        valid_to: validTo,
        whatsapp_status: b.share_whatsapp ? 'QUEUED' : 'NOT_SENT',
        whatsapp_message: String(b.whatsapp_message || '').trim(),
        payment_status: paidAmt >= amount ? 'PAID' : paidAmt > 0 ? 'PARTIAL' : 'UNPAID',
        paid_amount: paidAmt,
        payment_mode: paidAmt > 0 ? String(b.payment_mode || 'CASH').toUpperCase() : '',
        branch_id: branch?.id ?? null,
        branch_name: branch?.name || '',
        created_by: req.crmUser?.name || 'Admin',
        batch_id: batchId,
        batch_size: qty,
        remark: String(b.remark || '').trim(),
        style_snapshot: styleSnapshot,
      };
      await tx.crmMasterRecord.create({
        data: { collection: META_COLLECTION, code, name: metaData.name_on_voucher || code, data: metaData, active: 1 },
      });
      out.push(presentVoucher(v, metaData));
    }
    if (batchId) {
      await tx.crmMasterRecord.create({
        data: {
          collection: BATCH_COLLECTION,
          code: batchId,
          name: `Bulk Issue (${qty} vouchers)`,
          data: { total: qty, succeeded: out.length, failed: 0, amount, created_by: req.crmUser?.name || 'Admin', created_at: new Date().toISOString() },
          active: 1,
        },
      });
    }
    return out;
  });

  await recordCrmAudit({ req, action: 'CREATE', module: 'Gift Cards', entityType: 'CrmVoucher', entityId: created[0].id, description: `Issued ${created.length} voucher(s) of ₹${amount}` });
  return res.status(201).json({ success: true, items: created, item: created[0], batch_id: batchId });
}));

// ---------------- Bulk Issue (from validated Excel/CSV rows) ----------------

router.post('/bulk-issue', can('canCreate'), handle(async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (rows.length === 0) throw badRequest('Provide at least one voucher row.');
  if (rows.length > 200) throw badRequest('Maximum 200 rows per bulk upload.');
  const batchId = `VBULK-${Date.now().toString(36).toUpperCase()}`;
  const branch = req.crmUser?.branchId
    ? await crm.crmBranch.findUnique({ where: { id: Number(req.crmUser.branchId) }, select: { id: true, name: true } })
    : null;

  const issued = [];
  const errors = [];
  await crmTransaction(async (tx) => {
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i] || {};
      const amount = money(Number(r.amount || 0));
      if (!Number.isFinite(amount) || amount < 1) {
        errors.push({ row: i + 1, message: 'Invalid amount' });
        continue;
      }
      let code = generateVoucherCode('HKBK');
      while (await tx.crmVoucher.findUnique({ where: { code } })) code = generateVoucherCode('HKBK');
      const v = await tx.crmVoucher.create({
        data: {
          code,
          title: String(r.name_on_voucher || 'Bulk Gift Voucher').trim(),
          initial_value: amount,
          balance_value: amount,
          min_bill_amount: Math.max(0, money(Number(r.min_bill_amount || 0))),
          expiry_date: r.valid_to ? String(r.valid_to).slice(0, 10) : null,
          status: 'ACTIVE',
          active: 1,
        },
      });
      const metaData = {
        name_on_voucher: String(r.name_on_voucher || '').trim(),
        customer_name: String(r.customer_name || '').trim(),
        customer_mobile: String(r.customer_mobile || '').trim(),
        receiver_name: String(r.receiver_name || '').trim(),
        receiver_mobile: String(r.receiver_mobile || '').trim(),
        valid_from: String(r.valid_from || todayIso()).slice(0, 10),
        valid_to: r.valid_to ? String(r.valid_to).slice(0, 10) : '',
        whatsapp_status: 'NOT_SENT',
        payment_status: 'UNPAID',
        paid_amount: 0,
        branch_id: branch?.id ?? null,
        branch_name: branch?.name || '',
        created_by: req.crmUser?.name || 'Admin',
        batch_id: batchId,
        batch_size: rows.length,
        remark: String(r.remark || '').trim(),
        style_snapshot: DEFAULT_STYLE,
      };
      await tx.crmMasterRecord.create({
        data: { collection: META_COLLECTION, code, name: code, data: metaData, active: 1 },
      });
      issued.push(presentVoucher(v, metaData));
    }
  });
  return res.status(201).json({ success: true, batch_id: batchId, issuedCount: issued.length, failedCount: errors.length, errors, items: issued });
}));

// ---------------- Status & WhatsApp Actions ----------------

router.patch('/:id/status', can('canEdit'), handle(async (req, res) => {
  const voucher = await find(req);
  const next = String(req.body?.status || '').toUpperCase();
  if (!['ACTIVE', 'BLOCKED', 'CANCELLED'].includes(next)) {
    throw badRequest('Status must be ACTIVE, BLOCKED, or CANCELLED.');
  }
  const metaRow = await crm.crmMasterRecord.findFirst({ where: { collection: META_COLLECTION, code: voucher.code.toUpperCase() } });
  const prevMeta = metaRow?.data || {};
  const updatedMeta = { ...prevMeta, status_override: next === 'BLOCKED' ? 'BLOCKED' : null };
  if (metaRow) await crm.crmMasterRecord.update({ where: { id: metaRow.id }, data: { data: updatedMeta } });
  const updated = await crm.crmVoucher.update({
    where: { id: voucher.id },
    data: { active: next === 'CANCELLED' ? 0 : 1, status: next === 'CANCELLED' ? 'CANCELLED' : (voucher.balance_value > 0 ? 'ACTIVE' : 'REDEEMED') },
  });
  await audit(req, 'UPDATE', updated, `Changed status to ${next} for`);
  return res.json({ item: presentVoucher(updated, updatedMeta) });
}));

router.patch('/:id/whatsapp', can('canEdit'), handle(async (req, res) => {
  const voucher = await find(req);
  const status = String(req.body?.whatsapp_status || 'SENT').toUpperCase();
  const metaRow = await crm.crmMasterRecord.findFirst({ where: { collection: META_COLLECTION, code: voucher.code.toUpperCase() } });
  const updatedMeta = { ...(metaRow?.data || {}), whatsapp_status: status, whatsapp_sent_at: new Date().toISOString() };
  if (metaRow) {
    await crm.crmMasterRecord.update({ where: { id: metaRow.id }, data: { data: updatedMeta } });
  } else {
    await crm.crmMasterRecord.create({ data: { collection: META_COLLECTION, code: voucher.code.toUpperCase(), name: voucher.code, data: updatedMeta, active: 1 } });
  }
  return res.json({ item: presentVoucher(voucher, updatedMeta) });
}));

// ---------------- Existing CRUD (kept for backwards compatibility) ----------------

router.post('/', can('canCreate'), handle(async (req, res) => {
  const data = read(req.body);
  await assertCodeFree(data.code);
  const item = await crm.crmVoucher.create({ data });
  await audit(req, 'CREATE', item, 'Created');
  return res.status(201).json({ item: presentVoucher(item) });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const current = await find(req);
  const data = read(req.body, current);
  await assertCodeFree(data.code, current.id);
  const item = await crm.crmVoucher.update({ where: { id: current.id }, data });
  const metaMap = await loadMetaMap([item.code.toUpperCase()]);
  await audit(req, 'UPDATE', item, 'Updated');
  return res.json({ item: presentVoucher(item, metaMap.get(item.code.toUpperCase()) || {}) });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const voucher = await find(req);
  if (voucher.balance_value < voucher.initial_value) throw conflict('This voucher has been used and cannot be deleted. Cancel it instead.');
  await crm.crmVoucher.delete({ where: { id: voucher.id } });
  await audit(req, 'DELETE', voucher, 'Deleted');
  return res.json({ ok: true });
}));

module.exports = router;
