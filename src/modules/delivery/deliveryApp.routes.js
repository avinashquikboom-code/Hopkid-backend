/**
 * Unified Delivery Agent App API mounted at /api/v1/delivery and /api/v1/partner.
 * Reuses existing CrmUser / CrmEmployee auth, OnlineOrder, CrmMasterRecord, CrmNotification,
 * and delivery.service.js. No duplicate orders, employees, payments, or delivery records.
 */
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, unauthorized, notFound } = require('../../common/http/errors');
const { bearerToken } = require('../../common/security/tokens');
const { verifyCrmAccess } = require('../crm/middleware/crmAuth');
const delivery = require('./delivery.service');

const router = express.Router();
const OTP_COL = 'delivery-otps';
const DOCS_COL = 'delivery-documents';
const BANK_COL = 'delivery-bank-accounts';
const ATTENDANCE_COL = 'delivery-attendance';
const AGENTS_COL = 'delivery-agents';
const PROOFS_COL = 'delivery-proofs';

const normalizeMobile = (m) => String(m || '').replace(/\D/g, '').slice(-10);
const hashOtp = (mobile, otp) => crypto.createHash('sha256').update(`${mobile}:${otp}`).digest('hex');
const dataOf = (row) => (row?.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

function signDeliveryTokens({ sub, agentId, employeeId, name, mobile, email, roleName = 'Delivery Agent' }) {
  const baseClaims = {
    sub: Number(sub || agentId || employeeId || 1),
    domain: 'DELIVERY',
    roleName,
    agentId: agentId || null,
    employeeId: employeeId || null,
    name: name || 'Delivery Partner',
    ...(mobile ? { mobile } : {}),
    ...(email ? { email } : {}),
  };
  const accessToken = jwt.sign({ ...baseClaims, tokenType: 'access' }, env.jwtSecret, { expiresIn: '1d' });
  const refreshToken = jwt.sign({ ...baseClaims, tokenType: 'refresh', jti: crypto.randomUUID() }, env.jwtSecret, { expiresIn: '30d' });
  return { accessToken, refreshToken };
}

const isStartOfDay = (d) => {
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
};

const isWithinDays = (d, days) => (Date.now() - d.getTime()) <= days * 24 * 60 * 60 * 1000;

async function resolveAgent(user) {
  const { items: agents } = await delivery.listAgents();
  if (user.agentId) {
    const byId = agents.find((a) => a.id === Number(user.agentId));
    if (byId) return byId;
  }
  if (user.employeeId) {
    const byEmp = agents.find((a) => a.employeeId && Number(a.employeeId) === Number(user.employeeId));
    if (byEmp) return byEmp;
  }
  if (user.mobile) {
    const m = normalizeMobile(user.mobile);
    const byPhone = agents.find((a) => normalizeMobile(a.phone) === m);
    if (byPhone) return byPhone;
  }
  return agents[0] || null;
}

async function resolveOrderByIdOrNo(idOrNo) {
  const key = String(idOrNo || '').trim();
  if (/^\d{1,9}$/.test(key)) {
    return crm.onlineOrder.findUnique({ where: { id: Number(key) }, include: { history: { orderBy: { id: 'desc' } } } });
  }
  return crm.onlineOrder.findFirst({ where: { order_no: key }, include: { history: { orderBy: { id: 'desc' } } } });
}

function mapPartnerPayload(agent, user = {}) {
  const mobile = agent?.phone || user.mobile || '';
  const clean = normalizeMobile(mobile);
  return {
    id: String(agent?.id || user.agentId || user.id || '0'),
    agentId: agent?.id || user.agentId || null,
    employeeId: agent?.employeeId || user.employeeId || null,
    name: agent?.name || user.name || 'Delivery Partner',
    mobile: clean ? `+91 ${clean}` : mobile || '+91 0000000000',
    email: user.email || (clean ? `partner.${clean.slice(-4)}@hopkid.in` : 'partner@hopkid.in'),
    city: agent?.branchName && agent.branchName !== 'Unassigned' ? agent.branchName : (user.city || 'Hopkid Hub'),
    branchId: agent?.branchId || user.branchId || null,
    branchName: agent?.branchName || 'Unassigned',
    vehicleNumber: agent?.vehicleNumber || '',
    vehicleType: agent?.vehicleType || 'Two Wheeler',
    commissionRate: Number(agent?.commissionRate || 0),
    isVerified: agent ? agent.isActive : true,
    isOnline: String(agent?.availability || 'OFFLINE').toUpperCase() === 'ONLINE',
    availability: String(agent?.availability || 'OFFLINE').toUpperCase(),
  };
}

function mapOrderStatusToApp(order) {
  const ds = String(order.delivery_status || '').toUpperCase();
  const os = String(order.order_status || '').toUpperCase();
  if (ds === 'DELIVERED' || os === 'DELIVERED' || os === 'COMPLETED') return 'delivered';
  if (ds === 'REJECTED' || os === 'CANCELLED') return 'rejected';
  if (ds === 'OUT_FOR_DELIVERY' || ds === 'ARRIVED' || os === 'OUT_FOR_DELIVERY') return 'outForDelivery';
  if (ds === 'PICKED_UP') return 'pickedUp';
  if (ds === 'ACCEPTED') return 'accepted';
  return 'newOrder';
}

function formatAddress(addr) {
  if (!addr) return 'Address not provided';
  if (typeof addr === 'string') return addr;
  return [addr.line1 || addr.address || addr.street, addr.line2, addr.city, addr.state, addr.pincode || addr.postalCode]
    .filter(Boolean)
    .join(', ') || 'Address not provided';
}

function mapOrderToApp(order, commissionRate = 45) {
  const rawItems = Array.isArray(order.items) ? order.items : [];
  const items = rawItems.length
    ? rawItems.map((it, idx) => ({
        id: String(it.id || it.variantId || it.productId || idx + 1),
        name: String(it.name || it.productName || 'Hopkid Product'),
        size: String(it.size || it.variantName || 'Std'),
        quantity: Number(it.qty || it.quantity || 1),
        imageAsset: 'assets/images/delivery_hero.jpg',
      }))
    : [
        {
          id: String(order.id),
          name: `Order ${order.order_no || order.id} Package`,
          size: 'Std',
          quantity: 1,
          imageAsset: 'assets/images/delivery_hero.jpg',
        },
      ];
  const addr = order.delivery_address && typeof order.delivery_address === 'object' ? order.delivery_address : {};
  const estEarn = commissionRate > 0 ? Math.max(30, commissionRate) : 45;
  return {
    id: String(order.order_no || order.id),
    numericId: order.id,
    orderNo: order.order_no || String(order.id),
    status: mapOrderStatusToApp(order),
    distanceKm: 2.8,
    etaMinutes: 20,
    acceptCountdownSeconds: 45,
    estimatedEarnings: estEarn,
    pickupName: order.assigned_branch_name || 'Hopkid Store Hub',
    pickupAddress: order.assigned_branch_name ? `${order.assigned_branch_name}, Hopkid Dispatch` : 'Hopkid Central Hub',
    pickupPhone: '+91 9876543210',
    customerName: order.customer_name || 'Customer',
    customerAddress: formatAddress(order.delivery_address),
    customerPhone: order.customer_mobile || order.customer_phone || '',
    customerLat: Number(addr.lat || 19.076),
    customerLng: Number(addr.lng || 72.8777),
    items,
    deliveryOtp: '',
    createdAt: order.createdAt ? new Date(order.createdAt).toISOString() : new Date().toISOString(),
  };
}

/**
 * Accepts BOTH:
 * 1) Delivery partner OTP JWTs signed with env.jwtSecret (domain: 'DELIVERY' or roleName: 'Delivery Agent')
 * 2) Standard CRM session JWTs verified by verifyCrmAccess
 */
async function authenticateDelivery(req, _res, next) {
  try {
    const token = bearerToken(req);
    if (!token) throw unauthorized('Delivery authentication required.');

    // Try OTP/delivery token first
    try {
      const claims = jwt.verify(token, env.jwtSecret);
      if (claims && (claims.domain === 'DELIVERY' || claims.roleName === 'Delivery Agent' || claims.mobile)) {
        const agent = await resolveAgent({
          agentId: claims.agentId || claims.sub,
          employeeId: claims.employeeId,
          mobile: claims.mobile,
        });
        req.crmUser = {
          id: Number(claims.sub || agent?.id || 1),
          username: claims.mobile || 'partner',
          name: claims.name || agent?.name || 'Delivery Partner',
          email: claims.email || (claims.mobile ? `partner.${normalizeMobile(claims.mobile).slice(-4)}@hopkid.in` : 'partner@hopkid.in'),
          roleName: 'Delivery Agent',
          domain: 'DELIVERY',
          branchId: agent?.branchId || null,
          employeeId: claims.employeeId || agent?.employeeId || null,
          agentId: claims.agentId || agent?.id || null,
          mobile: claims.mobile || agent?.phone || '',
        };
        req.deliveryAgent = agent;
        return next();
      }
    } catch {
      // Fall through to CRM session token verification
    }

    const crmUser = await verifyCrmAccess(token);
    req.crmUser = crmUser;
    req.deliveryAgent = await resolveAgent(crmUser);
    return next();
  } catch (err) {
    return next(err);
  }
}

// --- Mobile OTP Login (supports both /api/v1/delivery/auth/* and /api/v1/partner/auth/*) ---
router.post('/auth/send-otp', handle(async (req, res) => {
  const mobile = normalizeMobile(req.body?.mobile || req.body?.phone);
  if (mobile.length !== 10) throw badRequest('Please enter a valid 10-digit mobile number.');

  const { items: agents } = await delivery.listAgents();
  const agent = agents.find((a) => normalizeMobile(a.phone) === mobile);
  const emp = !agent
    ? await crm.crmEmployee.findFirst({ where: { mobileNumber: { endsWith: mobile } } })
    : null;
  if (!agent && !emp) {
    throw notFound('This mobile number is not registered as a Hopkid delivery agent or employee.');
  }

  const otp = String(crypto.randomInt(1000, 9999));
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await crm.crmMasterRecord.deleteMany({ where: { collection: OTP_COL, code: mobile } });
  await crm.crmMasterRecord.create({
    data: {
      collection: OTP_COL,
      code: mobile,
      name: agent?.name || [emp?.firstName, emp?.lastName].filter(Boolean).join(' ').trim() || mobile,
      active: 1,
      data: { otpHash: hashOtp(mobile, otp), expiresAt, agentId: agent?.id || null, employeeId: emp?.id || agent?.employeeId || null },
    },
  });

  return res.json({
    success: true,
    message: 'OTP sent successfully.',
    ...(env.nodeEnv !== 'production' ? { devOtp: otp } : {}),
  });
}));

router.post('/auth/verify-otp', handle(async (req, res) => {
  const mobile = normalizeMobile(req.body?.mobile || req.body?.phone);
  const otp = String(req.body?.otp || '').trim();
  if (mobile.length !== 10 || otp.length < 4) throw badRequest('Valid mobile number and 4-digit OTP are required.');

  const record = await crm.crmMasterRecord.findFirst({ where: { collection: OTP_COL, code: mobile } });
  if (!record) throw unauthorized('OTP not found or expired. Please request a new OTP.');
  const d = dataOf(record);
  if (d.expiresAt && new Date(d.expiresAt).getTime() < Date.now()) {
    await crm.crmMasterRecord.delete({ where: { id: record.id } }).catch(() => {});
    throw unauthorized('OTP has expired. Please request a new OTP.');
  }
  const actual = Buffer.from(hashOtp(mobile, otp), 'utf8');
  const expected = Buffer.from(String(d.otpHash || ''), 'utf8');
  if (!expected.length || actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw unauthorized('Invalid OTP. Please try again.');
  }
  await crm.crmMasterRecord.delete({ where: { id: record.id } }).catch(() => {});

  const agent = await resolveAgent({ agentId: d.agentId, employeeId: d.employeeId, mobile });
  const { accessToken, refreshToken } = signDeliveryTokens({
    sub: agent?.id || d.agentId || d.employeeId || 1,
    agentId: agent?.id || d.agentId || null,
    employeeId: agent?.employeeId || d.employeeId || null,
    name: agent?.name || record.name,
    mobile,
  });

  return res.json({
    success: true,
    accessToken,
    refreshToken,
    role: 'Delivery Agent',
    partner: mapPartnerPayload(agent, { name: record.name, mobile }),
  });
}));

// --- Token Refresh ---
router.post('/auth/refresh', handle(async (req, res) => {
  const incomingRefresh = String(req.body?.refreshToken || '').trim();
  if (!incomingRefresh) throw unauthorized('Refresh token is required.');

  let claims;
  try {
    claims = jwt.verify(incomingRefresh, env.jwtSecret);
  } catch {
    throw unauthorized('Refresh token is invalid or expired. Please sign in again.');
  }
  if (!claims || claims.domain !== 'DELIVERY' || claims.tokenType !== 'refresh') {
    throw unauthorized('Invalid refresh token.');
  }

  const agent = await resolveAgent({
    agentId: claims.agentId || claims.sub,
    employeeId: claims.employeeId,
    mobile: claims.mobile,
  });
  const tokens = signDeliveryTokens({
    sub: claims.sub || agent?.id || 1,
    agentId: agent?.id || claims.agentId || null,
    employeeId: agent?.employeeId || claims.employeeId || null,
    name: agent?.name || claims.name,
    mobile: claims.mobile || agent?.phone || '',
    email: claims.email,
    roleName: claims.roleName || 'Delivery Agent',
  });

  return res.json({
    success: true,
    ...tokens,
    role: claims.roleName || 'Delivery Agent',
    partner: mapPartnerPayload(agent, { name: claims.name, mobile: claims.mobile, email: claims.email }),
  });
}));

// --- Auth (reuses canonical CrmUser accounts) ---
router.post('/auth/login', handle(async (req, res) => {
  const identifier = String(req.body?.email || req.body?.username || req.body?.mobile || '').trim();
  const password = String(req.body?.password || '');
  if (!identifier || !password) throw badRequest('Username/email and password are required.');

  const user = await crm.crmUser.findFirst({
    where: {
      active: 1,
      OR: [
        { username: { equals: identifier, mode: 'insensitive' } },
        { email: { equals: identifier, mode: 'insensitive' } },
      ],
    },
    include: { role: true, employee: true },
  });
  if (!user) throw unauthorized('Invalid credentials.');
  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) throw unauthorized('Invalid credentials.');

  const { items: agents } = await delivery.listAgents();
  const linkedAgent = agents.find((a) => user.employeeId && a.employeeId === user.employeeId) || null;
  const { accessToken, refreshToken } = signDeliveryTokens({
    sub: user.id,
    roleName: user.role?.name || 'Delivery Agent',
    agentId: linkedAgent?.id || null,
    employeeId: user.employeeId || null,
    name: user.name,
    email: user.email,
  });

  return res.json({
    success: true,
    accessToken,
    refreshToken,
    role: user.role?.name || 'Delivery Agent',
    user: {
      id: user.id,
      username: user.username,
      name: user.name,
      email: user.email,
      role: user.role?.name || 'Delivery Agent',
      branchId: user.branchId,
      employeeId: user.employeeId,
      agentId: linkedAgent?.id || null,
      availability: linkedAgent?.availability || 'OFFLINE',
    },
  });
}));

