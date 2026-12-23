/** Bank Master routes: full bank account CRUD, multi-branch mapping, search, pagination & Excel export. */
const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { todayIso } = require('../../../common/utils/documentNumber');
const { idOf, isBlank } = require('../../../common/validators/fields');
const { requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');

const router = express.Router();
const can = (action) => requireCrmPermission('masters', action);
const COLLECTION = 'banks';

const dataOf = (row) => (row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

const formatBank = (row) => {
  const d = dataOf(row);
  return {
    id: row.id,
    code: row.code || null,
    bankGroup: d.bankGroup || 'Bank Account',
    bankName: row.name,
    name: row.name,
    ifscCode: d.ifscCode || '',
    accountHolderName: d.accountHolderName || '',
    accountNumber: d.accountNumber || row.code || '',
    branchName: d.branchName || '',
    swiftCode: d.swiftCode || '',
    openingBalanceCredit: Number(d.openingBalanceCredit || 0),
    openingBalanceDebit: Number(d.openingBalanceDebit || 0),
    country: d.country || '',
    state: d.state || '',
    city: d.city || '',
    addressLine1: d.addressLine1 || '',
    addressLine2: d.addressLine2 || '',
    pincode: d.pincode || '',
    branchIds: Array.isArray(d.branchIds) ? d.branchIds.map(Number).filter(Boolean) : [],
    branchNames: Array.isArray(d.branchNames) ? d.branchNames : [],
    isUpiAvailable: Boolean(d.isUpiAvailable),
    isActive: row.active === 1,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const csvCell = (val) => {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const validateIfsc = (code) => /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(String(code || '').trim());

router.get('/export', can('canView'), handle(async (req, res) => {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: COLLECTION }, orderBy: { name: 'asc' } });
  const header = ['Bank Name', 'Bank Group', 'A/c Holder Name', 'Account No.', 'IFSC Code', 'Branch', 'City', 'State', 'UPI', 'Is Active'];
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    const b = formatBank(r);
    lines.push([b.bankName, b.bankGroup, b.accountHolderName, b.accountNumber, b.ifscCode, b.branchName, b.city, b.state, b.isUpiAvailable ? 'Yes' : 'No', b.isActive ? 'Yes' : 'No'].map(csvCell).join(','));
  }
  await recordCrmAudit({
    req, action: 'EXPORT', module: 'Masters:banks', entityType: 'CrmMasterRecord',
    description: `Exported ${rows.length} bank record(s) to Excel/CSV`,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hopkid-banks-${todayIso()}.csv"`);
  return res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/', can('canView'), handle(async (req, res) => {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: COLLECTION }, orderBy: { id: 'desc' } });
  let items = rows.map(formatBank);
  const search = String(req.query.search || '').trim().toLowerCase();
  if (search) {
    items = items.filter((b) =>
      `${b.bankName} ${b.accountHolderName} ${b.accountNumber} ${b.ifscCode} ${b.branchName}`.toLowerCase().includes(search)
    );
  }
  if (['0', '1'].includes(String(req.query.active))) {
    const flag = Number(req.query.active) === 1;
    items = items.filter((b) => b.isActive === flag);
  }
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? req.query.pageSize) || 10));
  const skip = (page - 1) * limit;
  return res.json({
    items: items.slice(skip, skip + limit),
    total: items.length,
    page,
    limit,
    pageSize: limit,
    totalPages: Math.max(1, Math.ceil(items.length / limit)),
  });
}));

router.get('/:id', can('canView'), handle(async (req, res) => {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: idOf(req.params.id), collection: COLLECTION } });
  if (!row) throw notFound('Bank account not found.');
  return res.json({ item: formatBank(row) });
}));

async function assertAccountUnique(accountNumber, exceptId = 0) {
  const all = await crm.crmMasterRecord.findMany({ where: { collection: COLLECTION } });
  const clash = all.find((r) => {
    if (r.id === exceptId) return false;
    const acc = String(dataOf(r).accountNumber || r.code || '').trim().toLowerCase();
    return acc && acc === accountNumber.toLowerCase();
  });
  if (clash) throw conflict(`Bank account number "${accountNumber}" already exists.`);
}

