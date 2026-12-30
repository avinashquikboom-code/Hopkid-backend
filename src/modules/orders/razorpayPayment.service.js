/**
 * Shared Razorpay Payment Service for Website, Flutter Customer App, and CRM Admin.
 * Uses the centralized Test/Live credentials from crm/settings/razorpay.service.js.
 * - Never exposes Razorpay Key Secret to clients.
 * - Never mixes Test and Live credentials or silently falls back.
 * - Verifies HMAC-SHA256 signatures and payment amount server-side.
 * - Idempotent across frontend callbacks, retries, and webhook deliveries.
 */
const crypto = require('crypto');
const { crm, crmTransaction } = require('../../database');
const { ApiError, badRequest, notFound, conflict } = require('../../common/http/errors');
const { money } = require('../../common/utils/documentNumber');
const razorpayConfig = require('../crm/settings/razorpay.service');
const { toOrder } = require('./order.presenter');

const PAYMENTS_COLLECTION = 'razorpay-payments';
const TIMEOUT_MS = 12000;

const basicAuth = (keyId, keySecret) =>
  `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

const dataOf = (row) => (row?.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : {});

async function readCredentialsForEnv(expectedEnv) {
  const active = await razorpayConfig.getActiveRazorpayCredentials();
  if (expectedEnv && active.environment !== expectedEnv) {
    // Strictly refuse to verify a payment against the wrong environment!
    throw badRequest(
      `This payment was created in ${expectedEnv.toUpperCase()} MODE, but Razorpay is currently set to ${active.environment.toUpperCase()} MODE. Switch back to ${expectedEnv.toUpperCase()} MODE to verify or retry safely.`
    );
  }
  return active;
}

async function resolveCustomerOrder(customerId, idOrNo) {
  const key = String(idOrNo || '').trim();
  if (!key) throw badRequest('Order ID is required.');
  const order = await crm.onlineOrder.findFirst({
    where: {
      customer_id: Number(customerId),
      ...(/^\d{1,9}$/.test(key) ? { id: Number(key) } : { order_no: key }),
    },
  });
  if (!order) throw notFound('Order not found.');
  return order;
}

async function createOrderForOnlineOrder({ customerId, orderIdOrNo }) {
  const order = await resolveCustomerOrder(customerId, orderIdOrNo);
  if (order.order_status === 'CANCELLED' || order.order_status === 'REJECTED') {
    throw conflict('This order has been cancelled and cannot be paid.');
  }
  if (String(order.payment_status || '').toUpperCase() === 'PAID') {
    return { alreadyPaid: true, order: toOrder(order) };
  }
  const amount = money(Number(order.grand_total || 0));
  if (amount <= 0) {
    throw badRequest('Order payable amount must be greater than zero.');
  }
  const amountPaise = Math.round(amount * 100);
  const creds = await razorpayConfig.getActiveRazorpayCredentials();

  let response;
  try {
    response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: basicAuth(creds.keyId, creds.keySecret),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: String(order.order_no).slice(0, 40),
        notes: {
          order_id: String(order.id),
          order_no: String(order.order_no),
          source_channel: String(order.source_channel || 'WEBSITE'),
          environment: creds.environment,
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(502, 'Could not reach Razorpay to create the payment order.');
  }

  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (!response.ok || !body?.id) {
    const msg = body?.error?.description || `Razorpay order creation failed (${response.status}).`;
    throw new ApiError(502, msg);
  }

  const rzpOrderId = String(body.id);
  const now = new Date().toISOString();

  await crmTransaction(async (tx) => {
    await tx.onlineOrder.update({
      where: { id: order.id },
      data: {
        payment_mode: 'RAZORPAY',
        payment_status: 'PENDING',
      },
    });
    await tx.crmMasterRecord.create({
      data: {
        collection: PAYMENTS_COLLECTION,
        code: rzpOrderId,
        name: `${order.order_no} (${rzpOrderId})`,
        active: 1,
        data: {
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: null,
          order_id: order.id,
          order_no: order.order_no,
          customer_id: order.customer_id,
          customer_name: order.customer_name,
          customer_mobile: order.customer_mobile,
          source_channel: order.source_channel || 'WEBSITE',
          environment: creds.environment,
          is_test: creds.isTest,
          amount,
          amount_paise: amountPaise,
          currency: 'INR',
          status: 'CREATED',
          method: null,
          signature_verified: false,
          created_at: now,
          updated_at: now,
        },
      },
    });
  });

  // Never include keySecret!
  return {
    alreadyPaid: false,
    keyId: creds.keyId,
    environment: creds.environment,
    isTest: creds.isTest,
    razorpayOrderId: rzpOrderId,
    amount,
    amountPaise,
    currency: 'INR',
    orderId: order.id,
    orderNo: order.order_no,
    prefill: {
      name: order.customer_name || '',
      email: order.customer_email || '',
      contact: order.customer_mobile || '',
    },
  };
}

function timingSafeEqualHex(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function markOrderPaidIdempotent({ orderId, rzpOrderId, rzpPaymentId, method, environment, source = 'CALLBACK', requestId = null }) {
  return crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "OnlineOrder" WHERE id = ${Number(orderId)} FOR UPDATE`;
    const order = await tx.onlineOrder.findUnique({ where: { id: Number(orderId) } });
    if (!order) throw notFound('Online order not found.');

    const attempt = rzpOrderId
      ? await tx.crmMasterRecord.findFirst({ where: { collection: PAYMENTS_COLLECTION, code: rzpOrderId } })
      : null;
    const attemptData = dataOf(attempt);

    const alreadyPaid = String(order.payment_status || '').toUpperCase() === 'PAID';
    const nowIso = new Date().toISOString();

    const updatedOrder = alreadyPaid
      ? order
      : await tx.onlineOrder.update({
          where: { id: order.id },
          data: {
            payment_mode: 'RAZORPAY',
            payment_status: 'PAID',
            payment_txn_id: rzpPaymentId,
            paid_amount: money(Number(order.grand_total || 0)),
          },
        });

    if (!alreadyPaid) {
      await tx.onlineOrderAssignmentHistory.create({
        data: {
          order_id: order.id,
          from_branch_id: order.assigned_branch_id,
          from_branch_name: order.assigned_branch_name,
          to_branch_id: order.assigned_branch_id,
          to_branch_name: order.assigned_branch_name,
          action: 'PAYMENT_VERIFIED',
          previous_status: order.order_status,
          new_status: order.order_status,
          reason: `Razorpay ${environment.toUpperCase()} payment verified (${rzpPaymentId}) via ${source}`,
          actor_id: null,
          actor_name: 'Razorpay',
          request_id: requestId || null,
        },
      });
    }

    if (attempt) {
      await tx.crmMasterRecord.update({
        where: { id: attempt.id },
        data: {
          data: {
            ...attemptData,
            razorpay_payment_id: rzpPaymentId || attemptData.razorpay_payment_id,
            status: 'CAPTURED',
            method: method || attemptData.method || null,
            signature_verified: true,
            verified_at: attemptData.verified_at || nowIso,
            verified_via: attemptData.verified_via || source,
            updated_at: nowIso,
          },
        },
      });
    }

    return { alreadyPaid, order: updatedOrder };
  });
}

