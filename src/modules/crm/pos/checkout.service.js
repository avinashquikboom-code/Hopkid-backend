/**
 * Till bills. The server works the total out again from the items, so the saved bill, the
 * customer's balances, the voucher and the stock always agree with each other.
 */
const { crm, crmTransaction } = require('../../../database');
const { badRequest, conflict, notFound } = require('../../../common/http/errors');
const { documentNumber, todayIso, money } = require('../../../common/utils/documentNumber');
const { f, parseFields } = require('../../../common/validators/fields');
const coupons = require('../../coupons/coupon.service');
const { redeemVoucher, refundVoucher } = require('../../coupons/voucher.service');
const stock = require('../../inventory/stock.service');
const loyalty = require('../../loyalty/loyalty.service');
const { validateEligibleSalesman } = require('../employees/employees.service');
const { checkStoreCoupon, storeCouponLines } = require('./storeCoupon.service');
const { openRegister } = require('./register.service');

const PAY_LATER = ['CREDIT', 'PAY_LATER'];
const PERCENT = { min: 0, max: 100, default: 0 };
const amount = f.number({ min: 0, default: 0 });
const text = (max) => f.string({ max, nullable: true });

const LINE_FIELDS = {
  variant_id: f.int({ min: 1, nullable: true }),
  qty: f.int({ min: 1, default: 1 }),
  discount_percent: f.number(PERCENT),
  additional_discount_percent: f.number(PERCENT),
  tax_rate: f.number(PERCENT),
  salesman_id: f.int({ min: 1, nullable: true }),
  // Another salesperson sold this one line. It wins over the salesperson of the bill.
  sold_by_id: f.int({ min: 1, nullable: true }),
};
const FIELDS = {
  branch_id: f.int({ min: 1, nullable: true }),
  customer_id: f.int({ min: 1, nullable: true }),
  customer_name: text(150),
  customer_mobile: text(20),
  salesman_id: f.int({ min: 1, nullable: true }),
  ref_no: text(100),
  notes: text(2000),
  due_date: text(20),
  due_notes: text(250),
  idempotency_key: text(120),
  payment_mode: f.string({ max: 30, default: 'CASH' }),
  flat_discount: amount,
  additional_charges: amount,
  coupon_code: text(60),
  coupon_discount: amount,
  voucher_code: text(60),
  voucher_amount: amount,
  redeemed_credits: amount,
  redeemed_loyalty: f.int({ min: 0, default: 0 }),
  payments: f.list({ of: { convert: (p) => parseFields(p, { payment_mode: f.string({ required: true, max: 30 }), amount: f.number({ required: true, min: 0 }) }) } }),
};

function readItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw badRequest('Cart is empty');
  if (rawItems.length > 300) throw badRequest('A bill can have at most 300 lines.');
  return rawItems.map((raw) => ({
    ...parseFields(raw, LINE_FIELDS),
    unit_cost: f.number({ min: 0 }).convert(raw?.unit_cost ?? raw?.selling_price ?? raw?.mrp ?? 0, 'price'),
    product_name: String(raw?.product_name || 'Item').slice(0, 200),
    item_code: raw?.item_code ?? null,
    barcode: raw?.barcode ?? null,
    mrp: Number(raw?.mrp) || 0,
  }));
}

/** Fills in what the database knows about the products and prices each line. */
function priceLines(items, variants) {
  return items.map((item) => {
    const variant = variants.get(item.variant_id);
    const gross = item.qty * item.unit_cost;
    const total = gross * (1 - item.discount_percent / 100) * (1 - item.additional_discount_percent / 100);
    return {
      ...item,
      ...(variant ? { product_name: variant.product_name, item_code: variant.item_code, barcode: variant.barcode, purchase_price: variant.purchase_price, stock_qty: variant.stock_qty } : {}),
      gross_amount: money(gross),
      net_amount: money(total),
      total: money(total),
      tax_amount: money(total - total / (1 + item.tax_rate / 100)),
    };
  });
}

