const crypto = require('crypto');

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const bearerToken = (req) => {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
};
const clientInfo = (req) => ({
  ipAddress: req.ip || null,
  userAgent: req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null,
});

module.exports = { sha256, bearerToken, clientInfo };
