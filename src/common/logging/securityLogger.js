const { logger } = require('./logger');
const { recordAudit } = require('./auditLogger');

const logSecurityEvent = async (event, details = {}) => {
  logger.warn(details.description || `Security event: ${event}`, {
    category: 'SECURITY',
    action: event,
    module: details.module || 'Authentication',
    status: details.status || 'FAILURE',
    requestId: details.req?.requestId || details.requestId || null,
    ipAddress: details.ipAddress || details.req?.ip || null,
  });

  await recordAudit({
    ...details,
    action: event,
    module: details.module || 'Authentication',
    status: details.status || 'FAILURE',
  });
};

module.exports = { logSecurityEvent };
