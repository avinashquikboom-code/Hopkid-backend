/**
 * Centralized Delivery Management Service for the Hopkid Ecosystem.
 * Reuses canonical OnlineOrder, OnlineOrderAssignmentHistory, CrmEmployee, CrmBranch,
 * CrmNotification, and CrmMasterRecord (zero duplicate order/customer/payment records).
 */
const crypto = require('crypto');
const { crm, crmTransaction } = require('../../database');
const { badRequest, notFound, conflict } = require('../../common/http/errors');
const { money } = require('../../common/utils/documentNumber');
const { encrypt, decrypt } = require('../../common/security/secretBox');

const AGENTS_COL = 'delivery-agents';
const PARTNERS_COL = 'delivery-partners';
const SETTLEMENTS_COL = 'delivery-cod-settlements';
const CHARGES_COL = 'delivery-charges';
const SETTINGS_KEY = 'delivery_management_settings';
const PROOFS_COL = 'delivery-proofs';

const dataOf = (row) =>
  row?.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {};

const DEFAULT_SETTINGS = {
  autoAssignEnabled: false,
  maxActiveOrdersPerAgent: 8,
  requireDeliveryOtp: true,
  requireDeliveryPhoto: false,
  trackingPollSeconds: 15,
  otpExpiryMinutes: 240,
};

function generateOtp() {
  return String(crypto.randomInt(100000, 999999));
}

