const app = require('./app');
const env = require('./config/env');
const { testConnection } = require('./config/database');

const startServer = async () => {
  try {
    await testConnection();
    console.log('[Hopkid-backend] PostgreSQL connected');
  } catch (err) {
    console.warn('[Hopkid-backend] PostgreSQL connection warning:', err.message);
  }

  app.listen(env.port, () => {
    console.log(`[Hopkid-backend] Server listening on http://localhost:${env.port}`);
  });
};

startServer();
