const { normalizeRequestId, runWithContext } = require('./logContext');
const { logger } = require('./logger');
const { checkSlowRequest } = require('./performanceLogger');

const requestLogger = (req, res, next) => {
  const requestId = normalizeRequestId(req.headers['x-request-id']);
  const sourceApplication = String(req.headers['x-source-app'] || 'UNKNOWN_CLIENT').slice(0, 64);
  const start = process.hrtime.bigint();

  req.requestId = requestId;
  req.sourceApplication = sourceApplication;
  res.setHeader('X-Request-Id', requestId);

  runWithContext({ requestId, sourceApplication }, () => {
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const meta = {
        category: 'HTTP_REQUEST',
        requestId,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
        sourceApplication,
        actorUserId: req.crmUser?.id ?? req.admin?.id ?? req.customer?.id ?? null,
        branchId: req.crmUser?.branchId ?? null,
      };

      if (res.statusCode >= 500) logger.error('HTTP request failed', meta);
      else if (res.statusCode >= 400) logger.warn('HTTP request client error', meta);
      else logger.info('HTTP request completed', meta);

      checkSlowRequest(meta);
    });

    next();
  });
};

module.exports = { requestLogger };