function hashOtp(otp, orderId) {
  return crypto.createHash('sha256').update(`${orderId}:${String(otp).trim()}`).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function maskPhone(phone) {
  const s = String(phone || '').replace(/\D/g, '');
  if (s.length < 4) return '••••';
  return `••••••${s.slice(-4)}`;
}

// --- Settings ---
async function getSettings() {
  const row = await crm.crmSetting.findUnique({ where: { key: SETTINGS_KEY } });
  return { ...DEFAULT_SETTINGS, ...(row?.value && typeof row.value === 'object' ? row.value : {}) };
}

async function saveSettings(input = {}) {
  const current = await getSettings();
  const next = {
    autoAssignEnabled: input.autoAssignEnabled !== undefined ? Boolean(input.autoAssignEnabled) : current.autoAssignEnabled,
    maxActiveOrdersPerAgent: Math.max(1, Math.min(50, Number(input.maxActiveOrdersPerAgent ?? current.maxActiveOrdersPerAgent) || 8)),
    requireDeliveryOtp: input.requireDeliveryOtp !== undefined ? Boolean(input.requireDeliveryOtp) : current.requireDeliveryOtp,
    requireDeliveryPhoto: input.requireDeliveryPhoto !== undefined ? Boolean(input.requireDeliveryPhoto) : current.requireDeliveryPhoto,
    trackingPollSeconds: Math.max(5, Math.min(120, Number(input.trackingPollSeconds ?? current.trackingPollSeconds) || 15)),
    otpExpiryMinutes: Math.max(15, Math.min(1440, Number(input.otpExpiryMinutes ?? current.otpExpiryMinutes) || 240)),
  };
  await crm.crmSetting.upsert({
    where: { key: SETTINGS_KEY },
    create: { key: SETTINGS_KEY, value: next },
    update: { value: next },
  });
  return next;
}

// --- Agents ---
function formatAgent(row, activeOrdersMap = new Map(), branchMap = new Map(), employeeMap = new Map()) {
  const d = dataOf(row);
  const emp = d.employeeId ? employeeMap.get(Number(d.employeeId)) : null;
  const branch = d.branchId ? branchMap.get(Number(d.branchId)) : null;
  const empName = emp ? [emp.firstName, emp.lastName].filter(Boolean).join(' ').trim() : null;
  return {
    id: row.id,
    code: row.code || `AGT-${row.id}`,
    name: empName || row.name,
    type: d.type === 'THIRD_PARTY' ? 'THIRD_PARTY' : 'OWN_EMPLOYEE',
    employeeId: d.employeeId ? Number(d.employeeId) : null,
    employeeCode: emp?.employeeCode || null,
    partnerId: d.partnerId ? Number(d.partnerId) : null,
    partnerName: d.partnerName || null,
    phone: emp?.mobileNumber || d.phone || '',
    branchId: d.branchId ? Number(d.branchId) : null,
    branchName: branch?.name || d.branchName || 'Unassigned',
    vehicleType: d.vehicleType || 'Two Wheeler',
    vehicleNumber: d.vehicleNumber || '',
    serviceablePincodes: Array.isArray(d.serviceablePincodes) ? d.serviceablePincodes : [],
    commissionRate: Number(d.commissionRate || 0),
    availability: d.availability || 'OFFLINE',
    lat: d.lat ?? null,
    lng: d.lng ?? null,
    lastLocationAt: d.lastLocationAt || null,
    activeOrders: activeOrdersMap.get(row.id) || 0,
    isActive: row.active === 1,
    active: row.active,
    createdAt: row.createdAt,
  };
}

async function listAgents({ branchId, type, availability, search } = {}) {
  const [rows, branches, employees, activeOrders] = await Promise.all([
    crm.crmMasterRecord.findMany({ where: { collection: AGENTS_COL }, orderBy: { id: 'desc' } }),
    crm.crmBranch.findMany({ select: { id: true, name: true } }),
    crm.crmEmployee.findMany({ select: { id: true, firstName: true, lastName: true, employeeCode: true, mobileNumber: true } }),
    crm.onlineOrder.groupBy({
      by: ['delivery_agent_id'],
      where: {
        delivery_agent_id: { not: null },
        order_status: { in: ['ASSIGNED', 'ACCEPTED', 'READY_FOR_PICKUP', 'PICKED_UP', 'OUT_FOR_DELIVERY'] },
      },
      _count: true,
    }),
  ]);
  const branchMap = new Map(branches.map((b) => [b.id, b]));
  const empMap = new Map(employees.map((e) => [e.id, e]));
  const workloadMap = new Map(activeOrders.map((g) => [Number(g.delivery_agent_id), g._count]));

  const q = String(search || '').trim().toLowerCase();
  const items = rows
    .map((r) => formatAgent(r, workloadMap, branchMap, empMap))
    .filter((a) => (!branchId || a.branchId === Number(branchId)))
    .filter((a) => (!type || a.type === type))
    .filter((a) => (!availability || a.availability === availability))
    .filter((a) => (!q || `${a.name} ${a.code} ${a.phone} ${a.branchName} ${a.vehicleNumber}`.toLowerCase().includes(q)));

  return { items, total: items.length };
}

async function createAgent(input = {}) {
  const type = input.type === 'THIRD_PARTY' ? 'THIRD_PARTY' : 'OWN_EMPLOYEE';
  let name = String(input.name || '').trim();
  let phone = String(input.phone || '').trim();
  let employeeId = input.employeeId ? Number(input.employeeId) : null;

  if (type === 'OWN_EMPLOYEE' && employeeId) {
    const emp = await crm.crmEmployee.findUnique({ where: { id: employeeId } });
    if (!emp) throw badRequest('Selected HRM employee not found.');
    const dup = await crm.crmMasterRecord.findMany({ where: { collection: AGENTS_COL } });
    if (dup.some((r) => Number(dataOf(r).employeeId) === employeeId)) {
      throw conflict('This employee already has a delivery agent profile.');
    }
    name = [emp.firstName, emp.lastName].filter(Boolean).join(' ').trim() || name;
    phone = emp.mobileNumber || phone;
  }
  if (!name) throw badRequest('Agent name is required.');

  const code = String(input.code || `AGT-${Date.now().toString().slice(-5)}`).trim();
  const pincodes = Array.isArray(input.serviceablePincodes)
    ? input.serviceablePincodes.map((p) => String(p).trim()).filter(Boolean)
    : String(input.serviceablePincodes || '').split(',').map((p) => p.trim()).filter(Boolean);

  const row = await crm.crmMasterRecord.create({
    data: {
      collection: AGENTS_COL,
      code,
      name,
      active: input.isActive === false ? 0 : 1,
      data: {
        type,
        employeeId,
        partnerId: input.partnerId ? Number(input.partnerId) : null,
        partnerName: input.partnerName || null,
        phone,
        branchId: input.branchId ? Number(input.branchId) : null,
        vehicleType: input.vehicleType || 'Two Wheeler',
        vehicleNumber: String(input.vehicleNumber || '').trim(),
        serviceablePincodes: pincodes,
        commissionRate: Math.max(0, Number(input.commissionRate || 0)),
        availability: input.availability || 'OFFLINE',
        lat: null,
        lng: null,
        lastLocationAt: null,
      },
    },
  });
  return (await listAgents()).items.find((a) => a.id === row.id);
}

async function updateAgent(id, input = {}) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: AGENTS_COL } });
  if (!row) throw notFound('Delivery agent not found.');
  const prev = dataOf(row);
  const pincodes = input.serviceablePincodes !== undefined
    ? (Array.isArray(input.serviceablePincodes)
        ? input.serviceablePincodes.map((p) => String(p).trim()).filter(Boolean)
        : String(input.serviceablePincodes || '').split(',').map((p) => p.trim()).filter(Boolean))
    : prev.serviceablePincodes;

  await crm.crmMasterRecord.update({
    where: { id: row.id },
    data: {
      name: input.name !== undefined ? String(input.name).trim() || row.name : row.name,
      active: input.isActive !== undefined ? (input.isActive ? 1 : 0) : row.active,
      data: {
        ...prev,
        phone: input.phone !== undefined ? String(input.phone).trim() : prev.phone,
        branchId: input.branchId !== undefined ? (input.branchId ? Number(input.branchId) : null) : prev.branchId,
        vehicleType: input.vehicleType !== undefined ? input.vehicleType : prev.vehicleType,
        vehicleNumber: input.vehicleNumber !== undefined ? String(input.vehicleNumber).trim() : prev.vehicleNumber,
        serviceablePincodes: pincodes,
        commissionRate: input.commissionRate !== undefined ? Math.max(0, Number(input.commissionRate || 0)) : prev.commissionRate,
        availability: input.availability !== undefined ? input.availability : prev.availability,
      },
    },
  });
  return (await listAgents()).items.find((a) => a.id === row.id);
}