/** How the money came in, as [{ payment_mode, amount }]. Change given back is taken off the cash. */
function readPayments({ payment_mode: mode, payments }, split, total) {
  if (PAY_LATER.includes(mode)) {
    const partialRows = (Array.isArray(payments) ? payments : [])
      .filter((p) => Number(p?.amount) > 0)
      .map((p) => ({ payment_mode: String(p.payment_mode || 'CASH').toUpperCase(), amount: money(Number(p.amount)) }))
      .filter((p) => p.amount > 0);
    const partialTotal = money(partialRows.reduce((sum, p) => sum + p.amount, 0));
    if (partialTotal > total) {
      throw badRequest(`Paid amount (₹${partialTotal}) cannot exceed the bill amount (₹${total}).`);
    }
    return partialRows;
  }
  if (mode !== 'MULTIPLE') return total > 0 ? [{ payment_mode: mode, amount: total }] : [];
  const given = payments?.length ? payments : Object.entries(split || {}).map(([key, value]) => ({ payment_mode: key, amount: Number(value) || 0 }));
  const rows = given.filter((p) => p.amount > 0).map((p) => ({ payment_mode: p.payment_mode.toUpperCase(), amount: money(p.amount) }));
  let change = money(rows.reduce((sum, p) => sum + p.amount, 0) - total);
  if (change > 0) {
    const cash = rows.find((p) => p.payment_mode === 'CASH');
    if (!cash || cash.amount < change) throw badRequest(`The payments are ₹${change} more than the bill.`);
    cash.amount = money(cash.amount - change);
    change = 0;
  }
  return rows.filter((p) => p.amount > 0);
}

async function findCustomer(tx, id) {
  if (!id) return null;
  await tx.$queryRaw`SELECT id FROM "CrmCustomer" WHERE id = ${id} FOR UPDATE`;
  const customer = await tx.crmCustomer.findUnique({ where: { id } });
  if (!customer) throw badRequest('Customer not found.');
  return customer;
}

/** Takes the coupon, credits, points and voucher off the bill and off the customer's balances. */
async function applyReductions(tx, { input, lines, customer, invoiceNo, start }) {
  let remaining = start;
  const used = { couponDiscount: 0, redeemedCredits: 0, redeemedLoyalty: 0, voucherAmount: 0 };
  const take = (key, wanted) => {
    used[key] = money(Math.min(wanted, remaining));
    remaining = money(remaining - used[key]);
    return used[key];
  };

  if (input.coupon_discount > 0) {
    const coupon = await checkStoreCoupon(tx, { code: input.coupon_code, lines: storeCouponLines(await withTaxonomy(tx, lines)), customerId: customer?.id });
    // The till shows the discount from when the code was entered. It may be lower than today's, never higher.
    if (input.coupon_discount > coupon.discountAmount + 0.01) throw badRequest(`Coupon ${coupon.code} gives ₹${coupon.discountAmount} on this bill. Please apply it again.`);
    used.coupon = { ...(await coupon.redeem(take('couponDiscount', input.coupon_discount), customer?.id)), code: coupon.code };
  }
  if (input.redeemed_credits > 0 || input.redeemed_loyalty > 0) {
    if (!customer) throw badRequest('Choose the customer whose credits or points are used.');
    if (input.redeemed_credits > customer.credit_balance) throw badRequest(`${customer.name} has only ₹${customer.credit_balance} of store credit.`);
    if (input.redeemed_loyalty > customer.loyalty_points) throw badRequest(`${customer.name} has only ${customer.loyalty_points} loyalty points.`);
    const credits = take('redeemedCredits', input.redeemed_credits);
    if (credits > 0) await tx.crmCustomer.update({ where: { id: customer.id }, data: { credit_balance: money(customer.credit_balance - credits) } });
    // One point is worth one rupee, and only whole points can be used.
    const points = Math.ceil(take('redeemedLoyalty', input.redeemed_loyalty));
    await loyalty.changePoints(tx, { customerId: customer.id, points: -points, type: 'REDEEMED', description: `Used on ${invoiceNo}`, referenceId: invoiceNo });
  }
  if (input.voucher_amount > 0) {
    const billAmount = lines.reduce((sum, l) => sum + l.total, 0);
    const value = take('voucherAmount', input.voucher_amount);
    if (value > 0) used.voucherCode = (await redeemVoucher(tx, input.voucher_code, billAmount, value)).code;
  }
  return { remaining, used };
}

