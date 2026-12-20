const { Pool } = require('pg');
const env = require('./env');

const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const query = (text, params) => pool.query(text, params);

const testConnection = async () => {
  const res = await pool.query('SELECT NOW() AS now');
  return res.rows[0];
};

module.exports = {
  pool,
  query,
  testConnection,
};
