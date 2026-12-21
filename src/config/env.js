require('dotenv').config();

module.exports = {
  port: Number(process.env.PORT || 5005),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@localhost:5432/hopkid_db?schema=public',
  jwtSecret: process.env.JWT_SECRET || 'hopkid_dev_jwt_secret_2026',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1d',
  // Comma-separated list, e.g. "https://hopkid.example,https://admin.example".
  // One value (or "*") stays a plain string; several become an array for the cors package.
  corsOrigin: (() => {
    const origins = (process.env.CORS_ORIGIN || '*')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return origins.length === 1 ? origins[0] : origins;
  })(),
};
