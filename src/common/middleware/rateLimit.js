const { ApiError } = require('../http/errors');

/**
 * Limits requests per client address and minute. Each limiter counts on its own, in memory.
 * After a sign-in, count by person instead: a whole store, or half a phone network, can share one address.
 */
const rateLimit = ({ max, windowMs = 60_000, by = (req) => req.ip || 'unknown', message = 'Too many requests. Please wait a minute and try again.' }) => {
  const hits = new Map();
  return (req, _res, next) => {
    const now = Date.now();
    if (hits.size > 10_000) {
      for (const [key, entry] of hits) if (now - entry.start > windowMs) hits.delete(key);
    }
    const key = by(req);
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    return next(entry.count > max ? new ApiError(429, message) : undefined);
  };
};

module.exports = { rateLimit };
