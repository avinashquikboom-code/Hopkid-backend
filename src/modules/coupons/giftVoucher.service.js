/** Gift vouchers as the website shows them. The amounts and rules are in voucher.service. */
const { crm } = require('../../database');
const { badRequest } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { checkVoucher } = require('./voucher.service');

const codeFrom = (body) => {
  const code = String(body?.code || body?.token || '').trim();
  if (!code) throw badRequest('Enter a gift voucher code.');
  return code;
};

async function verify(body) {
  const { voucher } = await checkVoucher(codeFrom(body), Number.MAX_SAFE_INTEGER);
  return {
    valid: true,
    publicId: String(voucher.id),
    code: voucher.code,
    name: voucher.title || voucher.style_name || 'Hopkid Gift Voucher',
    benefitAmount: voucher.balance_value,
    minOrderAmount: voucher.min_bill_amount,
    currency: 'INR',
    recipientName: '',
    expiryDate: voucher.expiry_date || '',
    status: 'ACTIVE',
  };
}

/** Staff pay cash rewards out by hand. The request waits for them and the voucher stays usable until then. */
async function requestCash(body) {
  const { voucher } = await checkVoucher(codeFrom(body), Number.MAX_SAFE_INTEGER);
  const { guardianMobile, notes } = parseFields(body, {
    guardianMobile: f.string({ required: true, max: 20, pattern: /(\d\D*){10}/, message: 'Please enter a valid 10-digit mobile number.' }),
    notes: f.string({ max: 1000, nullable: true }),
  });
  const collection = 'cash-reward-requests';
  const open = await crm.crmMasterRecord.findFirst({ where: { collection, code: voucher.code, active: 1 } });
  if (open) return { requestId: String(open.id), status: 'PENDING' };
  const request = await crm.crmMasterRecord.create({
    data: { collection, code: voucher.code, name: guardianMobile, data: { guardianMobile, notes: notes || null, amount: voucher.balance_value, status: 'PENDING' } },
  });
  await crm.crmNotification.create({
    data: { title: 'Cash reward requested', message: `${voucher.code} (₹${voucher.balance_value}) for ${guardianMobile}`, type: 'INFO' },
  });
  return { requestId: String(request.id), status: 'PENDING' };
}

module.exports = { verify, requestCash };
