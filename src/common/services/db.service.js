const { crmPool } = require('../../modules/crm/config/crmDatabase');
const { hrmPool } = require('../../modules/crm/integrations/hrmEmployees.service');

module.exports = {
  crmPool,
  hrmPool,
};