router.use(authenticateDelivery);

router.get('/auth/me', handle(async (req, res) => {
  const linked = req.deliveryAgent || (await resolveAgent(req.crmUser));
  return res.json({
    success: true,
    user: { ...req.crmUser, agentId: linked?.id || null, availability: linked?.availability || 'OFFLINE' },
    agent: linked,
    partner: mapPartnerPayload(linked, req.crmUser),
  });
}));

router.post('/auth/logout', (_req, res) => res.json({ success: true, message: 'Logged out.' }));

// --- Dashboard ---
router.get('/dashboard', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const stats = await delivery.getDashboardStats();
  const rate = Number(agent?.commissionRate || 0) > 0 ? Number(agent.commissionRate) : 45;

  const whereAgent = agent ? { delivery_agent_id: agent.id } : {};
  const orders = await crm.onlineOrder.findMany({
    where: whereAgent,
    orderBy: { id: 'desc' },
    take: 50,
  });

  const todayOrders = orders.filter((o) => o.createdAt && isStartOfDay(new Date(o.createdAt)));
  const deliveredToday = orders.filter(
    (o) => (o.delivery_status === 'DELIVERED' || o.order_status === 'DELIVERED') &&
      o.delivered_at && isStartOfDay(new Date(o.delivered_at))
  );
  const incomingRaw = orders.find((o) => ['ASSIGNED', 'PENDING', ''].includes(String(o.delivery_status || '').toUpperCase()));

  return res.json({
    success: true,
    ...stats,
    totalOrdersToday: todayOrders.length,
    deliveredOrdersToday: deliveredToday.length,
    todaysEarnings: deliveredToday.length * rate,
    incomingOrder: incomingRaw ? mapOrderToApp(incomingRaw, rate) : null,
  });
}));

