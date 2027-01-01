/**
 * Push messages to phones through Firebase Cloud Messaging. Without FIREBASE_SERVICE_ACCOUNT nothing
 * is sent, and people see their messages when they open the app.
 *
 * Every notification is a row that waits for its push. So a message is never sent for something that
 * was rolled back, and none is lost when the server restarts.
 */
const jwt = require('jsonwebtoken');
const env = require('../../../config/env');
const { crm, crmPool } = require('../../../database');
const { logger } = require('../../../common/logging');

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const BATCH = 200;
const GONE = /UNREGISTERED|INVALID_ARGUMENT|NOT_FOUND/;

const account = env.firebaseServiceAccount;
const isPushReady = () => Boolean(account);

let access = { token: null, until: 0 };
async function accessToken() {
  if (access.until > Date.now()) return access.token;
  const assertion = jwt.sign({ scope: SCOPE }, account.private_key, { algorithm: 'RS256', issuer: account.client_email, audience: TOKEN_URL, expiresIn: '1h' });
  const res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Firebase refused the service account (${res.status})`);
  const body = await res.json();
  access = { token: body.access_token, until: Date.now() + (body.expires_in - 120) * 1000 };
  return access.token;
}

/** Answers true when the phone took it. A phone that no longer has the app is forgotten. */
async function sendTo(device, { title, body, data = {} }) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token: device.token, notification: { title, body: body.slice(0, 500) }, data, android: { priority: 'HIGH', notification: { channel_id: 'hopkid' } }, apns: { payload: { aps: { sound: 'default' } } } } }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return true;
  const answer = await res.text();
  if (GONE.test(answer)) await crm.hrDevice.deleteMany({ where: { id: device.id } });
  else logger.warn('A push message was refused', { category: 'HR', status: res.status });
  return false;
}

/** Sends what waits. Messages older than two hours are no news any more and only stay in the app. */
async function pushWaiting() {
  if (!isPushReady()) return 0;
  const { rows } = await crmPool.query(
    `UPDATE "HrNotification" SET pushed_at = now() WHERE id IN (
       SELECT id FROM "HrNotification" WHERE pushed_at IS NULL AND "createdAt" > now() - interval '2 hours' ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
     ) RETURNING id, employee_id, title, body, category, target_type, target_id`);
  if (!rows.length) return 0;
  const people = await crm.crmEmployee.findMany({ where: { id: { in: rows.map((r) => r.employee_id) }, user: { active: 1 } }, select: { id: true, user: { select: { hrDevices: true } } } });
  const devices = new Map(people.map((p) => [p.id, p.user.hrDevices]));
  const text = (value) => String(value ?? '');
  const results = await Promise.allSettled(rows.flatMap((row) => (devices.get(row.employee_id) || []).map((device) =>
    sendTo(device, { title: row.title, body: row.body, data: { id: text(row.id), category: row.category, type: text(row.target_type), target: text(row.target_id), ...(row.target_id ? { entityId: text(row.target_id) } : {}) } }))));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) logger.warn('Push messages could not be sent', { category: 'HR', errorMessage: failed.reason.message });
  return rows.length === BATCH ? rows.length + (await pushWaiting()) : rows.length;
}

let timer = null;
/** Sends soon after the transaction that wrote the message has ended. */
function pushSoon() {
  if (!isPushReady() || timer) return;
  timer = setTimeout(() => {
    timer = null;
    pushWaiting().catch((err) => logger.warn('Push messages could not be sent', { category: 'HR', errorMessage: err.message }));
  }, 1500);
  timer.unref();
}

async function testPush(user) {
  const devices = await crm.hrDevice.findMany({ where: { user_id: user.id } });
  if (!isPushReady()) return { configured: false, devices: devices.length, sent: 0 };
  const sent = await Promise.all(devices.map((device) => sendTo(device, { title: 'HopKid', body: 'Push messages work.' })));
  return { configured: true, devices: devices.length, sent: sent.filter(Boolean).length };
}

module.exports = { isPushReady, pushWaiting, pushSoon, testPush };
