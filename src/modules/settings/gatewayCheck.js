/** Asks a payment gateway whether the saved keys work. Nothing is charged. */
const { decrypt } = require('../../common/security/secretBox');

const TIMEOUT_MS = 10000;
const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

const REQUESTS = {
  razorpay: ({ publicKey, secret }) => ['https://api.razorpay.com/v1/payments?count=1', { Authorization: basic(publicKey, secret) }],
  stripe: ({ secret }) => ['https://api.stripe.com/v1/balance', { Authorization: `Bearer ${secret}` }],
  cashfree: ({ publicKey, secret, mode }) => [
    `https://${mode === 'live' ? 'api' : 'sandbox'}.cashfree.com/pg/orders/hopkid-key-check`,
    { 'x-client-id': publicKey, 'x-client-secret': secret, 'x-api-version': '2023-08-01' },
  ],
};

async function checkGateway(gateway) {
  const secret = decrypt(gateway.secretKeyEnc);
  if (!secret) return { ok: false, message: `Add the secret key of ${gateway.name} first.` };
  if (gateway.code !== 'stripe' && !gateway.publicKey) return { ok: false, message: `Add the key ID of ${gateway.name} first.` };
  const [url, headers] = REQUESTS[gateway.code]({ publicKey: gateway.publicKey, secret, mode: gateway.mode });
  try {
    const { status } = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (status === 401 || status === 403) return { ok: false, message: `${gateway.name} rejected the saved keys.` };
    // Cashfree answers 404 for the unknown order, which means that the keys were accepted.
    if (status < 400 || status === 404) return { ok: true, message: `${gateway.name} accepted the saved keys.` };
    return { ok: false, message: `${gateway.name} answered with an error (${status}). Please try again later.` };
  } catch {
    return { ok: false, message: `${gateway.name} could not be reached from the server.` };
  }
}

module.exports = { checkGateway };