// --- Partner App Orders API (/partner/orders/*) ---
router.get('/orders', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const rate = Number(agent?.commissionRate || 0) > 0 ? Number(agent.commissionRate) : 45;
  const orders = await crm.onlineOrder.findMany({
    where: agent ? { OR: [{ delivery_agent_id: agent.id }, { delivery_agent_id: null }] } : {},
    orderBy: { id: 'desc' },
    take: 50,
  });
  let mapped = orders.map((o) => mapOrderToApp(o, rate));
  const statusFilter = String(req.query.status || '').trim();
  if (statusFilter) {
    mapped = mapped.filter((o) => o.status === statusFilter);
  }
  return res.json({ success: true, items: mapped, orders: mapped, total: mapped.length });
}));

router.get('/orders/:orderId', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const rate = Number(agent?.commissionRate || 0) > 0 ? Number(agent.commissionRate) : 45;
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({ success: true, order: mapOrderToApp(order, rate) });
}));

router.post('/orders/:orderId/accept', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  const result = await delivery.transitionDelivery(order.id, { status: 'ACCEPTED', actor: req.crmUser, requestId: req.requestId });
  return res.json({ success: true, ...result, order: mapOrderToApp(result.order) });
}));

router.post('/orders/:orderId/reject', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  const reason = String(req.body?.reason || 'Rejected by delivery partner');
  const result = await delivery.transitionDelivery(order.id, { status: 'REJECTED', reason, actor: req.crmUser, requestId: req.requestId });
  return res.json({ success: true, ...result, order: mapOrderToApp(result.order) });
}));