async function updateAgentLocation(id, { lat, lng }) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: AGENTS_COL } });
  if (!row) throw notFound('Delivery agent not found.');
  const la = Number(lat);
  const lo = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
    throw badRequest('Invalid GPS coordinates.');
  }
  const prev = dataOf(row);
  const nowIso = new Date().toISOString();
  await crm.crmMasterRecord.update({
    where: { id: row.id },
    data: { data: { ...prev, lat: la, lng: lo, lastLocationAt: nowIso } },
  });
  return { agentId: row.id, lat: la, lng: lo, lastLocationAt: nowIso };
}

// --- Partners ---
async function listPartners() {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: PARTNERS_COL }, orderBy: { id: 'desc' } });
  return {
    items: rows.map((r) => {
      const d = dataOf(r);
      return {
        id: r.id,
        code: r.code || `PTR-${r.id}`,
        name: r.name,
        contactPerson: d.contactPerson || '',
        phone: d.phone || '',
        email: d.email || '',
        vehicleInfo: d.vehicleInfo || '',
        serviceableAreas: Array.isArray(d.serviceableAreas) ? d.serviceableAreas : [],
        commissionType: d.commissionType || 'PER_ORDER',
        commissionValue: Number(d.commissionValue || 0),
        isActive: r.active === 1,
        createdAt: r.createdAt,
      };
    }),
    total: rows.length,
  };
}

async function createPartner(input = {}) {
  const name = String(input.name || '').trim();
  if (!name) throw badRequest('Partner name is required.');
  const areas = Array.isArray(input.serviceableAreas)
    ? input.serviceableAreas.map((x) => String(x).trim()).filter(Boolean)
    : String(input.serviceableAreas || '').split(',').map((x) => x.trim()).filter(Boolean);
  const row = await crm.crmMasterRecord.create({
    data: {
      collection: PARTNERS_COL,
      code: String(input.code || `PTR-${Date.now().toString().slice(-4)}`).trim(),
      name,
      active: input.isActive === false ? 0 : 1,
      data: {
        contactPerson: String(input.contactPerson || '').trim(),
        phone: String(input.phone || '').trim(),
        email: String(input.email || '').trim(),
        vehicleInfo: String(input.vehicleInfo || '').trim(),
        serviceableAreas: areas,
        commissionType: input.commissionType === 'PERCENT' ? 'PERCENT' : 'PER_ORDER',
        commissionValue: Math.max(0, Number(input.commissionValue || 0)),
      },
    },
  });
  return (await listPartners()).items.find((p) => p.id === row.id);
}

