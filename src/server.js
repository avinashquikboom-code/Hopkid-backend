const app = require('./app');
const env = require('./config/env');
const { mainPool, crmPool, closeDatabases } = require('./database');
const { startHrJobs } = require('./modules/hr/jobs');

const SHUTDOWN_MS = 10000;

/** The server also starts without a database. Requests then answer 503 until it is back. */
const checkDatabase = (name, pool) =>
  pool.query('SELECT 1').then(
    () => console.log(`[Hopkid-backend] ${name} database connected`),
    (err) => console.warn(`[Hopkid-backend] ${name} database is not reachable: ${err.message}`)
  );

const start = async () => {
  await Promise.all([checkDatabase('Main', mainPool), checkDatabase('CRM', crmPool)]);
  const server = app.listen(env.port, () => console.log(`[Hopkid-backend] Server listening on http://localhost:${env.port}`));
  startHrJobs();

  /** Lets running requests finish, so that a deployment never cuts off a checkout. */
  const stop = () => {
    setTimeout(() => process.exit(1), SHUTDOWN_MS).unref();
    server.close(() => closeDatabases().then(() => process.exit(0), () => process.exit(1)));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
};

start();