router.post('/orders/:orderId/pickup', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  const result = await delivery.transitionDelivery(order.id, { status: 'OUT_FOR_DELIVERY', remarks: req.body?.remarks, actor: req.crmUser, requestId: req.requestId });
  return res.json({ success: true, ...result, order: mapOrderToApp(result.order) });
}));

router.post('/orders/:orderId/verify-otp', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  const otp = String(req.body?.otp || '').trim();
  const proof = await crm.crmMasterRecord.findFirst({ where: { collection: PROOFS_COL, code: String(order.id) } });
  const pd = dataOf(proof);
  if (!otp) throw badRequest('Customer delivery OTP is required.');
  if (pd.otpHash) {
    const expected = Buffer.from(String(pd.otpHash), 'utf8');
    const actual = Buffer.from(crypto.createHash('sha256').update(`${order.id}:${otp}`).digest('hex'), 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      throw badRequest('Invalid customer delivery OTP.');
    }
  }
  return res.json({ success: true, verified: true });
}));

// --- Assignments & Orders (CRM-compatible routes) ---
router.get('/assignments', handle(async (req, res) => {
  const bucket = String(req.query.bucket || req.query.status || 'assigned').toLowerCase();
  const allowed = ['all', 'unassigned', 'assigned', 'history', 'failed', 'returns'].includes(bucket) ? bucket : 'assigned';
  return res.json({ success: true, ...(await delivery.listOrdersByBucket(allowed, req.query)) });
}));

