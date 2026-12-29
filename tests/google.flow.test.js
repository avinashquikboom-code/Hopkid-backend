/** Sign-in with Google: hidden until the ecommerce admin sets it up, and only for people who are known. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { skip, startApi } = require('./support/api');

const stamp = Date.now().toString(36);
const CLIENT = '1234567890-abc123def.apps.googleusercontent.com';
const SETTINGS = '/admin/ecommerce/integrations/google_signin';
const KEYS = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const OTHER = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

const mail = (name) => `${name}.${stamp}@gmail.com`;
const token = (claims, { key = KEYS.privateKey, audience = CLIENT, issuer = 'https://accounts.google.com', expiresIn = '1h' } = {}) =>
  jwt.sign({ email_verified: true, ...claims }, key, { algorithm: 'RS256', keyid: 'k1', audience, issuer, expiresIn });

let api;
let crm;
let role;
const enter = (credential) => api.call('POST', '/crm/auth/google', { body: { credential, deviceName: 'HRM admin' } });
const save = (body) => api.call('PUT', SETTINGS, { token: api.tokens.admin, body });
const config = async () => (await api.must('GET', '/auth/google/config')).data;
const person = async (name, more = {}) =>
  (await api.must('POST', '/crm/users', { token: api.tokens.crm, body: { username: `${name}-${stamp}`, password: 'staff-pass-1', name, email: mail(name), roleId: role.id, ...more } })).item;

const realKeys = OAuth2Client.prototype.getFederatedSignonCertsAsync;
test.before(async () => {
  if (skip) return;
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({ certs: { k1: KEYS.publicKey } });
  api = await startApi();
  ({ crm } = require('../src/database'));
  role = await crm.crmRole.findUnique({ where: { name: 'HR Manager' } });
  await require('../src/database').main.ecomIntegration.deleteMany({ where: { provider: 'google_signin' } });
});
test.after(() => {
  OAuth2Client.prototype.getFederatedSignonCertsAsync = realKeys;
  return api?.stop();
});

test('it is off until a client ID is saved, and off again when it is switched off', { skip }, async () => {
  assert.deepEqual(await config(), { enabled: false, clientId: null });
  assert.equal((await enter(token({ sub: '1', email: mail('asha') }))).status, 404);
  for (const clientId of ['', 'abc', 'GOCSPX-secret']) assert.equal((await save({ config: { clientId } })).status, 400, clientId);
  assert.equal((await config()).enabled, false);
  assert.equal((await api.call('PUT', SETTINGS, { token: api.tokens.crm, body: { config: { clientId: CLIENT } } })).status, 401);

  const saved = await save({ config: { clientId: ` ${CLIENT} ` } });
  assert.equal(saved.body.data.status, 'CONNECTED');
  assert.deepEqual(await config(), { enabled: true, clientId: CLIENT });
  await api.must('PATCH', `${SETTINGS}/status`, { token: api.tokens.admin, body: { isEnabled: false } });
  assert.deepEqual(await config(), { enabled: false, clientId: null });
  assert.equal((await enter(token({ sub: '1', email: mail('asha') }))).status, 404);
  await api.must('PATCH', `${SETTINGS}/status`, { token: api.tokens.admin, body: { isEnabled: true } });
});

test('a known person signs in, and stays linked to that Google account', { skip }, async () => {
  const user = await person('asha');
  const sub = `asha-${stamp}`;
  const { status, body } = await enter(token({ sub, email: mail('asha').toUpperCase() }));
  assert.equal(status, 200);
  assert.equal(body.user.id, user.id);
  assert.equal(body.user.roleName, 'HR Manager');
  assert.equal((await api.must('GET', '/crm/auth/me', { token: body.token })).user.id, user.id);
  await api.must('POST', '/crm/auth/refresh', { body: { refreshToken: body.refreshToken } });

  // The address changed at Google, the person did not.
  assert.equal((await enter(token({ sub, email: `new.${mail('asha')}` }))).body.user.id, user.id);
  // Somebody else got the address.
  assert.equal((await enter(token({ sub: `other-${stamp}`, email: mail('asha') }))).status, 403);

  // A new address in the CRM ends the link.
  await api.must('PUT', `/crm/users/${user.id}`, { token: api.tokens.crm, body: { email: mail('asha2') } });
  assert.equal((await enter(token({ sub, email: mail('asha') }))).status, 403);
  assert.equal((await enter(token({ sub: `asha2-${stamp}`, email: mail('asha2') }))).status, 200);
});

test('strangers, inactive people and tills stay out, and no account is made', { skip }, async () => {
  const before = await crm.crmUser.count();
  assert.equal((await enter(token({ sub: 's', email: mail('stranger') }))).status, 403);
  assert.equal(await crm.crmUser.count(), before);

  const ravi = await person('ravi');
  await api.must('PATCH', `/crm/users/${ravi.id}/status`, { token: api.tokens.crm, body: { active: 0 } });
  const refused = await enter(token({ sub: `ravi-${stamp}`, email: mail('ravi') }));
  assert.equal(refused.status, 403);
  assert.match(refused.text, /inactive/);

  await person('till', { username: `store:${stamp}` });
  assert.equal((await enter(token({ sub: `till-${stamp}`, email: mail('till') }))).status, 403);
});

test('an underscore in an address only matches itself', { skip }, async () => {
  await person('meeraXrao');
  assert.equal((await enter(token({ sub: `m-${stamp}`, email: mail('meera_rao').toLowerCase(), hd: 'x.test' }))).status, 403);
});

test('only addresses that Google vouches for are trusted', { skip }, async () => {
  const email = `kiran-${stamp}@shop.test`;
  await person('kiran', { email });
  const sub = `kiran-${stamp}`;
  assert.equal((await enter(token({ sub, email }))).status, 403);
  assert.equal((await enter(token({ sub, email, hd: 'shop.test', email_verified: false }))).status, 403);
  assert.equal((await enter(token({ sub, email, hd: 'shop.test' }))).status, 200);
});

test('a token that is forged, old, or for another app is refused', { skip }, async () => {
  await person('dev');
  const claims = { sub: `dev-${stamp}`, email: mail('dev') };
  for (const options of [{ key: OTHER.privateKey }, { audience: '999-zzz.apps.googleusercontent.com' }, { issuer: 'https://evil.test' }, { expiresIn: '-2h' }]) {
    assert.equal((await enter(token(claims, options))).status, 401, JSON.stringify(Object.keys(options)));
  }
  assert.equal((await enter('nonsense')).status, 401);
  assert.equal((await enter({ a: 1 })).status, 400);
  assert.equal((await enter(token(claims))).status, 200);
});

test('when Google cannot be reached, the password is offered', { skip }, async () => {
  const keys = OAuth2Client.prototype.getFederatedSignonCertsAsync;
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => { throw new Error('offline'); };
  try {
    const res = await enter(token({ sub: 'x', email: mail('dev') }));
    assert.equal(res.status, 503);
    assert.match(res.text, /password/);
  } finally {
    OAuth2Client.prototype.getFederatedSignonCertsAsync = keys;
  }
});
