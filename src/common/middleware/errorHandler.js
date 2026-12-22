const { ApiError } = require('../http/errors');

const GENERIC_MESSAGE = 'Something went wrong on the server. Please try again later.';
const UNAVAILABLE_MESSAGE = 'The service is temporarily unavailable. Please try again in a few minutes.';

const DATABASE_DOWN_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', '57P01', '57P03', '53300', '3D000', '28P01', '28000',
  'P1000', 'P1001', 'P1002', 'P1003', 'P1008', 'P1010', 'P1011', 'P1017', 'P2024',
]);

const isDatabaseDown = (err) =>
  DATABASE_DOWN_CODES.has(err?.code) ||
  DATABASE_DOWN_CODES.has(err?.cause?.originalCode) ||
  /timeout exceeded when trying to connect|Connection terminated/i.test(err?.message || '');

/** Turns database constraint errors into answers the user can act on. */
const translate = (err) => {
  switch (err?.code) {
    case 'P2002':
    case '23505':
      return new ApiError(409, 'A record with the same unique value already exists.', { code: 'DUPLICATE' });
    case 'P2025':
      return new ApiError(404, 'Record not found.', { code: 'NOT_FOUND' });
    case 'P2003':
    case '23503':
      return new ApiError(409, 'This record is linked to other records.', { code: 'LINKED_RECORDS' });
    default:
      return err;
  }
};

const notFoundHandler = (req, _res, next) => {
  next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl.split('?')[0]}`, { code: 'ROUTE_NOT_FOUND' }));
};

/**
 * The only place that writes an error response. `message` is read by the storefront and the
 * ecommerce admin, `error` by the CRM panel, so both are always present.
 * Details of unexpected errors go to the log, never to the client.
 */
const errorHandler = (rawErr, req, res, next) => {
  if (res.headersSent) return next(rawErr);
  const err = translate(rawErr);
  const down = isDatabaseDown(rawErr);
  // `status` is what Express's own body parser sets for malformed or oversized JSON.
  const status = down ? 503 : err.statusCode || err.status || 500;
  let message = err.message || 'Request failed.';
  if (down) message = UNAVAILABLE_MESSAGE;
  else if (status >= 500 && !(err instanceof ApiError)) message = GENERIC_MESSAGE;
  else if (err.type === 'entity.parse.failed') message = 'The request body is not valid JSON.';

  const isKnown = err instanceof ApiError;
  return res.status(status).json({
    success: false,
    message,
    error: message,
    ...(isKnown && err.code ? { code: err.code } : {}),
    ...(isKnown && err.details ? err.details : {}),
    ...(req.requestId ? { requestId: req.requestId } : {}),
  });
};

module.exports = { notFoundHandler, errorHandler };