router.get('/assignments/:id', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.id);
  if (!order) throw notFound('Assignment order not found.');
  return res.json({ success: true, order });
}));

router.post('/assignments/:id/accept', handle(async (req, res) => {
  return res.json({ success: true, ...(await delivery.transitionDelivery(req.params.id, { status: 'ACCEPTED', actor: req.crmUser, requestId: req.requestId })) });
}));

router.post('/assignments/:id/reject', handle(async (req, res) => {
  return res.json({ success: true, ...(await delivery.transitionDelivery(req.params.id, { status: 'REJECTED', reason: req.body?.reason, actor: req.crmUser, requestId: req.requestId })) });
}));

// --- Pickup, Transit, OTP, Complete, Fail & Return ---
router.post('/orders/:orderId/confirm-pickup', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({ success: true, ...(await delivery.transitionDelivery(order.id, { status: 'PICKED_UP', remarks: req.body?.remarks, actor: req.crmUser, requestId: req.requestId })) });
}));

router.post('/orders/:orderId/start-delivery', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({ success: true, ...(await delivery.transitionDelivery(order.id, { status: 'OUT_FOR_DELIVERY', remarks: req.body?.remarks, actor: req.crmUser, requestId: req.requestId })) });
}));

router.post('/orders/:orderId/arrived', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({ success: true, ...(await delivery.transitionDelivery(order.id, { status: 'ARRIVED', remarks: 'Agent arrived at customer location', actor: req.crmUser, requestId: req.requestId })) });
}));

