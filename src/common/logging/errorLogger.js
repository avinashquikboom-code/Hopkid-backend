const { logger } = require('./logger');

/** Refused requests (4xx) are normal traffic, so they are warnings without a stack trace. */
const errorLogger = (err, req, _res, next) => {
  const statusCode = err?.statusCode || err?.status || 500;
  const isFailure = statusCode >= 500;
  logger[isFailure ? 'error' : 'warn'](err?.message || 'Unhandled application error', {
    category: 'APP_ERROR',
    requestId: req?.requestId || null,
    method: req?.method || null,
    path: req?.originalUrl || req?.url || null,
    statusCode,
    errorCode: err?.code || null,
    actorUserId: req?.crmUser?.id ?? req?.user?.sub ?? null,
    sourceApplication: req?.sourceApplication || 'BACKEND',
    stack: !isFailure || process.env.NODE_ENV === 'production' ? undefined : err?.stack,
  });
  return next(err);
};

module.exports = { errorLogger };
