const { logger, redact } = require('./logger');
const { recordAudit } = require('./auditLogger');
const { requestLogger } = require('./requestLogger');
const { errorLogger } = require('./errorLogger');
const { logSecurityEvent } = require('./securityLogger');
const { checkSlowRequest } = require('./performanceLogger');
const { normalizeRequestId, runWithContext, getContext, getRequestId } = require('./logContext');

module.exports = {
  logger,
  redact,
  recordAudit,
  requestLogger,
  errorLogger,
  logSecurityEvent,
  checkSlowRequest,
  normalizeRequestId,
  runWithContext,
  getContext,
  getRequestId,
};