router.post('/orders/:orderId/complete', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  const result = await delivery.transitionDelivery(order.id, {
    status: 'DELIVERED',
    otp: req.body?.otp,
    photoUrl: req.body?.photoUrl,
    remarks: req.body?.remarks,
    actor: req.crmUser,
    requestId: req.requestId,
  });
  return res.json({ success: true, ...result, order: mapOrderToApp(result.order) });
}));

router.post('/orders/:orderId/fail', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({
    success: true,
    ...(await delivery.transitionDelivery(order.id, {
      status: 'DELIVERY_FAILED',
      reason: req.body?.reason,
      remarks: req.body?.remarks,
      actor: req.crmUser,
      requestId: req.requestId,
    })),
  });
}));

router.post('/orders/:orderId/return', handle(async (req, res) => {
  const order = await resolveOrderByIdOrNo(req.params.orderId);
  if (!order) throw notFound('Order not found.');
  return res.json({
    success: true,
    ...(await delivery.transitionDelivery(order.id, {
      status: 'RETURN_INITIATED',
      reason: req.body?.reason || 'Returned after failed delivery',
      actor: req.crmUser,
      requestId: req.requestId,
    })),
  });
}));

// --- Earnings & Payouts ---
router.get('/earnings', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const rate = Number(agent?.commissionRate || 0) > 0 ? Number(agent.commissionRate) : 45;
  const delivered = await crm.onlineOrder.findMany({
    where: {
      ...(agent ? { delivery_agent_id: agent.id } : {}),
      OR: [{ delivery_status: 'DELIVERED' }, { order_status: 'DELIVERED' }],
    },
    orderBy: { delivered_at: 'desc' },
  });

  const todayCount = delivered.filter((o) => o.delivered_at && isStartOfDay(new Date(o.delivered_at))).length;
  const weekCount = delivered.filter((o) => o.delivered_at && isWithinDays(new Date(o.delivered_at), 7)).length;
  const monthCount = delivered.filter((o) => o.delivered_at && isWithinDays(new Date(o.delivered_at), 30)).length;

  const { settlements } = await delivery.listCodSettlements();
  const agentPayouts = settlements
    .filter((s) => !agent || Number(s.agentId) === Number(agent.id))
    .map((s) => ({
      id: String(s.code || s.id),
      date: s.settledAt || s.createdAt ? new Date(s.settledAt || s.createdAt).toLocaleDateString('en-IN') : '',
      amount: Number(s.collectedAmount ?? s.expectedAmount ?? 0),
      status: s.status === 'SETTLED' ? 'Paid' : 'Pending',
      method: 'Bank Transfer',
    }));

  const deliveryIncentive = delivered.length * rate;
  const today = todayCount * rate;
  const thisWeek = weekCount * rate;
  const thisMonth = monthCount * rate;
  const fixedSalary = 0;
  const otherBonuses = 0;

  return res.json({
    success: true,
    totalEarnings: deliveryIncentive + fixedSalary + otherBonuses,
    thisMonth,
    today,
    thisWeek,
    fixedSalary,
    deliveryIncentive,
    otherBonuses,
    payouts: agentPayouts,
  });
}));

// --- Live GPS Tracking ---
router.post('/tracking/location', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const agentId = req.body?.agentId || agent?.id;
  const { lat, lng } = req.body || {};
  return res.json({ success: true, ...(await delivery.updateAgentLocation(agentId, { lat, lng })) });
}));

router.get('/tracking/active', handle(async (_req, res) => {
  return res.json({ success: true, ...(await delivery.listLiveTracking()) });
}));

