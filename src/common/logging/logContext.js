const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');

const storage = new AsyncLocalStorage();
const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{6,128}$/;

const normalizeRequestId = (candidate) => {
  if (typeof candidate !== 'string') return crypto.randomUUID();
  const trimmed = candidate.trim();
  return REQUEST_ID_RE.test(trimmed) ? trimmed : crypto.randomUUID();
};

const runWithContext = (context, fn) => storage.run(context, fn);

const getContext = () => storage.getStore() || {};

const getRequestId = () => getContext().requestId || null;

module.exports = {
  normalizeRequestId,
  runWithContext,
  getContext,
  getRequestId,
};
