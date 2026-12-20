const { authenticateCrm, requireCrmPermission } = require('../../crm/middleware/crmAuth');

module.exports = {
  authenticate: authenticateCrm,
  requirePermission: requireCrmPermission,
};