// --- COD, History, Profile & Availability ---
router.get('/cod/summary', handle(async (_req, res) => res.json({ success: true, ...(await delivery.listCodSettlements()) })));
router.get('/cod/settlements', handle(async (_req, res) => res.json({ success: true, ...(await delivery.listCodSettlements()) })));
router.get('/history', handle(async (req, res) => res.json({ success: true, ...(await delivery.listOrdersByBucket('history', req.query)) })));

router.get('/profile', handle(async (req, res) => {
  const linked = req.deliveryAgent || (await resolveAgent(req.crmUser));
  return res.json({
    success: true,
    profile: linked,
    user: req.crmUser,
    partner: mapPartnerPayload(linked, req.crmUser),
  });
}));

router.patch('/profile', handle(async (req, res) => {
  const linked = req.deliveryAgent || (await resolveAgent(req.crmUser));
  if (!linked) throw notFound('Delivery agent profile not found.');
  const updated = await delivery.updateAgent(linked.id, {
    name: req.body?.name,
    vehicleNumber: req.body?.vehicleNumber,
  });
  const partner = mapPartnerPayload(updated, {
    ...req.crmUser,
    email: req.body?.email || req.crmUser.email,
    city: req.body?.city || updated.branchName,
  });
  return res.json({ success: true, profile: updated, partner });
}));

const handleAvailability = handle(async (req, res) => {
  const linked = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const agentId = req.body?.agentId || linked?.id;
  if (!agentId) throw badRequest('Delivery agent profile not found.');
  let nextStatus = req.body?.availability;
  if (nextStatus === undefined && req.body?.isOnline !== undefined) {
    nextStatus = req.body.isOnline ? 'ONLINE' : 'OFFLINE';
  }
  const normalized = String(nextStatus || '').toUpperCase();
  if (!['ONLINE', 'OFFLINE', 'BUSY'].includes(normalized)) {
    throw badRequest('Valid availability (ONLINE, OFFLINE, BUSY) is required.');
  }
  const item = await delivery.updateAgent(agentId, { availability: normalized });
  return res.json({ success: true, item, isOnline: normalized === 'ONLINE' });
});

router.put('/availability', handleAvailability);
router.patch('/availability', handleAvailability);

// --- Documents ---
router.get('/documents', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const key = String(agent?.id || req.crmUser.id);
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: DOCS_COL, code: { startsWith: `${key}:` } } });
  const defaults = [
    { id: 'aadhaar', title: 'Aadhaar Card', status: 'Pending', fileName: null },
    { id: 'license', title: 'Driving License', status: 'Pending', fileName: null },
    { id: 'rc', title: 'Vehicle RC', status: 'Pending', fileName: null },
  ];
  const byId = new Map(rows.map((r) => [r.code.split(':')[1], { id: r.code.split(':')[1], title: r.name, ...dataOf(r) }]));
  const items = defaults.map((d) => byId.get(d.id) || d);
  return res.json({ success: true, items });
}));

router.post('/documents/:docId', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const key = `${agent?.id || req.crmUser.id}:${req.params.docId}`;
  const title = String(req.body?.title || req.params.docId);
  const fileName = String(req.body?.fileName || 'uploaded_document.jpg');
  const existing = await crm.crmMasterRecord.findFirst({ where: { collection: DOCS_COL, code: key } });
  if (existing) {
    await crm.crmMasterRecord.update({ where: { id: existing.id }, data: { name: title, data: { status: 'Pending', fileName } } });
  } else {
    await crm.crmMasterRecord.create({ data: { collection: DOCS_COL, code: key, name: title, active: 1, data: { status: 'Pending', fileName } } });
  }
  return res.json({ success: true, document: { id: req.params.docId, title, status: 'Pending', fileName } });
}));

// --- Bank Account ---
router.get('/bank', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const key = String(agent?.id || req.crmUser.id);
  const row = await crm.crmMasterRecord.findFirst({ where: { collection: BANK_COL, code: key } });
  const d = dataOf(row);
  return res.json({
    success: true,
    bankAccount: {
      accountHolder: d.accountHolder || agent?.name || req.crmUser.name || '',
      bankName: d.bankName || '',
      accountNumber: d.accountNumber || '',
      ifscCode: d.ifscCode || '',
    },
  });
}));

