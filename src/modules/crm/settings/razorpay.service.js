/**
 * Razorpay Integration Service (Test Mode & Live Mode)
 * Stores separate encrypted credentials for Test and Live environments in CrmSetting.
 * Never exposes secrets to frontend APIs or logs, and never falls back between environments.
 */
const { crm } = require('../../../database');
const { ApiError, badRequest } = require('../../../common/http/errors');
const { encrypt, decrypt, mask } = require('../../../common/security/secretBox');

const SETTING_KEY = 'razorpay_integration';
const TIMEOUT_MS = 10000;

const defaultState = () => ({
  environment: 'test',
  enabled: false,
  test: {
    keyId: '',
    keySecretEnc: null,
  },
  live: {
    keyId: '',
    keySecretEnc: null,
  },
  lastTestAt: null,
  lastTestEnv: null,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: null,
  successCount: 0,
  failureCount: 0,
});

function normalizeStored(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  return {
    environment: raw.environment === 'live' ? 'live' : 'test',
    enabled: Boolean(raw.enabled),
    test: {
      keyId: typeof raw.test?.keyId === 'string' ? raw.test.keyId.trim() : '',
      keySecretEnc: typeof raw.test?.keySecretEnc === 'string' ? raw.test.keySecretEnc : null,
    },
    live: {
      keyId: typeof raw.live?.keyId === 'string' ? raw.live.keyId.trim() : '',
      keySecretEnc: typeof raw.live?.keySecretEnc === 'string' ? raw.live.keySecretEnc : null,
    },
    lastTestAt: raw.lastTestAt || null,
    lastTestEnv: raw.lastTestEnv === 'live' ? 'live' : raw.lastTestEnv === 'test' ? 'test' : null,
    lastSuccessAt: raw.lastSuccessAt || null,
    lastErrorAt: raw.lastErrorAt || null,
    lastError: raw.lastError || null,
    successCount: Number.isFinite(Number(raw.successCount)) ? Number(raw.successCount) : 0,
    failureCount: Number.isFinite(Number(raw.failureCount)) ? Number(raw.failureCount) : 0,
  };
}

async function readStored() {
  const row = await crm.crmSetting.findUnique({ where: { key: SETTING_KEY } });
  return normalizeStored(row?.value);
}

async function writeStored(next) {
  await crm.crmSetting.upsert({
    where: { key: SETTING_KEY },
    create: { key: SETTING_KEY, value: next },
    update: { value: next },
  });
  return next;
}

function resolveStatus(stored) {
  const active = stored[stored.environment];
  const hasSecret = Boolean(active?.keySecretEnc && decrypt(active.keySecretEnc));
  const hasKeyId = Boolean(active?.keyId);
  if (!hasKeyId || !hasSecret) return 'CONFIGURATION_MISSING';
  if (!stored.enabled) return 'DISABLED';
  if (stored.lastErrorAt && (!stored.lastSuccessAt || new Date(stored.lastErrorAt) > new Date(stored.lastSuccessAt))) {
    return 'AUTH_FAILED';
  }
  if (stored.lastSuccessAt) return 'CONNECTED';
  return 'CONFIGURATION_MISSING';
}

function toPublicConfig(stored) {
  const testHasSecret = Boolean(stored.test.keySecretEnc && decrypt(stored.test.keySecretEnc));
  const liveHasSecret = Boolean(stored.live.keySecretEnc && decrypt(stored.live.keySecretEnc));
  const activeEnv = stored.environment;
  const activeKeyId = stored[activeEnv].keyId || '';
  const activeHasSecret = activeEnv === 'live' ? liveHasSecret : testHasSecret;

  return {
    provider: 'Razorpay',
    category: 'Payments',
    environment: activeEnv,
    enabled: stored.enabled,
    activeKeyId,
    activeHasKeySecret: activeHasSecret,
    testKeyId: stored.test.keyId,
    hasTestKeySecret: testHasSecret,
    testKeySecretMasked: testHasSecret ? mask(stored.test.keySecretEnc) : null,
    liveKeyId: stored.live.keyId,
    hasLiveKeySecret: liveHasSecret,
    liveKeySecretMasked: liveHasSecret ? mask(stored.live.keySecretEnc) : null,
    connectionStatus: resolveStatus(stored),
    lastTestAt: stored.lastTestAt,
    lastTestEnv: stored.lastTestEnv,
    lastSuccessAt: stored.lastSuccessAt,
    lastErrorAt: stored.lastErrorAt,
    lastError: stored.lastError,
    successCount: stored.successCount,
    failureCount: stored.failureCount,
  };
}

function validateKeyId(envName, keyId) {
  if (!keyId) return;
  if (envName === 'test' && !keyId.startsWith('rzp_test_')) {
    throw badRequest('Razorpay Test Key ID must start with "rzp_test_".');
  }
  if (envName === 'live' && !keyId.startsWith('rzp_live_')) {
    throw badRequest('Razorpay Live Key ID must start with "rzp_live_".');
  }
}

async function getRazorpayConfigPublic() {
  return toPublicConfig(await readStored());
}