// --- Orders & Assignments ---
async function assignOrder(orderId, agentId, { actor, requestId } = {}) {
  const oid = Number(orderId);
  const aid = Number(agentId);
  if (!oid || !aid) throw badRequest('Both orderId and agentId are required.');

  const agentRow = await crm.crmMasterRecord.findFirst({ where: { id: aid, collection: AGENTS_COL, active: 1 } });
  if (!agentRow) throw notFound('Active delivery agent not found.');
  const settings = await getSettings();

  return crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "OnlineOrder" WHERE id = ${oid} FOR UPDATE`;
    const order = await tx.onlineOrder.findUnique({ where: { id: oid } });
    if (!order) throw notFound('Order not found.');
    if (['CANCELLED', 'DELIVERED', 'COMPLETED'].includes(order.order_status)) {
      throw conflict(`Cannot assign order in status ${order.order_status}.`);
    }

    const activeCount = await tx.onlineOrder.count({
      where: {
        delivery_agent_id: aid,
        id: { not: oid },
        order_status: { in: ['ASSIGNED', 'ACCEPTED', 'READY_FOR_PICKUP', 'PICKED_UP', 'OUT_FOR_DELIVERY'] },
      },
    });
    if (activeCount >= settings.maxActiveOrdersPerAgent) {
      throw conflict(`${agentRow.name} has reached the max active orders limit (${settings.maxActiveOrdersPerAgent}).`);
    }

    const updated = await tx.onlineOrder.update({
      where: { id: oid },
      data: {
        delivery_agent_id: aid,
        delivery_agent_name: agentRow.name,
        delivery_status: 'ASSIGNED',
        order_status: order.order_status === 'PENDING_STORE_ASSIGNMENT' ? 'ASSIGNED' : order.order_status,
        assigned_at: order.assigned_at || new Date(),
      },
    });

    // Generate secure hashed delivery OTP (encrypted copy stored only for customer-authorized tracking view)
    const otp = generateOtp();
    const existingProof = await tx.crmMasterRecord.findFirst({ where: { collection: PROOFS_COL, code: String(oid) } });
    const proofData = {
      ...(existingProof ? dataOf(existingProof) : {}),
      orderId: oid,
      orderNo: order.order_no,
      agentId: aid,
      agentName: agentRow.name,
      otpHash: hashOtp(otp, oid),
      otpEnc: encrypt(otp),
      otpExpiresAt: new Date(Date.now() + settings.otpExpiryMinutes * 60000).toISOString(),
      otpVerified: false,
      failureReason: null,
      remarks: null,
    };
    if (existingProof) {
      await tx.crmMasterRecord.update({ where: { id: existingProof.id }, data: { data: proofData } });
    } else {
      await tx.crmMasterRecord.create({
        data: { collection: PROOFS_COL, code: String(oid), name: order.order_no, active: 1, data: proofData },
      });
    }

    await tx.onlineOrderAssignmentHistory.create({
      data: {
        order_id: oid,
        from_branch_id: order.assigned_branch_id,
        from_branch_name: order.assigned_branch_name,
        to_branch_id: order.assigned_branch_id,
        to_branch_name: order.assigned_branch_name,
        action: 'DELIVERY_ASSIGNED',
        previous_status: order.delivery_status || order.order_status,
        new_status: 'ASSIGNED',
        reason: `Assigned to delivery agent ${agentRow.name}`,
        actor_id: actor?.domain === 'ECOM_ADMIN' ? null : actor?.id ?? null,
        actor_name: actor?.name || 'CRM Admin',
        request_id: requestId || null,
      },
    });

    await tx.crmNotification.create({
      data: {
        title: `New Delivery Assignment: ${order.order_no}`,
        message: `Assigned to ${agentRow.name} (${dataOf(agentRow).phone || 'no phone'}).`,
        type: 'DELIVERY',
      },
    });

    return { order: updated, agentName: agentRow.name };
  });
}

async function autoAssignOrder(orderId, { actor, requestId } = {}) {
  const oid = Number(orderId);
  const order = await crm.onlineOrder.findUnique({ where: { id: oid } });
  if (!order) throw notFound('Order not found.');
  const pincode = String(order.delivery_address?.pincode || order.delivery_address?.postalCode || '').trim();
  const settings = await getSettings();
  const { items: agents } = await listAgents({ availability: 'ONLINE' });

  const eligible = agents
    .filter((a) => a.isActive && a.activeOrders < settings.maxActiveOrdersPerAgent)
    .map((a) => {
      let score = 0;
      if (order.assigned_branch_id && a.branchId === order.assigned_branch_id) score += 50;
      if (pincode && a.serviceablePincodes.includes(pincode)) score += 40;
      score -= a.activeOrders * 5;
      return { agent: a, score };
    })
    .sort((x, y) => y.score - x.score);

  if (!eligible.length) {
    return { assigned: false, message: 'No eligible online delivery agent is currently available. Order kept in unassigned queue.' };
  }
  const result = await assignOrder(oid, eligible[0].agent.id, { actor, requestId });
  return { assigned: true, ...result, score: eligible[0].score };
}

async function transitionDelivery(orderId, { status, otp, reason, remarks, photoUrl, actor, requestId }) {
  const oid = Number(orderId);
  const nextStatus = String(status || '').trim().toUpperCase();
  const settings = await getSettings();

  return crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "OnlineOrder" WHERE id = ${oid} FOR UPDATE`;
    const order = await tx.onlineOrder.findUnique({ where: { id: oid } });
    if (!order) throw notFound('Order not found.');
    const proof = await tx.crmMasterRecord.findFirst({ where: { collection: PROOFS_COL, code: String(oid) } });
    const pd = dataOf(proof);

    if (nextStatus === 'REJECTED' && !String(reason || '').trim()) {
      throw badRequest('Rejection reason is required.');
    }
    if (nextStatus === 'DELIVERY_FAILED' && !String(reason || '').trim()) {
      throw badRequest('Failure reason is required.');
    }
    if (nextStatus === 'DELIVERED') {
      if (settings.requireDeliveryOtp && !remarks?.includes('OVERRIDE')) {
        if (!otp || !pd.otpHash) throw badRequest('Customer delivery OTP is required.');
        if (pd.otpExpiresAt && new Date(pd.otpExpiresAt).getTime() < Date.now()) {
          throw badRequest('Delivery OTP has expired. Re-assign or request a fresh OTP.');
        }
        if (!safeEqual(hashOtp(otp, oid), pd.otpHash)) {
          throw badRequest('Invalid delivery OTP.');
        }
      }
      if (settings.requireDeliveryPhoto && !photoUrl) {
        throw badRequest('Delivery proof photo is required.');
      }
    }

    const patch = {
      delivery_status: nextStatus,
    };
    if (nextStatus === 'REJECTED') {
      patch.delivery_agent_id = null;
      patch.delivery_agent_name = null;
      patch.order_status = 'READY_FOR_DISPATCH';
    } else if (nextStatus === 'PICKED_UP' || nextStatus === 'OUT_FOR_DELIVERY') {
      patch.order_status = 'OUT_FOR_DELIVERY';
      patch.dispatched_at = order.dispatched_at || new Date();
    } else if (nextStatus === 'DELIVERED') {
      patch.order_status = 'DELIVERED';
      patch.delivered_at = new Date();
      if (String(order.payment_mode || '').toUpperCase() === 'COD') {
        patch.payment_status = 'PAID';
        patch.paid_amount = money(Number(order.grand_total || 0));
      }
    } else if (nextStatus === 'RETURN_INITIATED') {
      patch.order_status = 'RETURN_INITIATED';
    } else if (nextStatus === 'RETURNED_TO_STORE') {
      patch.order_status = 'RETURNED';
    }

    const updated = await tx.onlineOrder.update({ where: { id: oid }, data: patch });

    if (proof) {
      await tx.crmMasterRecord.update({
        where: { id: proof.id },
        data: {
          data: {
            ...pd,
            otpVerified: nextStatus === 'DELIVERED' ? true : pd.otpVerified,
            photoUrl: photoUrl || pd.photoUrl || null,
            failureReason: nextStatus === 'DELIVERY_FAILED' ? String(reason).trim() : pd.failureReason,
            remarks: remarks ? String(remarks).trim() : pd.remarks,
            deliveredAt: nextStatus === 'DELIVERED' ? new Date().toISOString() : pd.deliveredAt,
          },
        },
      });
    }

    await tx.onlineOrderAssignmentHistory.create({
      data: {
        order_id: oid,
        from_branch_id: order.assigned_branch_id,
        from_branch_name: order.assigned_branch_name,
        to_branch_id: order.assigned_branch_id,
        to_branch_name: order.assigned_branch_name,
        action: `DELIVERY_${nextStatus}`,
        previous_status: order.delivery_status || order.order_status,
        new_status: nextStatus,
        reason: reason || remarks || `Delivery moved to ${nextStatus}`,
        actor_id: actor?.domain === 'ECOM_ADMIN' ? null : actor?.id ?? null,
        actor_name: actor?.name || 'System',
        request_id: requestId || null,
      },
    });

    return { order: updated };
  });
}

