/**
 * Firebase Cloud Messaging for the ecommerce apps. The Firebase project and its service account are
 * set on the Integrations page of the admin panel (provider `fcm`), and saved encrypted.
 */
const jwt = require('jsonwebtoken');
const { main } = require('../../database');
const { decrypt } = require('../security/secretBox');

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CONCURRENCY = 10;
const UNREGISTERED = /UNREGISTERED|NOT_FOUND/;

let cache = { email: null, token: null, until: 0 };

/** Reads the saved Firebase settings. Answers null when they are missing or not usable. */
function readAccount(row) {
  const projectId = String(row?.publicConfig?.projectId || '').trim();
  const json = decrypt(row?.secretsEnc?.serviceAccountJson);
  if (!projectId || !json) return null;
  let account;
  try {
    account = JSON.parse(json);
  } catch {
    return null;
  }
  if (!account.client_email || !account.private_key) return null;
  return { projectId, account };
}

/** The Firebase settings, when the integration is switched on. Otherwise null: nothing is sent. */
async function loadConfig() {
  const row = await main.ecomIntegration.findUnique({ where: { provider: 'fcm' } });
  if (!row || !row.isEnabled) return null;
  return readAccount(row);
}

async function accessToken(account) {
  if (cache.email === account.client_email && cache.until > Date.now()) return cache.token;
  const assertion = jwt.sign({ scope: SCOPE }, account.private_key, { algorithm: 'RS256', issuer: account.client_email, audience: TOKEN_URL, expiresIn: '1h' });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Firebase refused the service account (${res.status})`);
  const body = await res.json();
  cache = { email: account.client_email, token: body.access_token, until: Date.now() + (body.expires_in - 120) * 1000 };
  return cache.token;
}

/** Checks the saved settings against Firebase by asking for an access token. */
async function checkConnection(row) {
  const parsed = readAccount(row);
  if (!parsed) return { verified: false, error: true, message: 'The Project ID or the service account JSON is missing or not readable. Paste the full JSON file from Firebase.' };
  if (parsed.account.project_id && parsed.account.project_id !== parsed.projectId) {
    return { verified: false, error: true, message: 'The Project ID does not match the service account.' };
  }
  try {
    await accessToken(parsed.account);
    return { verified: true, message: 'Firebase accepted the service account.' };
  } catch (err) {
    return { verified: false, error: true, message: err.message };
  }
}

async function sendOne(cfg, token, device, { title, body, deepLink }) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${cfg.projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token: device.token,
        notification: { title: String(title).slice(0, 200), body: String(body).slice(0, 500) },
        data: { deepLink: String(deepLink || '') },
        android: { priority: 'HIGH' },
        apns: { payload: { aps: { sound: 'default' } } },
      },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return { device, ok: true };
  const answer = await res.text();
  return { device, ok: false, gone: UNREGISTERED.test(answer), error: `Firebase answered ${res.status}` };
}

/** Sends one message to every device. Answers one result per device, in the same order. */
async function sendToDevices(cfg, devices, message) {
  const token = await accessToken(cfg.account);
  const results = [];
  for (let i = 0; i < devices.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(devices.slice(i, i + CONCURRENCY).map((d) => sendOne(cfg, token, d, message).catch((err) => ({ device: d, ok: false, error: err.message }))))));
  }
  return results;
}

module.exports = { loadConfig, checkConnection, sendToDevices };
