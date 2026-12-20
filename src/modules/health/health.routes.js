const express = require('express');
const { testConnection } = require('../../config/database');

const router = express.Router();

router.get('/', async (_req, res) => {
  let dbStatus = 'disconnected';
  try {
    await testConnection();
    dbStatus = 'connected';
  } catch {
    dbStatus = 'disconnected';
  }

  return res.json({
    success: true,
    service: 'Hopkid-backend',
    status: 'UP',
    database: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;