async function listOrdersByBucket(bucket = 'all', { branchId, search } = {}) {
  const where = {};
  if (branchId) where.assigned_branch_id = Number(branchId);
  if (bucket === 'unassigned') {
    where.delivery_agent_id = null;
    where.order_status = { notIn: ['CANCELLED', 'DELIVERED', 'COMPLETED', 'REJECTED'] };
  } else if (bucket === 'assigned') {
    where.delivery_agent_id = { not: null };
    where.delivery_status = { in: ['ASSIGNED', 'ACCEPTED', 'READY_FOR_PICKUP', 'PICKED_UP', 'OUT_FOR_DELIVERY'] };
  } else if (bucket === 'history') {
    where.delivery_status = 'DELIVERED';
  } else if (bucket === 'failed') {
    where.delivery_status = 'DELIVERY_FAILED';
  } else if (bucket === 'returns') {
    where.delivery_status = { in: ['RETURN_INITIATED', 'RETURNED_TO_STORE'] };
  }

  const rows = await crm.onlineOrder.findMany({
    where,
    orderBy: { id: 'desc' },
    take: 200,
  });
  const q = String(search || '').trim().toLowerCase();
  const items = rows.filter((o) =>
    !q || `${o.order_no} ${o.customer_name} ${o.customer_mobile || ''} ${o.delivery_agent_name || ''} ${o.assigned_branch_name || ''}`.toLowerCase().includes(q)
  );
  return { items, total: items.length };
}