/** The bill itself plus what is needed to undo it later, which is kept in `adjustments`. */
async function completeBill(tx, { input, body, lines, customer, branch, invoiceNo, user }) {
  const itemsTotal = lines.reduce((sum, l) => sum + l.total, 0);
  const start = Math.max(0, money(itemsTotal + input.additional_charges - input.flat_discount));
  const { remaining, used } = await applyReductions(tx, { input, lines, customer, invoiceNo, start });
  const total = Math.round(remaining);
  const payments = readPayments(input, body.adjustments?.splitPayment, total);
  const paid = money(payments.reduce((sum, p) => sum + p.amount, 0));
  const due = money(total - paid);

  const stockLines = lines.filter((l) => l.variant_id).map((l) => ({ variantId: l.variant_id, qty: l.qty }));
  const taken = stockLines.length
    ? await stock.sellStock(tx, { lines: stockLines, branch, info: { reference: invoiceNo, referenceType: 'INVOICE', actor: user.name } })
    : new Map();

  const register = await openRegister(tx, branch);
  const cash = payments.filter((p) => p.payment_mode === 'CASH').reduce((sum, p) => sum + p.amount, 0);
  if (register && cash) await tx.crmPosRegister.update({ where: { id: register.id }, data: { expected_cash: { increment: cash } } });

  let earned = 0;
  if (customer) {
    earned = await loyalty.earn(tx, { customerId: customer.id, amount: total, referenceId: invoiceNo });
    await tx.crmCustomer.update({
      where: { id: customer.id },
      data: {
        total_purchase: { increment: total }, due_payment: { increment: due }, last_bill_no: invoiceNo, last_bill_amount: total, last_visited: todayIso(), preferred_payment_mode: input.payment_mode,
      },
    });
  }

  const isPayLater = PAY_LATER.includes(input.payment_mode) || due > 0;
  const dueDate = input.due_date ? String(input.due_date).trim() : null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw badRequest('Due date must be in YYYY-MM-DD format.');
  }
  const dueNotes = input.due_notes ? String(input.due_notes).trim().slice(0, 250) : null;

  const gross = lines.reduce((sum, l) => sum + l.gross_amount, 0);
  return {
    total_amount: total,
    paid_amount: paid,
    due_amount: due,
    payment_status: due <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'DUE',
    status: 'COMPLETED',
    register_id: register?.id ?? null,
    adjustments: {
      ...body.adjustments,
      ...used,
      additionalCharges: input.additional_charges,
      flatDiscount: input.flat_discount,
      roundOff: money(total - remaining),
      gross_total: money(gross),
      discount_total: money(gross - itemsTotal + input.flat_discount + used.couponDiscount),
      tax_total: money(lines.reduce((sum, l) => sum + l.tax_amount, 0)),
      payments,
      loyaltyEarned: earned,
      stockTaken: [...taken].filter(([, qty]) => qty > 0).map(([variantId, qty]) => ({ variantId, qty })),
      ...(isPayLater ? { isPayLater: true, dueDate: dueDate || body.adjustments?.dueDate || null, dueNotes: dueNotes || body.adjustments?.dueNotes || null } : {}),
      ...(input.idempotency_key ? { idempotencyKey: input.idempotency_key } : {}),
    },
  };
}

/** A held bill only remembers what was typed in. Nothing is sold until it is billed. */
function holdBill({ input, body, lines }) {
  const itemsTotal = lines.reduce((sum, l) => sum + l.total, 0);
  const total = Math.max(0, itemsTotal + input.additional_charges - input.flat_discount);
  return { total_amount: money(total), payment_status: 'HOLD', status: 'HOLD', adjustments: body.adjustments || {} };
}

/** Coupons can be limited to categories and brands. */
async function withTaxonomy(tx, lines) {
  const variants = await tx.crmVariant.findMany({
    where: { id: { in: lines.filter((l) => l.variant_id).map((l) => l.variant_id) } }, select: { id: true, product: { select: { category_id: true, brand_id: true } } },
  });
  const products = new Map(variants.map((v) => [v.id, v.product]));
  return lines.map((l) => ({ ...l, ...products.get(l.variant_id) }));
}

/** The names of the people who sold single lines, checked like the salesperson of the bill. */
async function lineSellers(items, branchId) {
  const sellers = new Map();
  for (const id of new Set(items.map((i) => i.sold_by_id).filter(Boolean))) {
    const { valid, error, salesman } = await validateEligibleSalesman(id, branchId);
    if (!valid) throw badRequest(error);
    sellers.set(id, salesman);
  }
  return sellers;
}

