const { getContext } = require('./logContext');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const configuredLevel = String(process.env.LOG_LEVEL || 'info').toLowerCase();
const minLevel = LEVELS[configuredLevel] ?? LEVELS.info;

const SENSITIVE_KEY_RE =
  /^(password|passwordhash|token|accesstoken|refreshtoken|refreshtokenhash|secret|apikey|authorization|cookie|set-cookie|card|cardnumber|cvv|pin|otp|razorpay_signature|webhooksecret|secretkey|currentpassword|newpassword|resettoken|token_hash|password_hash)$/i;

const redact = (value, depth = 0) => {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redact(val, depth + 1);
    }
    return out;
  }
  return typeof value === 'string' && value.length > 2000 ? `${value.slice(0, 2000)}...[truncated]` : value;
};

const emit = (level, category, message, meta = {}) => {
  if ((LEVELS[level] ?? LEVELS.info) < minLevel) return;
  const ctx = getContext();
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service: 'Hopkid-backend',
    env: process.env.NODE_ENV || 'development',
    category,
    message: String(message || ''),
    requestId: meta.requestId || ctx.requestId || null,
    sourceApplication: meta.sourceApplication || ctx.sourceApplication || 'BACKEND',
    actorUserId: meta.actorUserId ?? ctx.actorUserId ?? null,
    ...redact(meta),
  };

  if (process.env.NODE_ENV === 'test' && level !== 'error') return;

  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

const logger = {
  debug: (message, meta = {}) => emit('debug', meta.category || 'APP', message, meta),
  info: (message, meta = {}) => emit('info', meta.category || 'APP', message, meta),
  warn: (message, meta = {}) => emit('warn', meta.category || 'APP', message, meta),
  error: (message, meta = {}) => emit('error', meta.category || 'ERROR', message, meta),
  redact,
};

module.exports = { logger, redact };