// --- Dashboard, Tracking, COD, Charges & Reports ---
async function getDashboardStats() {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [{ items: agents }, orders, settlements] = await Promise.all([
    listAgents(),
    crm.onlineOrder.findMany({
      select: {
        id: true, order_status: true, delivery_status: true, delivery_agent_id: true,
        payment_mode: true, payment_status: true, grand_total: true, delivered_at: true, createdAt: true,
      },
    }),
    crm.crmMasterRecord.findMany({ where: { collection: SETTLEMENTS_COL } }),
  ]);

  const activeAgents = agents.filter((a) => a.isActive).length;
  const onlineAgents = agents.filter((a) => a.isActive && a.availability === 'ONLINE').length;
  const unassigned = orders.filter((o) => !o.delivery_agent_id && !['CANCELLED', 'DELIVERED', 'COMPLETED', 'REJECTED'].includes(o.order_status)).length;
  const assigned = orders.filter((o) => o.delivery_agent_id && !['CANCELLED', 'DELIVERED', 'COMPLETED'].includes(o.order_status)).length;
  const readyForPickup = orders.filter((o) => o.delivery_status === 'READY_FOR_PICKUP' || o.order_status === 'READY_FOR_DISPATCH').length;
  const outForDelivery = orders.filter((o) => o.delivery_status === 'OUT_FOR_DELIVERY' || o.order_status === 'OUT_FOR_DELIVERY').length;
  const delivered = orders.filter((o) => o.delivery_status === 'DELIVERED' || o.order_status === 'DELIVERED').length;
  const failed = orders.filter((o) => o.delivery_status === 'DELIVERY_FAILED').length;
  const pendingCod = money(
    settlements.filter((s) => dataOf(s).status === 'PENDING').reduce((sum, s) => sum + Number(dataOf(s).expectedAmount || 0), 0)
  );
  const successRate = delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : 100;

  return {
    totalAgents: agents.length,
    activeAgents,
    onlineAgents,
    offlineAgents: Math.max(0, activeAgents - onlineAgents),
    totalAssigned: assigned,
    awaitingAssignment: unassigned,
    readyForPickup,
    outForDelivery,
    delivered,
    failed,
    pendingCodSettlement: pendingCod,
    successRate,
  };
}

