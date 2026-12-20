const { BRANCH_TYPES, ALLOWED_SORT_FIELDS } = require('./branch.constants');

const PHONE_RE = /^[0-9+\-\s()]{7,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GSTIN_RE = /^[0-9A-Z]{15}$/;

const parseListQuery = (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit || query.pageSize) || 10));
  const search = query.search ? String(query.search).trim() : '';
  const type = query.type && query.type !== 'ALL' ? String(query.type).trim() : '';
  const city = query.city && query.city !== 'ALL' ? String(query.city).trim() : '';
  const rawStatus = String(query.status || query.active || 'ALL').toUpperCase();
  let active = null;
  if (rawStatus === 'ACTIVE' || rawStatus === '1') active = 1;
  else if (rawStatus === 'INACTIVE' || rawStatus === '0') active = 0;

  const sortBy = ALLOWED_SORT_FIELDS[String(query.sortBy)] ? String(query.sortBy) : 'createdAt';
  const sortOrder = String(query.sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  return { page, limit, offset: (page - 1) * limit, search, type, city, active, sortBy, sortOrder };
};

const validateBranchPayload = (body = {}, { isUpdate = false } = {}) => {
  const errors = [];
  const data = {};

  if (!isUpdate || body.code !== undefined) {
    const code = String(body.code || '').trim().toUpperCase();
    if (!code && !isUpdate) errors.push('Branch code is required');
    else if (code) data.code = code;
  }

  if (!isUpdate || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name && !isUpdate) errors.push('Branch name is required');
    else if (name) data.name = name;
  }

  if (!isUpdate || body.type !== undefined) {
    const type = String(body.type || 'Retail Store').trim();
    if (!BRANCH_TYPES.includes(type)) {
      errors.push(`Branch type must be one of: ${BRANCH_TYPES.join(', ')}`);
    } else {
      data.type = type;
    }
  }

  if (body.phone !== undefined) {
    const phone = String(body.phone || '').trim();
    if (phone && !PHONE_RE.test(phone)) errors.push('Please enter a valid phone number');
    else data.phone = phone || null;
  }

  if (body.email !== undefined) {
    const email = String(body.email || '').trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) errors.push('Please enter a valid email address');
    else data.email = email || null;
  }

  if (body.address !== undefined) {
    data.address = String(body.address || '').trim() || null;
  }

  if (body.city !== undefined) {
    data.city = String(body.city || '').trim() || null;
  }

  if (body.state !== undefined) {
    data.state = String(body.state || '').trim() || null;
  }

  if (body.gstin !== undefined) {
    const gstin = String(body.gstin || '').trim().toUpperCase();
    if (gstin && !GSTIN_RE.test(gstin)) {
      errors.push('GSTIN must be a valid 15-character alphanumeric code');
    } else {
      data.gstin = gstin || null;
    }
  }

  if (body.is_default !== undefined) {
    data.is_default = Number(body.is_default) ? 1 : 0;
  }

  if (body.active !== undefined || body.status !== undefined) {
    const raw = body.active !== undefined ? body.active : body.status;
    if (String(raw).toUpperCase() === 'INACTIVE' || Number(raw) === 0) data.active = 0;
    else data.active = 1;
  }

  if (errors.length > 0) {
    const err = new Error(errors.join('. '));
    err.statusCode = 400;
    throw err;
  }

  return data;
};

module.exports = {
  parseListQuery,
  validateBranchPayload,
};