async function saveRazorpayConfig(input = {}) {
  const current = await readStored();
  const next = {
    ...current,
    test: { ...current.test },
    live: { ...current.live },
  };

  if (input.environment !== undefined) {
    if (input.environment !== 'test' && input.environment !== 'live') {
      throw badRequest('Environment must be "test" or "live".');
    }
    next.environment = input.environment;
  }

  if (input.enabled !== undefined) {
    next.enabled = Boolean(input.enabled);
  }

  // Test credentials (leave secret blank to retain existing)
  if (input.testKeyId !== undefined) {
    const val = String(input.testKeyId).trim();
    validateKeyId('test', val);
    next.test.keyId = val;
  }
  if (typeof input.testKeySecret === 'string' && input.testKeySecret.trim() !== '') {
    next.test.keySecretEnc = encrypt(input.testKeySecret.trim());
  }

  // Live credentials (leave secret blank to retain existing)
  if (input.liveKeyId !== undefined) {
    const val = String(input.liveKeyId).trim();
    validateKeyId('live', val);
    next.live.keyId = val;
  }
  if (typeof input.liveKeySecret === 'string' && input.liveKeySecret.trim() !== '') {
    next.live.keySecretEnc = encrypt(input.liveKeySecret.trim());
  }

  await writeStored(next);
  return toPublicConfig(next);
}

async function switchRazorpayEnvironment({ environment, confirmed }) {
  if (environment !== 'test' && environment !== 'live') {
    throw badRequest('Environment must be "test" or "live".');
  }
  if (environment === 'live' && !confirmed) {
    throw badRequest('Explicit confirmation is required before switching Razorpay to Live Mode.');
  }
  const current = await readStored();
  const target = current[environment];
  const hasSecret = Boolean(target.keySecretEnc && decrypt(target.keySecretEnc));
  if (!target.keyId || !hasSecret) {
    throw badRequest(
      `Configure Razorpay ${environment === 'live' ? 'Live' : 'Test'} Key ID and Key Secret before switching to ${environment === 'live' ? 'Live' : 'Test'} Mode.`
    );
  }
  const next = { ...current, environment };
  await writeStored(next);
  return toPublicConfig(next);
}

async function testRazorpayConnection({ environment } = {}) {
  const current = await readStored();
  const targetEnv = environment === 'live' ? 'live' : environment === 'test' ? 'test' : current.environment;
  const creds = current[targetEnv];
  const keyId = creds.keyId;
  const keySecret = creds.keySecretEnc ? decrypt(creds.keySecretEnc) : null;

  if (!keyId || !keySecret) {
    throw badRequest(
      `Razorpay ${targetEnv === 'live' ? 'Live' : 'Test'} Key ID and Key Secret are required before testing.`
    );
  }
  validateKeyId(targetEnv, keyId);

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const now = new Date().toISOString();
  let response;
  try {
    response = await fetch('https://api.razorpay.com/v1/payments?count=1', {
      method: 'GET',
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const msg = err?.name === 'TimeoutError'
      ? 'Razorpay API timed out. Please try again.'
      : 'Unable to reach Razorpay API from the server.';
    const failed = {
      ...current,
      lastTestAt: now,
      lastTestEnv: targetEnv,
      lastErrorAt: now,
      lastError: msg,
      failureCount: current.failureCount + 1,
    };
    await writeStored(failed);
    throw new ApiError(502, msg);
  }

  if (response.ok) {
    const updated = {
      ...current,
      lastTestAt: now,
      lastTestEnv: targetEnv,
      lastSuccessAt: now,
      lastError: null,
      successCount: current.successCount + 1,
    };
    await writeStored(updated);
    return {
      success: true,
      environment: targetEnv,
      message: `Razorpay ${targetEnv === 'live' ? 'Live' : 'Test'} Mode connection verified successfully.`,
      config: toPublicConfig(updated),
    };
  }

  let rzpError = '';
  try {
    const body = await response.json();
    rzpError = body?.error?.description || body?.error?.code || '';
  } catch {
    rzpError = '';
  }
  const msg = rzpError
    ? `Razorpay (${response.status}): ${rzpError}`
    : response.status === 401 || response.status === 403
      ? `Razorpay rejected the ${targetEnv === 'live' ? 'Live' : 'Test'} Mode credentials.`
      : `Razorpay returned HTTP ${response.status}.`;

  const failed = {
    ...current,
    lastTestAt: now,
    lastTestEnv: targetEnv,
    lastErrorAt: now,
    lastError: msg,
    failureCount: current.failureCount + 1,
  };
  await writeStored(failed);
  throw upstreamError(msg);
}

/**
 * Returns active credentials strictly for the configured environment.
 * Never falls back between Live and Test.
 */
async function getActiveRazorpayCredentials() {
  const stored = await readStored();
  if (!stored.enabled) {
    throw badRequest('Razorpay integration is disabled.');
  }
  const envName = stored.environment;
  const creds = stored[envName];
  const keySecret = creds.keySecretEnc ? decrypt(creds.keySecretEnc) : null;
  if (!creds.keyId || !keySecret) {
    throw badRequest(`Razorpay ${envName === 'live' ? 'Live' : 'Test'} Mode credentials are incomplete.`);
  }
  return {
    environment: envName,
    isTest: envName === 'test',
    keyId: creds.keyId,
    keySecret,
  };
}

module.exports = {
  SETTING_KEY,
  getRazorpayConfigPublic,
  saveRazorpayConfig,
  switchRazorpayEnvironment,
  testRazorpayConnection,
  getActiveRazorpayCredentials,
};