async function listLiveTracking() {
  const { items: agents } = await listAgents();
  const activeOrders = await crm.onlineOrder.findMany({
    where: {
      delivery_agent_id: { not: null },
      delivery_status: { in: ['ASSIGNED', 'ACCEPTED', 'PICKED_UP', 'OUT_FOR_DELIVERY'] },
    },
    select: {
      id: true, order_no: true, delivery_agent_id: true, delivery_status: true,
      customer_name: true, delivery_address: true, assigned_branch_name: true, grand_total: true,
    },
  });
  const orderByAgent = new Map();
  for (const o of activeOrders) {
    orderByAgent.set(Number(o.delivery_agent_id), o);
  }
  return {
    items: agents.map((a) => ({
      ...a,
      currentOrder: orderByAgent.get(a.id) || null,
    })),
    total: agents.length,
  };
}

async function listCodSettlements() {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: SETTLEMENTS_COL }, orderBy: { id: 'desc' } });
  const codOrders = await crm.onlineOrder.findMany({
    where: { payment_mode: 'COD', delivery_status: 'DELIVERED' },
    select: { id: true, order_no: true, delivery_agent_id: true, delivery_agent_name: true, grand_total: true, delivered_at: true },
  });
  const agentTotals = new Map();
  for (const o of codOrders) {
    if (!o.delivery_agent_id) continue;
    const prev = agentTotals.get(o.delivery_agent_id) || { agentId: o.delivery_agent_id, agentName: o.delivery_agent_name || 'Agent', totalCod: 0, orderCount: 0 };
    prev.totalCod = money(prev.totalCod + Number(o.grand_total || 0));
    prev.orderCount += 1;
    agentTotals.set(o.delivery_agent_id, prev);
  }
  return {
    settlements: rows.map((r) => ({ id: r.id, code: r.code, ...dataOf(r), createdAt: r.createdAt })),
    ledger: [...agentTotals.values()],
  };
}

async function createCodSettlement(input = {}, actor = null) {
  const expectedAmount = money(Number(input.expectedAmount || 0));
  const collectedAmount = money(Number(input.collectedAmount ?? expectedAmount));
  if (!input.agentId || expectedAmount <= 0) throw badRequest('Valid agent and amount are required.');
  const code = `COD-${Date.now().toString().slice(-6)}`;
  const row = await crm.crmMasterRecord.create({
    data: {
      collection: SETTLEMENTS_COL,
      code,
      name: `${code} (${input.agentName || 'Agent'})`,
      active: 1,
      data: {
        agentId: Number(input.agentId),
        agentName: input.agentName || 'Agent',
        expectedAmount,
        collectedAmount,
        status: 'PENDING',
        remarks: input.remarks || '',
        createdBy: actor?.name || 'Admin',
      },
    },
  });
  return { id: row.id, code, ...dataOf(row) };
}

async function approveCodSettlement(id, actor = null) {
  const row = await crm.crmMasterRecord.findFirst({ where: { id: Number(id), collection: SETTLEMENTS_COL } });
  if (!row) throw notFound('Settlement record not found.');
  const prev = dataOf(row);
  await crm.crmMasterRecord.update({
    where: { id: row.id },
    data: { data: { ...prev, status: 'SETTLED', approvedBy: actor?.name || 'Admin', settledAt: new Date().toISOString() } },
  });
  return { id: row.id, status: 'SETTLED' };
}

async function listCharges() {
  const rows = await crm.crmMasterRecord.findMany({ where: { collection: CHARGES_COL }, orderBy: { id: 'desc' } });
  return { items: rows.map((r) => ({ id: r.id, name: r.name, code: r.code, active: r.active, ...dataOf(r) })) };
}

async function saveCharge(input = {}) {
  const name = String(input.name || '').trim();
  if (!name) throw badRequest('Charge rule name is required.');
  const row = await crm.crmMasterRecord.create({
    data: {
      collection: CHARGES_COL,
      code: String(input.code || `CHG-${Date.now().toString().slice(-4)}`),
      name,
      active: input.isActive === false ? 0 : 1,
      data: {
        minOrderAmount: Number(input.minOrderAmount || 0),
        maxOrderAmount: Number(input.maxOrderAmount || 0),
        chargeAmount: money(Number(input.chargeAmount || 0)),
        pincodePrefix: String(input.pincodePrefix || '').trim(),
      },
    },
  });
  return { id: row.id, name: row.name, code: row.code, ...dataOf(row) };
}