const buildData = (body, prev = {}) => ({
  ...prev,
  bankGroup: String(body.bankGroup ?? prev.bankGroup ?? 'Bank Account').trim(),
  ifscCode: String(body.ifscCode ?? prev.ifscCode ?? '').trim().toUpperCase(),
  accountHolderName: String(body.accountHolderName ?? prev.accountHolderName ?? '').trim(),
  accountNumber: String(body.accountNumber ?? prev.accountNumber ?? '').trim(),
  branchName: String(body.branchName ?? prev.branchName ?? '').trim(),
  swiftCode: String(body.swiftCode ?? prev.swiftCode ?? '').trim().toUpperCase(),
  openingBalanceCredit: Math.max(0, Number(body.openingBalanceCredit ?? prev.openingBalanceCredit ?? 0) || 0),
  openingBalanceDebit: Math.max(0, Number(body.openingBalanceDebit ?? prev.openingBalanceDebit ?? 0) || 0),
  country: String(body.country ?? prev.country ?? '').trim(),
  state: String(body.state ?? prev.state ?? '').trim(),
  city: String(body.city ?? prev.city ?? '').trim(),
  addressLine1: String(body.addressLine1 ?? prev.addressLine1 ?? '').trim(),
  addressLine2: String(body.addressLine2 ?? prev.addressLine2 ?? '').trim(),
  pincode: String(body.pincode ?? prev.pincode ?? '').trim(),
  branchIds: Array.isArray(body.branchIds) ? body.branchIds.map(Number).filter((n) => n > 0) : (prev.branchIds || []),
  branchNames: Array.isArray(body.branchNames) ? body.branchNames : (prev.branchNames || []),
  isUpiAvailable: body.isUpiAvailable !== undefined ? Boolean(body.isUpiAvailable) : Boolean(prev.isUpiAvailable),
});

router.post('/', can('canCreate'), handle(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const bankName = String(body.bankName ?? body.name ?? '').trim();
  const ifscCode = String(body.ifscCode ?? '').trim().toUpperCase();
  const accountHolderName = String(body.accountHolderName ?? '').trim();
  const accountNumber = String(body.accountNumber ?? '').trim();

  if (isBlank(bankName)) throw badRequest('Bank Name is required.');
  if (isBlank(ifscCode)) throw badRequest('IFSC Code is required.');
  if (!validateIfsc(ifscCode)) throw badRequest('Enter a valid 11-character IFSC Code (e.g. HDFC0001234).');
  if (isBlank(accountHolderName)) throw badRequest('A/c Holder Name is required.');
  if (isBlank(accountNumber)) throw badRequest('Bank Account No. is required.');

  await assertAccountUnique(accountNumber);
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : true;
  const created = await crm.crmMasterRecord.create({
    data: {
      collection: COLLECTION,
      name: bankName,
      code: accountNumber,
      active: isActive ? 1 : 0,
      data: buildData(body),
    },
  });
  await recordCrmAudit({
    req, action: 'CREATE', module: 'Masters:banks', entityType: 'CrmMasterRecord', entityId: created.id,
    description: `Added bank account "${bankName}" (${accountNumber})`,
  });
  return res.status(201).json({ success: true, item: formatBank(created) });
}));

router.put('/:id', can('canEdit'), handle(async (req, res) => {
  const bankId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: bankId, collection: COLLECTION } });
  if (!existing) throw notFound('Bank account not found.');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const prev = dataOf(existing);
  const bankName = String(body.bankName ?? body.name ?? existing.name).trim();
  const ifscCode = String(body.ifscCode ?? prev.ifscCode ?? '').trim().toUpperCase();
  const accountNumber = String(body.accountNumber ?? prev.accountNumber ?? existing.code ?? '').trim();

  if (isBlank(bankName)) throw badRequest('Bank Name is required.');
  if (!validateIfsc(ifscCode)) throw badRequest('Enter a valid 11-character IFSC Code (e.g. HDFC0001234).');
  if (isBlank(accountNumber)) throw badRequest('Bank Account No. is required.');

  await assertAccountUnique(accountNumber, bankId);
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.active === 1;
  const updated = await crm.crmMasterRecord.update({
    where: { id: bankId },
    data: {
      name: bankName,
      code: accountNumber,
      active: isActive ? 1 : 0,
      data: buildData(body, prev),
    },
  });
  await recordCrmAudit({
    req, action: 'UPDATE', module: 'Masters:banks', entityType: 'CrmMasterRecord', entityId: bankId,
    description: `Updated bank account "${bankName}" (${accountNumber})`,
  });
  return res.json({ success: true, item: formatBank(updated) });
}));

router.delete('/:id', can('canDelete'), handle(async (req, res) => {
  const bankId = idOf(req.params.id);
  const existing = await crm.crmMasterRecord.findFirst({ where: { id: bankId, collection: COLLECTION } });
  if (!existing) throw notFound('Bank account not found.');
  await crm.crmMasterRecord.delete({ where: { id: bankId } });
  await recordCrmAudit({
    req, action: 'DELETE', module: 'Masters:banks', entityType: 'CrmMasterRecord', entityId: bankId,
    description: `Deleted bank account "${existing.name}"`,
  });
  return res.json({ ok: true, success: true });
}));

module.exports = router;
