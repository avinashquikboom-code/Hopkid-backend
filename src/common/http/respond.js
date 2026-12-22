/** Envelope used by the storefront and the ecommerce admin: { success, message, data, meta? }. */
const ok = (res, data = null, { meta, message = 'OK', status = 200 } = {}) =>
  res.status(status).json({ success: true, message, data, ...(meta ? { meta } : {}) });

const created = (res, data, message = 'Created') => ok(res, data, { message, status: 201 });

/** Sends the { data, meta } that list services return. */
const okPage = (res, { data, meta }) => ok(res, data, { meta });

/** Passes errors of an async handler to the central error handler. */
const handle = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { ok, okPage, created, handle };