async function verifyPayment({
  customerId,
  orderIdOrNo,
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  requestId = null,
}) {
  const order = await resolveCustomerOrder(customerId, orderIdOrNo);
  const rzpOrderId = String(razorpayOrderId || '').trim();
  const rzpPaymentId = String(razorpayPaymentId || '').trim();
  const sig = String(razorpaySignature || '').trim();

  if (!rzpOrderId || !rzpPaymentId || !sig) {
    throw badRequest('razorpayOrderId, razorpayPaymentId, and razorpaySignature are required.');
  }

  const attempt = await crm.crmMasterRecord.findFirst({
    where: { collection: PAYMENTS_COLLECTION, code: rzpOrderId },
  });
  const attemptData = dataOf(attempt);
  if (attempt && Number(attemptData.order_id) !== Number(order.id)) {
    throw badRequest('Payment order does not match this order.');
  }

  const expectedEnv = attemptData.environment === 'live' ? 'live' : attemptData.environment === 'test' ? 'test' : null;
  const creds = await readCredentialsForEnv(expectedEnv);

  const expectedSig = crypto
    .createHmac('sha256', creds.keySecret)
    .update(`${rzpOrderId}|${rzpPaymentId}`)
    .digest('hex');

  if (!timingSafeEqualHex(expectedSig, sig)) {
    throw badRequest('Payment signature verification failed.');
  }

  // Fetch authoritative payment state from Razorpay API
  let paymentDetails = null;
  try {
    const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(rzpPaymentId)}`, {
      method: 'GET',
      headers: { Authorization: basicAuth(creds.keyId, creds.keySecret) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      paymentDetails = await res.json();
    }
  } catch {
    paymentDetails = null;
  }

  if (paymentDetails) {
    const status = String(paymentDetails.status || '').toLowerCase();
    if (!['captured', 'authorized'].includes(status)) {
      throw badRequest(`Payment is not completed (status: ${status || 'unknown'}).`);
    }
    const expectedPaise = Math.round(money(Number(order.grand_total || 0)) * 100);
    if (Number(paymentDetails.amount) < expectedPaise) {
      throw badRequest('Paid amount is less than the order payable amount.');
    }
  }

  const { alreadyPaid, order: updated } = await markOrderPaidIdempotent({
    orderId: order.id,
    rzpOrderId,
    rzpPaymentId,
    method: paymentDetails?.method || null,
    environment: creds.environment,
    source: 'CALLBACK',
    requestId,
  });

  return {
    verified: true,
    alreadyPaid,
    environment: creds.environment,
    isTest: creds.isTest,
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    order: toOrder(updated),
  };
}

async function recordFailure({ customerId, orderIdOrNo, razorpayOrderId, code, description }) {
  const order = await resolveCustomerOrder(customerId, orderIdOrNo);
  const rzpOrderId = String(razorpayOrderId || '').trim();
  const nowIso = new Date().toISOString();

  if (rzpOrderId) {
    const attempt = await crm.crmMasterRecord.findFirst({
      where: { collection: PAYMENTS_COLLECTION, code: rzpOrderId },
    });
    if (attempt && Number(dataOf(attempt).order_id) === Number(order.id)) {
      const prev = dataOf(attempt);
      if (prev.status !== 'CAPTURED') {
        await crm.crmMasterRecord.update({
          where: { id: attempt.id },
          data: {
            data: {
              ...prev,
              status: 'FAILED',
              error_code: code ? String(code).slice(0, 80) : null,
              error_description: description ? String(description).slice(0, 400) : 'Payment failed or cancelled by user',
              updated_at: nowIso,
            },
          },
        });
      }
    }
  }

  return { recorded: true, order: toOrder(order) };
}

async function handleWebhook({ rawBody, signature }) {
  const secret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    throw badRequest('RAZORPAY_WEBHOOK_SECRET is not configured on the server.');
  }
  const sig = String(signature || '').trim();
  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (!timingSafeEqualHex(expected, sig)) {
    throw badRequest('Invalid Razorpay webhook signature.');
  }

  let event = {};
  try {
    event = JSON.parse(payload.toString('utf8'));
  } catch {
    throw badRequest('Invalid webhook JSON payload.');
  }

  const eventName = String(event?.event || '');
  const payment = event?.payload?.payment?.entity || null;
  const rzpOrderId = payment?.order_id || event?.payload?.order?.entity?.id || null;
  const rzpPaymentId = payment?.id || null;

  if (!rzpOrderId) {
    return { received: true, ignored: true, event: eventName };
  }

  const attempt = await crm.crmMasterRecord.findFirst({
    where: { collection: PAYMENTS_COLLECTION, code: String(rzpOrderId) },
  });
  if (!attempt) {
    return { received: true, ignored: true, event: eventName, reason: 'Order attempt not found' };
  }
  const d = dataOf(attempt);

  if (eventName === 'payment.captured' || eventName === 'order.paid') {
    await markOrderPaidIdempotent({
      orderId: d.order_id,
      rzpOrderId: String(rzpOrderId),
      rzpPaymentId: rzpPaymentId || d.razorpay_payment_id,
      method: payment?.method || d.method,
      environment: d.environment || 'test',
      source: `WEBHOOK:${eventName}`,
    });
  } else if (eventName === 'payment.failed' && d.status !== 'CAPTURED') {
    await crm.crmMasterRecord.update({
      where: { id: attempt.id },
      data: {
        data: {
          ...d,
          status: 'FAILED',
          razorpay_payment_id: rzpPaymentId || d.razorpay_payment_id,
          error_code: payment?.error_code || null,
          error_description: payment?.error_description || 'Payment failed',
          updated_at: new Date().toISOString(),
        },
      },
    });
  } else if (eventName === 'refund.processed') {
    const refund = event?.payload?.refund?.entity || null;
    await crm.crmMasterRecord.update({
      where: { id: attempt.id },
      data: {
        data: {
          ...d,
          status: 'REFUNDED',
          refund_id: refund?.id || null,
          refund_amount: refund?.amount ? money(Number(refund.amount) / 100) : null,
          updated_at: new Date().toISOString(),
        },
      },
    });
  }

  return { received: true, event: eventName, razorpayOrderId: rzpOrderId };
}

async function listPaymentsForCrm({ environment, status, source, limit = 50 } = {}) {
  const rows = await crm.crmMasterRecord.findMany({
    where: { collection: PAYMENTS_COLLECTION },
    orderBy: { id: 'desc' },
    take: Math.min(200, Math.max(1, Number(limit) || 50)),
  });
  const items = rows
    .map((r) => {
      const d = dataOf(r);
      return {
        id: r.id,
        razorpayOrderId: d.razorpay_order_id || r.code,
        razorpayPaymentId: d.razorpay_payment_id || null,
        orderId: d.order_id,
        orderNo: d.order_no,
        customerName: d.customer_name || '—',
        customerMobile: d.customer_mobile || null,
        sourceChannel: d.source_channel || 'WEBSITE',
        environment: d.environment || 'test',
        isTest: Boolean(d.is_test ?? d.environment !== 'live'),
        amount: Number(d.amount || 0),
        currency: d.currency || 'INR',
        status: d.status || 'CREATED',
        method: d.method || null,
        errorDescription: d.error_description || null,
        verifiedAt: d.verified_at || null,
        createdAt: d.created_at || r.createdAt,
      };
    })
    .filter((it) => (!environment || it.environment === environment))
    .filter((it) => (!status || it.status === status))
    .filter((it) => (!source || it.sourceChannel === source));

  return { items, total: items.length };
}

module.exports = {
  PAYMENTS_COLLECTION,
  createOrderForOnlineOrder,
  verifyPayment,
  recordFailure,
  handleWebhook,
  listPaymentsForCrm,
};
