const express = require('express');
const { mainPool, crmPool } = require('../../database');

const router = express.Router();
const check = (pool) => pool.query('SELECT 1').then(() => 'connected', () => 'disconnected');

/** Always 200 while the server runs, so that a database restart does not restart the API too. */
router.get('/', async (_req, res) => {
  const [database, crmDatabase] = await Promise.all([check(mainPool), check(crmPool)]);
  return res.json({ success: true, service: 'Hopkid-backend', status: 'UP', database, crmDatabase, timestamp: new Date().toISOString() });
});

module.exports = router;