async function checkout(body, user) {
  const onlineOrderRef = body?.online_order_id ?? body?.onlineOrderId ?? null;
  const orderType = String(body?.order_type || '').trim().toUpperCase();
  const isHold = body.hold === true || String(body.status).toUpperCase() === 'HOLD';

  // Never allow an imported E-commerce online order to create a duplicate Walk-in POS invoice or payment.
  if (!isHold && (orderType === 'ONLINE_ORDER' || onlineOrderRef)) {
    throw conflict('Payment and discounts are managed through the original E-commerce order. Process this order via Online Order fulfillment actions to avoid duplicate sales, invoices, or payments.');
  }
  const refNo = String(body?.ref_no || '').trim();
  if (!isHold && /^ONL-/i.test(refNo)) {
    const existingOnline = await crm.onlineOrder.findFirst({
      where: { order_no: { equals: refNo, mode: 'insensitive' } },
      select: { id: true, order_no: true },
    });
    if (existingOnline) {
      throw conflict(`Order ${existingOnline.order_no} is an E-commerce online order. Payment and discounts are managed through the original E-commerce order.`);
    }
  }

  const items = readItems(body?.items);
  const input = parseFields({ ...body, salesman_id: body.salesman_id ?? body.salesmanId }, FIELDS);
  input.payment_mode = input.payment_mode.toUpperCase();

  if (!isHold && !input.salesman_id) {
    throw badRequest('Please select a salesman first.');
  }
  let salesman = null;
  if (input.salesman_id) {
    const checked = await validateEligibleSalesman(input.salesman_id, input.branch_id);
    if (!checked.valid) throw badRequest(checked.error);
    salesman = checked.salesman;
  }
  const sellers = await lineSellers(items, input.branch_id);

  return crmTransaction(async (tx) => {
    const branch = await stock.resolveBranch(tx, input.branch_id || user.branchId);
    if (input.idempotency_key) {
      // Written so that the index of migration 0012 is used. With ORDER BY and LIMIT the database would walk through all bills.
      const saved = await tx.$queryRaw`SELECT id FROM "CrmInvoice" WHERE branch_id = ${branch.id} AND adjustments->>'idempotencyKey' = ${input.idempotency_key}`;
      if (saved.length) return tx.crmInvoice.findUnique({ where: { id: Math.min(...saved.map((s) => s.id)) } });
    }
    const variants = await stock.lockVariants(tx, items.filter((i) => i.variant_id).map((i) => i.variant_id));
    const lines = priceLines(items, variants).map(({ sold_by_id: soldBy, ...l }) => ({
      ...l,
      salesman_id: salesman?.id ?? l.salesman_id ?? null,
      ...(soldBy ? { sold_by_id: soldBy, salesman_id: soldBy, salesman_name: sellers.get(soldBy).name } : {}),
    }));
    const customer = await findCustomer(tx, input.customer_id);
    if (!isHold && PAY_LATER.includes(input.payment_mode)) {
      if (!customer && (!input.customer_name || !input.customer_mobile)) {
        throw badRequest('Please select a customer with name and mobile number for Pay Later bills.');
      }
    }
    const invoiceNo = documentNumber(isHold ? 'HOLD' : 'INV');
    const bill = isHold ? holdBill({ input, body, lines }) : await completeBill(tx, { input, body, lines, customer, branch, invoiceNo, user });
    const mergedNotes = [input.notes, input.due_notes].filter((s) => s && String(s).trim()).map((s) => String(s).trim()).join(' | ') || null;
    return tx.crmInvoice.create({
      data: {
        ...bill,
        invoice_no: invoiceNo,
        invoice_date: todayIso(),
        customer_id: customer?.id ?? null,
        customer_name: input.customer_name || customer?.name || 'Walk-in Customer',
        customer_mobile: input.customer_mobile || customer?.mobile || null,
        salesman_id: salesman?.id ?? null,
        salesman_code: salesman?.employeeCode ?? null,
        salesman_name: salesman?.name ?? null,
        branch_id: branch.id,
        branch_name: branch.name,
        created_by_id: user.id,
        created_by_name: user.name || user.username,
        ref_no: input.ref_no,
        notes: mergedNotes,
        payment_mode: isHold ? 'HOLD' : input.payment_mode,
        items: lines,
      },
    });
  });
}

async function lockInvoice(tx, id) {
  await tx.$queryRaw`SELECT id FROM "CrmInvoice" WHERE id = ${id} FOR UPDATE`;
  const invoice = await tx.crmInvoice.findUnique({ where: { id } });
  if (!invoice) throw notFound('Invoice not found');
  return invoice;
}