async function getReports() {
  const orders = await crm.onlineOrder.findMany({
    select: {
      id: true, assigned_branch_name: true, delivery_agent_name: true,
      delivery_status: true, order_status: true, payment_mode: true, grand_total: true,
    },
  });
  const byAgent = new Map();
  const byBranch = new Map();
  for (const o of orders) {
    if (o.delivery_agent_name) {
      const a = byAgent.get(o.delivery_agent_name) || { name: o.delivery_agent_name, total: 0, delivered: 0, failed: 0, cod: 0 };
      a.total += 1;
      if (o.delivery_status === 'DELIVERED') a.delivered += 1;
      if (o.delivery_status === 'DELIVERY_FAILED') a.failed += 1;
      if (String(o.payment_mode).toUpperCase() === 'COD') a.cod = money(a.cod + Number(o.grand_total || 0));
      byAgent.set(o.delivery_agent_name, a);
    }
    const bName = o.assigned_branch_name || 'Unassigned';
    const b = byBranch.get(bName) || { name: bName, total: 0, delivered: 0, failed: 0, revenue: 0 };
    b.total += 1;
    if (o.delivery_status === 'DELIVERED') b.delivered += 1;
    if (o.delivery_status === 'DELIVERY_FAILED') b.failed += 1;
    b.revenue = money(b.revenue + Number(o.grand_total || 0));
    byBranch.set(bName, b);
  }
  return { agents: [...byAgent.values()], branches: [...byBranch.values()] };
}

async function getCustomerOrderTracking(customerId, idOrNo) {
  const key = String(idOrNo || '').trim();
  const order = await crm.onlineOrder.findFirst({
    where: {
      customer_id: Number(customerId),
      ...(/^\d{1,9}$/.test(key) ? { id: Number(key) } : { order_no: key }),
    },
    include: { history: { orderBy: { id: 'asc' } } },
  });
  if (!order) throw notFound('Order not found.');

  let agent = null;
  let liveLocation = null;
  if (order.delivery_agent_id) {
    const aRow = await crm.crmMasterRecord.findFirst({ where: { id: Number(order.delivery_agent_id), collection: AGENTS_COL } });
    if (aRow) {
      const ad = dataOf(aRow);
      agent = { name: aRow.name, phoneMasked: maskPhone(ad.phone), vehicleType: ad.vehicleType || 'Two Wheeler' };
      // Only expose live location while OUT_FOR_DELIVERY
      if (order.delivery_status === 'OUT_FOR_DELIVERY' && ad.lat != null && ad.lng != null) {
        liveLocation = { lat: ad.lat, lng: ad.lng, lastLocationAt: ad.lastLocationAt };
      }
    }
  }

  let deliveryOtp = null;
  if (['ASSIGNED', 'ACCEPTED', 'PICKED_UP', 'OUT_FOR_DELIVERY'].includes(order.delivery_status)) {
    const proof = await crm.crmMasterRecord.findFirst({ where: { collection: PROOFS_COL, code: String(order.id) } });
    const enc = dataOf(proof).otpEnc;
    if (enc) deliveryOtp = decrypt(enc);
  }

  return {
    orderId: order.id,
    orderNo: order.order_no,
    orderStatus: order.order_status,
    deliveryStatus: order.delivery_status || 'PENDING',
    assignedBranchName: order.assigned_branch_name,
    agent,
    liveLocation,
    deliveryOtp,
    deliveredAt: order.delivered_at,
    dispatchedAt: order.dispatched_at,
    timeline: order.history.map((h) => ({
      action: h.action,
      status: h.new_status,
      reason: h.reason,
      timestamp: h.createdAt,
    })),
  };
}

module.exports = {
  getSettings,
  saveSettings,
  listAgents,
  createAgent,
  updateAgent,
  updateAgentLocation,
  listPartners,
  createPartner,
  assignOrder,
  autoAssignOrder,
  transitionDelivery,
  listOrdersByBucket,
  getDashboardStats,
  listLiveTracking,
  listCodSettlements,
  createCodSettlement,
  approveCodSettlement,
  listCharges,
  saveCharge,
  getReports,
  getCustomerOrderTracking,
};