router.put('/bank', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const key = String(agent?.id || req.crmUser.id);
  const payload = {
    accountHolder: String(req.body?.accountHolder || '').trim(),
    bankName: String(req.body?.bankName || '').trim(),
    accountNumber: String(req.body?.accountNumber || '').trim(),
    ifscCode: String(req.body?.ifscCode || '').trim().toUpperCase(),
  };
  const existing = await crm.crmMasterRecord.findFirst({ where: { collection: BANK_COL, code: key } });
  if (existing) {
    await crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data: payload } });
  } else {
    await crm.crmMasterRecord.create({ data: { collection: BANK_COL, code: key, name: agent?.name || 'Partner Bank', active: 1, data: payload } });
  }
  return res.json({ success: true, bankAccount: payload });
}));

// --- Attendance ---
router.get('/attendance', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const key = String(agent?.id || req.crmUser.id);
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: ATTENDANCE_COL, code: { startsWith: `${key}:` } },
    orderBy: { id: 'desc' },
    take: 30,
  });
  return res.json({
    success: true,
    items: rows.map((r) => ({ ...dataOf(r), date: dataOf(r).date || r.name })),
  });
}));

router.post('/attendance/check-in', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN');
  const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const key = `${agent?.id || req.crmUser.id}:${now.toISOString().slice(0, 10)}`;
  const record = { date: dateStr, checkIn: timeStr, checkOut: '--', workingHours: 'Active', status: 'Present', checkInIso: now.toISOString() };
  const existing = await crm.crmMasterRecord.findFirst({ where: { collection: ATTENDANCE_COL, code: key } });
  if (existing) {
    await crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data: record } });
  } else {
    await crm.crmMasterRecord.create({ data: { collection: ATTENDANCE_COL, code: key, name: dateStr, active: 1, data: record } });
  }
  return res.json({ success: true, record });
}));

router.post('/attendance/check-out', handle(async (req, res) => {
  const agent = req.deliveryAgent || (await resolveAgent(req.crmUser));
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN');
  const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const key = `${agent?.id || req.crmUser.id}:${now.toISOString().slice(0, 10)}`;
  const existing = await crm.crmMasterRecord.findFirst({ where: { collection: ATTENDANCE_COL, code: key } });
  const prev = dataOf(existing);
  let workingHours = 'Completed';
  if (prev.checkInIso) {
    const mins = Math.max(1, Math.round((now.getTime() - new Date(prev.checkInIso).getTime()) / 60000));
    workingHours = `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }
  const record = { date: prev.date || dateStr, checkIn: prev.checkIn || timeStr, checkOut: timeStr, workingHours, status: 'Completed' };
  if (existing) {
    await crm.crmMasterRecord.update({ where: { id: existing.id }, data: { data: record } });
  } else {
    await crm.crmMasterRecord.create({ data: { collection: ATTENDANCE_COL, code: key, name: dateStr, active: 1, data: record } });
  }
  return res.json({ success: true, record });
}));

// --- Notifications ---
router.get('/notifications', handle(async (_req, res) => {
  const rows = await crm.crmNotification.findMany({
    where: { type: 'DELIVERY' },
    orderBy: { id: 'desc' },
    take: 30,
  });
  return res.json({
    success: true,
    items: rows.map((n) => ({
      id: String(n.id),
      title: n.title || 'Delivery Update',
      body: n.message || '',
      time: n.createdAt ? new Date(n.createdAt).toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }) : '',
      type: 'order',
      isRead: Boolean(n.isRead),
    })),
  });
}));

// --- Device FCM Token Registration ---
router.post('/devices/register', handle(async (req, res) => {
  const token = String(req.body?.fcmToken || '').trim();
  if (!token) throw badRequest('fcmToken is required.');
  await crm.crmMasterRecord.create({
    data: {
      collection: 'delivery-devices',
      code: token.slice(0, 48),
      name: `User #${req.crmUser.id}`,
      active: 1,
      data: { userId: req.crmUser.id, fcmToken: token, platform: req.body?.platform || 'android' },
    },
  });
  return res.json({ success: true, registered: true });
}));

router.delete('/devices/unregister', handle(async (req, res) => {
  const token = String(req.body?.fcmToken || '').trim();
  if (token) {
    await crm.crmMasterRecord.deleteMany({ where: { collection: 'delivery-devices', code: token.slice(0, 48) } });
  }
  return res.json({ success: true, unregistered: true });
}));

module.exports = router;