/** Undoes everything the bill did: stock, balances, coupon, voucher and the cash in the open register. */
async function reverseBill(tx, invoice, user) {
  const done = invoice.adjustments || {};
  const branch = await stock.resolveBranch(tx, invoice.branch_id);
  // Bills from before this was recorded give back what is on their lines.
  const lines = done.stockTaken ?? (invoice.items || []).filter((i) => Number(i.variant_id) > 0).map((i) => ({ variantId: Number(i.variant_id), qty: Number(i.qty) || 1 }));
  const known = new Set((await tx.crmVariant.findMany({ where: { id: { in: lines.map((l) => l.variantId) } }, select: { id: true } })).map((v) => v.id));
  const returned = lines.filter((l) => known.has(l.variantId));
  if (returned.length) {
    await stock.addStock(tx, {
      lines: returned, branch, info: { type: stock.MOVEMENT.RETURN_RESTOCKED, reference: invoice.invoice_no, referenceType: 'INVOICE', reason: 'Bill cancelled', actor: user.name },
    });
  }

  await refundVoucher(tx, done.voucherCode, done.voucherAmount);
  if (done.coupon?.redemptionId) await coupons.reverseRedemption(tx, { id: done.coupon.redemptionId });
  if (done.coupon?.recordId) {
    await tx.$executeRaw`
      UPDATE "CrmMasterRecord" SET data = jsonb_set(data, '{used_count}', to_jsonb(GREATEST(0, COALESCE((data->>'used_count')::int, 0) - 1)))
      WHERE id = ${done.coupon.recordId}`;
  }

  const customer = invoice.customer_id ? await findCustomer(tx, invoice.customer_id).catch(() => null) : null;
  if (customer) {
    const points = Math.max(-customer.loyalty_points, Math.ceil(done.redeemedLoyalty || 0) - (done.loyaltyEarned || 0));
    await loyalty.changePoints(tx, { customerId: customer.id, points, type: 'ADJUSTED', description: `${invoice.invoice_no} was cancelled`, referenceId: invoice.invoice_no });
    // Older bills were never added to the customer's totals.
    if (done.payments) {
      await tx.crmCustomer.update({
        where: { id: customer.id },
        data: {
          credit_balance: money(customer.credit_balance + (done.redeemedCredits || 0)),
          total_purchase: money(Math.max(0, customer.total_purchase - invoice.total_amount)),
          due_payment: money(Math.max(0, customer.due_payment - invoice.due_amount)),
        },
      });
    }
  }

  const cash = (done.payments || []).filter((p) => p.payment_mode === 'CASH').reduce((sum, p) => sum + p.amount, 0);
  if (cash && invoice.register_id) {
    await tx.crmPosRegister.updateMany({ where: { id: invoice.register_id, status: 'OPEN' }, data: { expected_cash: { decrement: cash } } });
  }
}

const cancelInvoice = (id, reason, user) =>
  crmTransaction(async (tx) => {
    const invoice = await lockInvoice(tx, id);
    if (invoice.status === 'CANCELLED') throw badRequest('Invoice is already cancelled');
    if (invoice.status !== 'HOLD') await reverseBill(tx, invoice, user);
    return tx.crmInvoice.update({
      where: { id },
      data: { status: 'CANCELLED', payment_status: 'CANCELLED', cancel_reason: reason, cancelled_by: user.name || user.username, cancelled_at: new Date() },
    });
  });

/** A later payment on a bill that is not paid in full. */
const receivePayment = (id, body, user) =>
  crmTransaction(async (tx) => {
    const input = parseFields(body, { amount: f.number({ required: true, min: 0.01 }), payment_mode: f.string({ max: 30, default: 'CASH' }), reference_no: text(100) });
    const invoice = await lockInvoice(tx, id);
    if (['CANCELLED', 'HOLD'].includes(invoice.status)) throw conflict(`This bill is ${invoice.status === 'HOLD' ? 'on hold' : 'cancelled'}.`);
    if (invoice.due_amount <= 0) throw conflict('This bill is already paid.');
    if (input.amount > invoice.due_amount) throw badRequest(`Only ₹${invoice.due_amount} is due on this bill.`);
    const mode = input.payment_mode.toUpperCase();
    const due = money(invoice.due_amount - input.amount);
    const branch = await stock.resolveBranch(tx, user.branchId || invoice.branch_id);
    const register = mode === 'CASH' ? await openRegister(tx, branch) : null;
    if (register) await tx.crmPosRegister.update({ where: { id: register.id }, data: { expected_cash: { increment: input.amount } } });
    if (invoice.customer_id) {
      await tx.$executeRaw`UPDATE "CrmCustomer" SET due_payment = GREATEST(0, due_payment - ${input.amount}) WHERE id = ${invoice.customer_id}`;
    }
    await tx.crmPayment.create({
      data: {
        payment_no: documentNumber('PAY'),
        payment_date: todayIso(),
        txn_type: 'PAYMENT_RECEIVED',
        party_name: invoice.customer_name,
        payment_mode: mode,
        amount: input.amount,
        reference_no: input.reference_no ?? invoice.invoice_no,
        branch_id: branch.id,
        invoice_id: invoice.id,
      },
    });
    return tx.crmInvoice.update({
      where: { id }, data: { paid_amount: money(invoice.paid_amount + input.amount), due_amount: due, payment_status: due <= 0 ? 'PAID' : 'PARTIAL' },
    });
  });

module.exports = { checkout, cancelInvoice, receivePayment };
