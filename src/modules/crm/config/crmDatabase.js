require('dotenv').config();
const { Pool } = require('pg');

const crmConnectionString =
  process.env.CRM_DATABASE_URL ||
  'postgresql://avinashsanjaymagar@localhost:5432/hopkid_crm?schema=public';

const crmPool = new Pool({
  connectionString: crmConnectionString,
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

module.exports = {
  crmPool,
  query: (text, params) => crmPool.query(text, params),
};
