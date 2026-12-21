const { crmPool } = require('../config/crmDatabase');

const ORDER_STATUSES = [
  'PENDING_STORE_ASSIGNMENT',
  'ASSIGNED_TO_STORE',
  'ACCEPTED_BY_STORE',
  'PREPARING',
  'PACKED',
  'READY_FOR_DISPATCH',
  'DISPATCHED',
  'DELIVERED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'REASSIGNMENT_PENDING',
];

const ALLOWED_TRANSITIONS = {
  PENDING_STORE_ASSIGNMENT: ['ASSIGNED_TO_STORE', 'CANCELLED'],
  ASSIGNED_TO_STORE: ['ACCEPTED_BY_STORE', 'REJECTED', 'REASSIGNMENT_PENDING', 'ASSIGNED_TO_STORE', 'CANCELLED'],
  REASSIGNMENT_PENDING: ['ASSIGNED_TO_STORE', 'CANCELLED'],
  REJECTED: ['ASSIGNED_TO_STORE', 'REASSIGNMENT_PENDING', 'CANCELLED'],
  ACCEPTED_BY_STORE: ['PREPARING', 'CANCELLED', 'ASSIGNED_TO_STORE'],
  PREPARING: ['PACKED', 'CANCELLED'],
  PACKED: ['READY_FOR_DISPATCH', 'CANCELLED'],
  READY_FOR_DISPATCH: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

let schemaReady = false;

async function ensureOnlineOrderSchema(client = crmPool) {
  if (schemaReady) return;
  await client.query(`
    CREATE TABLE IF NOT EXISTS "OnlineOrder" (
      id SERIAL PRIMARY KEY,
      order_no text UNIQUE NOT NULL,
      idempotency_key text UNIQUE,
      source_channel text NOT NULL DEFAULT 'WEBSITE',
      customer_id integer,
      customer_name text NOT NULL DEFAULT 'Walk-in Customer',
      customer_mobile text,
      customer_email text,
      delivery_address jsonb NOT NULL DEFAULT '{}'::jsonb,
      items jsonb NOT NULL DEFAULT '[]'::jsonb,
      subtotal double precision NOT NULL DEFAULT 0,
      discount_amount double precision NOT NULL DEFAULT 0,
      shipping_charges double precision NOT NULL DEFAULT 0,
      tax_amount double precision NOT NULL DEFAULT 0,
      grand_total double precision NOT NULL DEFAULT 0,
      payment_mode text NOT NULL DEFAULT 'COD',
      payment_status text NOT NULL DEFAULT 'COD_PENDING',
      payment_txn_id text,
      paid_amount double precision NOT NULL DEFAULT 0,
      assigned_branch_id integer REFERENCES "CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL,
      assigned_branch_name text,
      assigned_at timestamp(3) without time zone,
      assigned_by text,
      delivery_agent_id integer,
      delivery_agent_name text,
      delivery_status text,
      dispatched_at timestamp(3) without time zone,
      delivered_at timestamp(3) without time zone,
      order_status text NOT NULL DEFAULT 'PENDING_STORE_ASSIGNMENT',
      rejection_reason text,
      cancel_reason text,
      special_instructions text,
      stock_reserved boolean NOT NULL DEFAULT false,
      stock_deducted boolean NOT NULL DEFAULT false,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "OnlineOrderAssignmentHistory" (
      id SERIAL PRIMARY KEY,
      order_id integer NOT NULL REFERENCES "OnlineOrder"(id) ON DELETE CASCADE,
      from_branch_id integer,
      from_branch_name text,
      to_branch_id integer,
      to_branch_name text,
      action text NOT NULL,
      previous_status text,
      new_status text,
      reason text,
      actor_id integer,
      actor_name text,
      request_id text,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_online_order_status ON "OnlineOrder"(order_status);
    CREATE INDEX IF NOT EXISTS idx_online_order_branch ON "OnlineOrder"(assigned_branch_id);
    CREATE INDEX IF NOT EXISTS idx_online_order_created ON "OnlineOrder"("createdAt" DESC);
    CREATE INDEX IF NOT EXISTS idx_online_order_mobile ON "OnlineOrder"(customer_mobile);
    CREATE INDEX IF NOT EXISTS idx_online_order_hist_order ON "OnlineOrderAssignmentHistory"(order_id, id DESC);
  `);
  schemaReady = true;
}

const isUnrestrictedAdmin = (user) => {
  const role = String(user?.roleName || user?.role || '').toLowerCase();
  return role.includes('super admin') || role === 'admin' || role === 'owner';
};

async function recordHistory(client, payload) {
  await client.query(
    `
      INSERT INTO "OnlineOrderAssignmentHistory" (
        order_id, from_branch_id, from_branch_name, to_branch_id, to_branch_name,
        action, previous_status, new_status, reason, actor_id, actor_name, request_id, "createdAt"
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
    `,
    [
      payload.orderId,
      payload.fromBranchId ?? null,
      payload.fromBranchName ?? null,
      payload.toBranchId ?? null,
      payload.toBranchName ?? null,
      payload.action,
      payload.previousStatus ?? null,
      payload.newStatus ?? null,
      payload.reason ?? null,
      payload.actorId ?? null,
      payload.actorName ?? 'System',
      payload.requestId ?? null,
    ]
  );
}

async function notifyPosBranch(client, { branchName, title, message, orderId }) {
  try {
    await client.query(
      `
        INSERT INTO "CrmNotification" ("userId", title, message, type, is_read, "createdAt")
        VALUES (NULL, $1, $2, 'ONLINE_ORDER', 0, NOW())
      `,
      [title, `${message} [Order #${orderId}${branchName ? ` · ${branchName}` : ''}]`]
    );
  } catch {
    // Do not fail order workflow if notification insert fails
  }
}

async function checkOrderStockForBranch(client, items, branchId) {
  const unavailable = [];
  const availability = [];
  for (const it of items) {
    const qty = Number(it.qty || it.quantity || 1);
    const variantId = it.variant_id ? Number(it.variant_id) : null;
    const sku = it.sku || it.item_code || null;

    if (!variantId && !sku) {
      availability.push({ sku: null, product_name: it.product_name || it.name, required: qty, available: qty, ok: true });
      continue;
    }

    const vRes = variantId
      ? await client.query(`SELECT id, item_code, stock_qty, product_name FROM "CrmVariant" WHERE id = $1 LIMIT 1`, [variantId])
      : await client.query(`SELECT id, item_code, stock_qty, product_name FROM "CrmVariant" WHERE LOWER(item_code) = LOWER($1) LIMIT 1`, [sku]);

    const variant = vRes.rows[0];
    if (!variant) {
      availability.push({ variant_id: variantId, sku, product_name: it.product_name || it.name, required: qty, available: null, ok: true });
      continue;
    }
    const available = Number(variant.stock_qty || 0);
    const ok = available >= qty;
    const entry = {
      variant_id: variant.id,
      sku: variant.item_code,
      product_name: variant.product_name || it.product_name || it.name,
      branch_id: branchId,
      required: qty,
      available,
      ok,
    };
    availability.push(entry);
    if (!ok) unavailable.push(entry);
  }
  return { ok: unavailable.length === 0, availability, unavailable };
}

async function createOnlineOrder(payload, { actor = null, requestId = null } = {}) {
  await ensureOnlineOrderSchema();
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    const err = new Error('Order must contain at least one item');
    err.statusCode = 400;
    throw err;
  }

  const idempotencyKey = payload.idempotency_key || payload.idempotencyKey || null;
  if (idempotencyKey) {
    const dup = await crmPool.query(`SELECT * FROM "OnlineOrder" WHERE idempotency_key = $1 LIMIT 1`, [String(idempotencyKey)]);
    if (dup.rows[0]) {
      return { order: dup.rows[0], duplicate: true };
    }
  }

  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');

    // Recalculate prices from authoritative DB when variant matches
    const normalizedItems = [];
    let subtotal = 0;
    let totalDiscount = 0;
    let totalTax = 0;

    for (const raw of rawItems) {
      const qty = Math.max(1, Number(raw.qty || raw.quantity || 1));
      let unitPrice = Number(raw.unit_price ?? raw.price ?? raw.selling_price ?? 0);
      let taxRate = Number(raw.tax_rate ?? 0);
      let productName = raw.product_name || raw.name || 'Item';
      let sku = raw.sku || raw.item_code || null;
      const variantId = raw.variant_id ? Number(raw.variant_id) : null;

      if (variantId) {
        const vRes = await client.query(`SELECT id, item_code, product_name, selling_price, tax_rate FROM "CrmVariant" WHERE id = $1 LIMIT 1`, [variantId]);
        if (vRes.rows[0]) {
          unitPrice = Number(vRes.rows[0].selling_price ?? unitPrice);
          taxRate = Number(vRes.rows[0].tax_rate ?? taxRate);
          productName = vRes.rows[0].product_name || productName;
          sku = vRes.rows[0].item_code || sku;
        }
      }

      const discount = Math.max(0, Number(raw.discount || 0));
      const lineBase = unitPrice * qty;
      const lineNet = Math.max(0, lineBase - discount);
      const lineTax = taxRate > 0 ? Number(((lineNet * taxRate) / (100 + taxRate)).toFixed(2)) : 0;

      subtotal += lineBase;
      totalDiscount += discount;
      totalTax += lineTax;

      normalizedItems.push({
        variant_id: variantId,
        sku,
        product_name: productName,
        variant_label: raw.variant_label || raw.variant || null,
        image_url: raw.image_url || raw.image || null,
        qty,
        unit_price: Number(unitPrice.toFixed(2)),
        discount: Number(discount.toFixed(2)),
        tax_rate: taxRate,
        total: Number(lineNet.toFixed(2)),
      });
    }

    const shippingCharges = Math.max(0, Number(payload.shipping_charges ?? payload.shippingCharges ?? 0));
    const grandTotal = Number(Math.max(0, subtotal - totalDiscount + shippingCharges).toFixed(2));
    const paymentMode = String(payload.payment_mode || payload.paymentMode || 'COD').toUpperCase();
    const isPrepaid = ['PREPAID', 'RAZORPAY', 'UPI', 'CARD', 'ONLINE'].includes(paymentMode);
    const paymentTxnId = payload.payment_txn_id || payload.paymentTxnId || null;
    const paymentStatus = payload.payment_status
      ? String(payload.payment_status).toUpperCase()
      : isPrepaid
      ? paymentTxnId ? 'PAID' : 'PENDING'
      : 'COD_PENDING';
    const paidAmount = paymentStatus === 'PAID' ? grandTotal : 0;

    const seqRes = await client.query(`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM "OnlineOrder"`);
    const year = new Date().getFullYear();
    const orderNo = `ONL-${year}-${String(seqRes.rows[0].next_id).padStart(4, '0')}`;

    const ins = await client.query(
      `
        INSERT INTO "OnlineOrder" (
          order_no, idempotency_key, source_channel, customer_id, customer_name, customer_mobile, customer_email,
          delivery_address, items, subtotal, discount_amount, shipping_charges, tax_amount, grand_total,
          payment_mode, payment_status, payment_txn_id, paid_amount, order_status, special_instructions,
          "createdAt", "updatedAt"
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, 'PENDING_STORE_ASSIGNMENT', $19,
          NOW(), NOW()
        )
        RETURNING *
      `,
      [
        orderNo,
        idempotencyKey ? String(idempotencyKey) : null,
        String(payload.source_channel || payload.sourceChannel || 'WEBSITE').toUpperCase(),
        payload.customer_id ? Number(payload.customer_id) : null,
        String(payload.customer_name || payload.customerName || 'Online Customer').trim(),
        payload.customer_mobile || payload.customerMobile || null,
        payload.customer_email || payload.customerEmail || null,
        JSON.stringify(payload.delivery_address || payload.deliveryAddress || {}),
        JSON.stringify(normalizedItems),
        Number(subtotal.toFixed(2)),
        Number(totalDiscount.toFixed(2)),
        Number(shippingCharges.toFixed(2)),
        Number(totalTax.toFixed(2)),
        grandTotal,
        paymentMode,
        paymentStatus,
        paymentTxnId,
        paidAmount,
        payload.special_instructions || payload.specialInstructions || null,
      ]
    );

    const order = ins.rows[0];
    await recordHistory(client, {
      orderId: order.id,
      action: 'CREATED',
      previousStatus: null,
      newStatus: 'PENDING_STORE_ASSIGNMENT',
      actorId: actor?.id || null,
      actorName: actor?.name || order.customer_name,
      requestId,
    });
    await notifyPosBranch(client, {
      branchName: null,
      title: 'New Online Order',
      message: `${order.order_no} (${order.customer_name}) awaits store assignment.`,
      orderId: order.id,
    });

    await client.query('COMMIT');
    return { order, duplicate: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function listOnlineOrders({ query = {}, user = null, enforceBranchIsolation = false } = {}) {
  await ensureOnlineOrderSchema();
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit || query.pageSize, 10) || 20));
  const offset = (page - 1) * limit;

  const where = [];
  const params = [];

  // Strict branch isolation for POS or non-admin users
  const mustIsolate = enforceBranchIsolation || !isUnrestrictedAdmin(user);
  if (mustIsolate) {
    const requestedBranchId = query.branchId ? Number(query.branchId) : null;
    const effectiveBranchId = user?.branchId ? Number(user.branchId) : requestedBranchId;
    if (!effectiveBranchId) {
      return { items: [], total: 0, page, limit, totalPages: 1, summary: {} };
    }
    params.push(effectiveBranchId);
    where.push(`o.assigned_branch_id = $${params.length}`);
  } else if (query.branchId && String(query.branchId).toUpperCase() !== 'ALL') {
    const bId = Number(query.branchId);
    if (Number.isInteger(bId) && bId > 0) {
      params.push(bId);
      where.push(`o.assigned_branch_id = $${params.length}`);
    }
  }

  if (String(query.unassignedOnly || '').toLowerCase() === 'true') {
    where.push(`o.assigned_branch_id IS NULL`);
  }

  if (query.status && String(query.status).toUpperCase() !== 'ALL') {
    const st = String(query.status).toUpperCase();
    if (st === 'NEW') {
      where.push(`o.order_status IN ('ASSIGNED_TO_STORE')`);
    } else {
      params.push(st);
      where.push(`o.order_status = $${params.length}`);
    }
  }

  if (query.paymentMode && String(query.paymentMode).toUpperCase() !== 'ALL') {
    params.push(String(query.paymentMode).toUpperCase());
    where.push(`UPPER(o.payment_mode) = $${params.length}`);
  }

  if (query.paymentStatus && String(query.paymentStatus).toUpperCase() !== 'ALL') {
    params.push(String(query.paymentStatus).toUpperCase());
    where.push(`UPPER(o.payment_status) = $${params.length}`);
  }

  if (query.search && String(query.search).trim()) {
    params.push(`%${String(query.search).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(o.order_no ILIKE ${p} OR o.customer_name ILIKE ${p} OR COALESCE(o.customer_mobile, '') ILIKE ${p})`);
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.startDate || ''))) {
    params.push(String(query.startDate));
    where.push(`o."createdAt"::date >= $${params.length}::date`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.endDate || ''))) {
    params.push(String(query.endDate));
    where.push(`o."createdAt"::date <= $${params.length}::date`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRes = await crmPool.query(`SELECT COUNT(*)::int AS total FROM "OnlineOrder" o ${whereSql}`, params);
  const total = countRes.rows[0]?.total || 0;

  const listParams = [...params, limit, offset];
  const listRes = await crmPool.query(
    `
      SELECT o.*, b.code AS assigned_branch_code, b.address AS assigned_branch_address, b.city AS assigned_branch_city
      FROM "OnlineOrder" o
      LEFT JOIN "CrmBranch" b ON b.id = o.assigned_branch_id
      ${whereSql}
      ORDER BY o.id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
    `,
    listParams
  );

  const summaryScope = mustIsolate && user?.branchId ? `WHERE assigned_branch_id = ${Number(user.branchId)}` : '';
  const summaryRes = await crmPool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE order_status = 'PENDING_STORE_ASSIGNMENT')::int AS pending_assignment,
      COUNT(*) FILTER (WHERE order_status = 'ASSIGNED_TO_STORE')::int AS assigned,
      COUNT(*) FILTER (WHERE order_status IN ('ACCEPTED_BY_STORE', 'PREPARING', 'PACKED'))::int AS in_progress,
      COUNT(*) FILTER (WHERE order_status = 'READY_FOR_DISPATCH')::int AS ready_for_dispatch,
      COUNT(*) FILTER (WHERE order_status IN ('DELIVERED', 'COMPLETED'))::int AS completed,
      COUNT(*) FILTER (WHERE order_status IN ('CANCELLED', 'REJECTED'))::int AS cancelled
    FROM "OnlineOrder"
    ${summaryScope}
  `);

  return {
    items: listRes.rows,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    summary: summaryRes.rows[0] || {},
  };
}

async function getOnlineOrderById(id, { user = null, enforceBranchIsolation = false } = {}) {
  await ensureOnlineOrderSchema();
  const isNum = /^\d+$/.test(String(id));
  const res = await crmPool.query(
    `
      SELECT o.*, b.code AS assigned_branch_code, b.address AS assigned_branch_address, b.city AS assigned_branch_city, b.phone AS assigned_branch_phone
      FROM "OnlineOrder" o
      LEFT JOIN "CrmBranch" b ON b.id = o.assigned_branch_id
      WHERE ${isNum ? 'o.id = $1' : 'LOWER(o.order_no) = LOWER($1)'}
      LIMIT 1
    `,
    [isNum ? Number(id) : String(id)]
  );
  const order = res.rows[0];
  if (!order) return null;

  const mustIsolate = enforceBranchIsolation || !isUnrestrictedAdmin(user);
  if (mustIsolate && user?.branchId && Number(order.assigned_branch_id) !== Number(user.branchId)) {
    const err = new Error('Not authorized to access orders assigned to another branch');
    err.statusCode = 403;
    throw err;
  }

  const histRes = await crmPool.query(
    `SELECT * FROM "OnlineOrderAssignmentHistory" WHERE order_id = $1 ORDER BY id DESC`,
    [order.id]
  );

  return { order, history: histRes.rows };
}

async function assignOrderToStore(id, { branchId, reason = null, force = false } = {}, { actor = null, requestId = null } = {}) {
  await ensureOnlineOrderSchema();
  const targetBranchId = Number(branchId);
  if (!Number.isInteger(targetBranchId) || targetBranchId <= 0) {
    const err = new Error('Valid branchId is required');
    err.statusCode = 400;
    throw err;
  }

  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');
    const ordRes = await client.query(`SELECT * FROM "OnlineOrder" WHERE id = $1 FOR UPDATE`, [Number(id)]);
    const order = ordRes.rows[0];
    if (!order) {
      const err = new Error('Online order not found');
      err.statusCode = 404;
      throw err;
    }
    if (['COMPLETED', 'CANCELLED', 'DELIVERED'].includes(order.order_status)) {
      const err = new Error(`Cannot assign store when order status is ${order.order_status}`);
      err.statusCode = 400;
      throw err;
    }

    const brRes = await client.query(`SELECT id, code, name, active FROM "CrmBranch" WHERE id = $1 LIMIT 1`, [targetBranchId]);
    const branch = brRes.rows[0];
    if (!branch || !branch.active) {
      const err = new Error('Selected branch is inactive or does not exist');
      err.statusCode = 400;
      throw err;
    }

    const items = Array.isArray(order.items) ? order.items : [];
    const stockCheck = await checkOrderStockForBranch(client, items, branch.id);
    if (!stockCheck.ok && !force) {
      await client.query('ROLLBACK');
      const err = new Error('Insufficient stock in the selected branch for one or more items');
      err.statusCode = 409;
      err.details = { unavailable: stockCheck.unavailable, availability: stockCheck.availability };
      throw err;
    }

    const isReassignment = order.assigned_branch_id && Number(order.assigned_branch_id) !== branch.id;

    // Reserve stock on first assignment (prevent double reservation)
    if (!order.stock_reserved && stockCheck.ok) {
      for (const it of items) {
        if (it.variant_id) {
          await client.query(
            `UPDATE "CrmVariant" SET stock_qty = GREATEST(0, stock_qty - $1), "updatedAt" = NOW() WHERE id = $2`,
            [Number(it.qty || 1), Number(it.variant_id)]
          );
        }
      }
    }

    const upd = await client.query(
      `
        UPDATE "OnlineOrder"
        SET assigned_branch_id = $1,
            assigned_branch_name = $2,
            assigned_at = NOW(),
            assigned_by = $3,
            order_status = 'ASSIGNED_TO_STORE',
            stock_reserved = $4,
            "updatedAt" = NOW()
        WHERE id = $5
        RETURNING *
      `,
      [branch.id, branch.name, actor?.name || 'Admin', order.stock_reserved || stockCheck.ok, order.id]
    );

    await recordHistory(client, {
      orderId: order.id,
      fromBranchId: order.assigned_branch_id,
      fromBranchName: order.assigned_branch_name,
      toBranchId: branch.id,
      toBranchName: branch.name,
      action: isReassignment ? 'REASSIGNED' : 'ASSIGNED',
      previousStatus: order.order_status,
      newStatus: 'ASSIGNED_TO_STORE',
      reason: reason || (isReassignment ? 'Reassigned by CRM Admin' : 'Assigned by CRM Admin'),
      actorId: actor?.id || null,
      actorName: actor?.name || 'Admin',
      requestId,
    });

    await notifyPosBranch(client, {
      branchName: branch.name,
      title: `Order Assigned: ${order.order_no}`,
      message: `${order.customer_name} · ₹${order.grand_total} assigned to ${branch.name}.`,
      orderId: order.id,
    });

    await client.query('COMMIT');
    return { order: upd.rows[0], branch, stockCheck };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function updateOrderStatus(id, { status, reason = null } = {}, { actor = null, requestId = null, enforceBranchIsolation = false } = {}) {
  await ensureOnlineOrderSchema();
  const nextStatus = String(status || '').trim().toUpperCase();
  if (!ORDER_STATUSES.includes(nextStatus)) {
    const err = new Error(`Invalid order status: ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }
  if ((nextStatus === 'REJECTED' || nextStatus === 'CANCELLED') && !String(reason || '').trim()) {
    const err = new Error(`A reason is required when marking an order as ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }

  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');
    const ordRes = await client.query(`SELECT * FROM "OnlineOrder" WHERE id = $1 FOR UPDATE`, [Number(id)]);
    const order = ordRes.rows[0];
    if (!order) {
      const err = new Error('Online order not found');
      err.statusCode = 404;
      throw err;
    }

    const mustIsolate = enforceBranchIsolation || !isUnrestrictedAdmin(actor);
    if (mustIsolate && actor?.branchId && Number(order.assigned_branch_id) !== Number(actor.branchId)) {
      const err = new Error('Not authorized to update an order assigned to another branch');
      err.statusCode = 403;
      throw err;
    }

    const allowed = ALLOWED_TRANSITIONS[order.order_status] || [];
    if (!allowed.includes(nextStatus)) {
      const err = new Error(`Cannot transition order from ${order.order_status} to ${nextStatus}`);
      err.statusCode = 400;
      throw err;
    }

    const items = Array.isArray(order.items) ? order.items : [];
    let stockReserved = order.stock_reserved;
    let stockDeducted = order.stock_deducted;

    // Release reserved stock on cancel or reject
    if ((nextStatus === 'CANCELLED' || nextStatus === 'REJECTED') && order.stock_reserved && !order.stock_deducted) {
      for (const it of items) {
        if (it.variant_id) {
          await client.query(
            `UPDATE "CrmVariant" SET stock_qty = stock_qty + $1, "updatedAt" = NOW() WHERE id = $2`,
            [Number(it.qty || 1), Number(it.variant_id)]
          );
        }
      }
      stockReserved = false;
    }

    if (nextStatus === 'DISPATCHED' && stockReserved) {
      stockDeducted = true;
    }

    const upd = await client.query(
      `
        UPDATE "OnlineOrder"
        SET order_status = $1,
            rejection_reason = CASE WHEN $1 = 'REJECTED' THEN $2 ELSE rejection_reason END,
            cancel_reason = CASE WHEN $1 = 'CANCELLED' THEN $2 ELSE cancel_reason END,
            stock_reserved = $3,
            stock_deducted = $4,
            dispatched_at = CASE WHEN $1 = 'DISPATCHED' THEN NOW() ELSE dispatched_at END,
            delivered_at = CASE WHEN $1 = 'DELIVERED' THEN NOW() ELSE delivered_at END,
            "updatedAt" = NOW()
        WHERE id = $5
        RETURNING *
      `,
      [nextStatus, reason || null, stockReserved, stockDeducted, order.id]
    );

    await recordHistory(client, {
      orderId: order.id,
      fromBranchId: order.assigned_branch_id,
      fromBranchName: order.assigned_branch_name,
      toBranchId: order.assigned_branch_id,
      toBranchName: order.assigned_branch_name,
      action: nextStatus === 'ACCEPTED_BY_STORE' ? 'ACCEPTED' : nextStatus === 'REJECTED' ? 'REJECTED' : nextStatus === 'CANCELLED' ? 'CANCELLED' : 'STATUS_CHANGE',
      previousStatus: order.order_status,
      newStatus: nextStatus,
      reason: reason || null,
      actorId: actor?.id || null,
      actorName: actor?.name || 'POS Staff',
      requestId,
    });

    await client.query('COMMIT');
    return { order: upd.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function assignDeliveryAgent(id, { agentId, agentName } = {}, { actor = null, requestId = null } = {}) {
  await ensureOnlineOrderSchema();
  const client = await crmPool.connect();
  try {
    await client.query('BEGIN');
    const ordRes = await client.query(`SELECT * FROM "OnlineOrder" WHERE id = $1 FOR UPDATE`, [Number(id)]);
    const order = ordRes.rows[0];
    if (!order) {
      const err = new Error('Online order not found');
      err.statusCode = 404;
      throw err;
    }
    if (order.order_status !== 'READY_FOR_DISPATCH' && order.order_status !== 'DISPATCHED') {
      const err = new Error(`Order must be READY_FOR_DISPATCH before assigning a delivery agent (current: ${order.order_status})`);
      err.statusCode = 400;
      throw err;
    }

    const upd = await client.query(
      `
        UPDATE "OnlineOrder"
        SET delivery_agent_id = $1,
            delivery_agent_name = $2,
            delivery_status = 'ASSIGNED',
            order_status = 'DISPATCHED',
            dispatched_at = COALESCE(dispatched_at, NOW()),
            stock_deducted = CASE WHEN stock_reserved THEN true ELSE stock_deducted END,
            "updatedAt" = NOW()
        WHERE id = $3
        RETURNING *
      `,
      [agentId ? Number(agentId) : null, agentName || 'Delivery Agent', order.id]
    );

    await recordHistory(client, {
      orderId: order.id,
      fromBranchId: order.assigned_branch_id,
      fromBranchName: order.assigned_branch_name,
      toBranchId: order.assigned_branch_id,
      toBranchName: order.assigned_branch_name,
      action: 'DELIVERY_ASSIGNED',
      previousStatus: order.order_status,
      newStatus: 'DISPATCHED',
      reason: `Assigned to delivery agent: ${agentName || agentId}`,
      actorId: actor?.id || null,
      actorName: actor?.name || 'Admin',
      requestId,
    });

    await client.query('COMMIT');
    return { order: upd.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  ORDER_STATUSES,
  ALLOWED_TRANSITIONS,
  ensureOnlineOrderSchema,
  checkOrderStockForBranch,
  createOnlineOrder,
  listOnlineOrders,
  getOnlineOrderById,
  assignOrderToStore,
  updateOrderStatus,
  assignDeliveryAgent,
};
