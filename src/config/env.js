require('dotenv').config({ quiet: true });

const nodeEnv = process.env.NODE_ENV || 'development';

/** Secrets have a development fallback, but production must set its own. */
const secret = (name, developmentValue) => {
  const value = process.env[name];
  if (value) return value;
  if (nodeEnv === 'production') throw new Error(`${name} must be set in production`);
  return developmentValue;
};

const jwtSecret = secret('JWT_SECRET', 'hopkid_dev_jwt_secret_2026');
const crmJwtSecret = process.env.JWT_CRM_SECRET || secret('CRM_JWT_SECRET', 'hopkid_crm_dev_jwt_secret_2026');

module.exports = {
  port: Number(process.env.PORT || 5005),
  nodeEnv,
  databaseUrl: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hopkid_db?schema=public',
  crmDatabaseUrl: process.env.CRM_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hopkid_crm?schema=public',
  jwtSecret,
  jwtRefreshSecret: process.env.CUSTOMER_JWT_REFRESH_SECRET || `${jwtSecret}_customer_refresh`,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1d',
  crmJwtSecret,
  crmJwtRefreshSecret: process.env.CRM_JWT_REFRESH_SECRET || `${crmJwtSecret}_refresh`,
  // Encrypts gateway and integration keys saved from the admin panel. Changing it makes
  // the saved keys unreadable, so they must then be entered again.
  settingsEncryptionKey: process.env.SETTINGS_ENCRYPTION_KEY || jwtSecret,
  // Public address of this API, used in the URLs of uploaded images.
  // When empty it is taken from the request.
  publicApiUrl: (process.env.PUBLIC_API_URL || '').replace(/\/+$/, ''),
  // The service account of a Firebase project, as JSON or as base64 of it. Empty: no push messages.
  firebaseServiceAccount: (() => {
    const value = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    if (!value) return null;
    try {
      return JSON.parse(value.startsWith('{') ? value : Buffer.from(value, 'base64').toString('utf8'));
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT is neither JSON nor base64 of JSON');
    }
  })(),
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
