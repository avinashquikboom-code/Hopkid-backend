/**
 * Sends a webhook. The address is typed in by staff, so it may only lead to the public internet:
 * the check runs on the address that is really connected to, after the name was looked up.
 */
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const { badRequest } = require('../../../common/http/errors');

const TIMEOUT_MS = 10000;

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4');
// Of IPv6 only the public range 2000::/3 is allowed, without the tunnels that can wrap a private IPv4.
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::', 32], ['2002::', 16]]) blocked.addSubnet(address, prefix, 'ipv6');

const isPublicAddress = (ip) => (net.isIPv4(ip) ? !blocked.check(ip, 'ipv4') : publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6'));

const PRIVATE = 'This address is not on the public internet, so it cannot be called.';

function assertPublicUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw badRequest('The webhook address is not valid.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw badRequest('The webhook address must start with https:// or http://.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? !isPublicAddress(host) : /(^|\.)localhost$/i.test(host)) throw badRequest(PRIVATE);
  return url;
}

/** Used in place of dns.lookup, so that the checked address is the one that is connected to. */
const publicLookup = (hostname, options, callback) =>
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return callback(new Error(PRIVATE));
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });

function authHeaders({ auth_type: type, auth_config: config }) {
  switch (String(type || 'NONE').toUpperCase()) {
    case 'BEARER':
      return { Authorization: `Bearer ${config.token || ''}` };
    case 'BASIC':
      return { Authorization: `Basic ${Buffer.from(`${config.username || ''}:${config.password || ''}`).toString('base64')}` };
    case 'API_KEY':
      return { [config.header || config.key || 'X-API-Key']: String(config.value || config.api_key || '') };
    default:
      return {};
  }
}

const request = (url, { method, headers, body }) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, { method, headers, lookup: publicLookup, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      // Redirects are not followed, and the answer itself is not needed.
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end(body);
  });

/** Never throws. Returns { status, response_status, duration_ms, error_message }. */
async function deliver(webhook, payload) {
  const started = Date.now();
  let responseStatus = 0;
  let error = null;
  try {
    const url = assertPublicUrl(webhook.url);
    const method = webhook.http_method || 'POST';
    const body = method === 'GET' ? undefined : JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json', ...webhook.headers, ...authHeaders(webhook), 'X-Hopkid-Event': webhook.event_type };
    if (body && webhook.secret) headers['X-Hopkid-Signature'] = `sha256=${crypto.createHmac('sha256', webhook.secret).update(body).digest('hex')}`;
    responseStatus = await request(url, { method, headers, body });
    if (responseStatus < 200 || responseStatus > 299) error = `The server answered with ${responseStatus}.`;
  } catch (err) {
    error = err.name === 'TimeoutError' || err.name === 'AbortError' ? 'The server did not answer in time.' : err.message;
  }
  return { status: error ? 'FAILED' : 'SUCCESS', response_status: responseStatus, duration_ms: Date.now() - started, error_message: error };
}

module.exports = { assertPublicUrl, isPublicAddress, deliver };
