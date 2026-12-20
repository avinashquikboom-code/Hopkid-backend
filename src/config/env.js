require('dotenv').config();

module.exports = {
  port: Number(process.env.PORT || 5004),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@localhost:5432/hopkid_db?schema=public',
  jwtSecret: process.env.JWT_SECRET || 'hopkid_dev_jwt_secret_2026',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1d',
  corsOrigin: process.env.CORS_ORIGIN || '*',
};
