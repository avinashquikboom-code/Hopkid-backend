/** Gift vouchers (CrmVoucher). The same voucher works at the till and in the online store. */
const { crm } = require('../../database');
const { badRequest, notFound } = require('../../common/http/errors');
const { money, todayIso } = require('../../common/utils/documentNumber');

const codeOf = (code) => String(code || '').trim();

const findVoucher = (code, tx = crm) =>
  tx.crmVoucher.findFirst({ where: { code: { equals: codeOf(code), mode: 'insensitive' } } });

const statusOf = (voucher) => {
  if (!voucher.active || voucher.status === 'CANCELLED') return 'CANCELLED';
  if (voucher.expiry_date && voucher.expiry_date.slice(0, 10) < todayIso()) return 'EXPIRED';
  if (voucher.balance_value <= 0 || voucher.status === 'REDEEMED') return 'REDEEMED';
  return voucher.status;
};

/** Returns the voucher when it can pay for a bill of this amount, with the amount it covers. */
async function checkVoucher(code, billAmount, tx = crm) {
  if (!codeOf(code)) throw badRequest('Enter a voucher code.');
  const voucher = await findVoucher(code, tx);
  if (!voucher) throw notFound('This gift voucher code is not valid.');
  const status = statusOf(voucher);
  if (status === 'EXPIRED') throw badRequest('This gift voucher has expired.');
  if (status === 'REDEEMED') throw badRequest('This gift voucher has already been used.');
  if (status !== 'ACTIVE') throw badRequest('This gift voucher is not active.');
  if (voucher.min_bill_amount > Number(billAmount || 0)) {
    throw badRequest(`This voucher needs a bill of at least ₹${voucher.min_bill_amount}.`);
  }
  return { voucher, applicableAmount: money(Math.min(voucher.balance_value, Math.max(0, Number(billAmount) || 0))) };
}

/** Takes the amount off the voucher. The row lock stops it from being spent twice at once. */
async function redeemVoucher(tx, code, billAmount, amount) {
  await tx.$queryRaw`SELECT id FROM "CrmVoucher" WHERE LOWER(code) = LOWER(${codeOf(code)}) FOR UPDATE`;
  const { voucher, applicableAmount } = await checkVoucher(code, billAmount, tx);
  const used = amount === undefined ? applicableAmount : money(amount);
  if (used > applicableAmount) throw badRequest(`Only ₹${applicableAmount} is left on this voucher.`);
  const balance = money(voucher.balance_value - used);
  await tx.crmVoucher.update({
    where: { id: voucher.id },
    data: { balance_value: balance, status: balance <= 0 ? 'REDEEMED' : 'ACTIVE' },
  });
  return { code: voucher.code, amount: used };
}

/** Puts money back when the bill or order is cancelled. */
async function refundVoucher(tx, code, amount) {
  if (!code || !(amount > 0)) return;
  const voucher = await findVoucher(code, tx);
  if (!voucher) return;
  await tx.crmVoucher.update({
    where: { id: voucher.id },
    data: { balance_value: { increment: amount }, status: voucher.status === 'REDEEMED' ? 'ACTIVE' : voucher.status },
  });
}

module.exports = { findVoucher, statusOf, checkVoucher, redeemVoucher, refundVoucher };
