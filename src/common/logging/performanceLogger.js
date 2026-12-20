const { logger } = require('./logger');

const SLOW_REQUEST_THRESHOLD_MS = Number(process.env.SLOW_REQUEST_THRESHOLD_MS || 1500);

const checkSlowRequest = (meta) => {
  if (Number(meta.durationMs || 0) >= SLOW_REQUEST_THRESHOLD_MS) {
    logger.warn('Slow API request detected', {
      ...meta,
      category: 'PERFORMANCE',
      thresholdMs: SLOW_REQUEST_THRESHOLD_MS,
    });
  }
};

module.exports = {
  SLOW_REQUEST_THRESHOLD_MS,
  checkSlowRequest,
};
