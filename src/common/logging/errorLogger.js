const { logger } = require('./logger');

const errorLogger = (err, req, _res, next) => {
  logger.error(err?.message || 'Unhandled application error', {
    category: 'APP_ERROR',
    requestId: req?.requestId || null,
    method: req?.method || null,
    path: req?.originalUrl || req?.url || null,
    statusCode: err?.statusCode || 500,
    errorCode: err?.code || null,
    actorUserId: req?.crmUser?.id ?? req?.user?.sub ?? null,
    sourceApplication: req?.sourceApplication || 'BACKEND',
    stack: process.env.NODE_ENV === 'production' ? undefined : err?.stack,
  });
  return next(err);
};

module.exports = { errorLogger };
