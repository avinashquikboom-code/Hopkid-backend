const express = require('express');
const jwt = require('jsonwebtoken');
const { logger, redact } = require('../../common/logging');
const env = require('../../config/env');
const { badRequest } = require('../../common/http/errors');
const { rateLimit } = require('../../common/middleware/rateLimit');
const { bearerToken } = require('../../common/security/tokens');

const router = express.Router();

const ALLOWED_APPS = new Set([
  'CRM_ADMIN',
  'POS_TERMINAL',
  'ECOM_WEB',
  'ECOM_APP',
  'DELIVERY_AGENT_APP',
  'CRM_MOBILE_APP',
]);

const ALLOWED_LEVELS = new Set(['debug', 'info', 'warn', 'error']);

const extractVerifiedActorId = (req) => {
  const token = bearerToken(req);
  if (!token) return null;
  for (const secret of [env.crmJwtSecret, env.jwtSecret]) {
    try {
      const decoded = jwt.verify(token, secret);
      return decoded?.sub ?? null;
    } catch {
      // try next secret
    }
  }
  return null;
};

router.post('/client-events', rateLimit({ max: 60, message: 'Too many log events. Please slow down.' }), (req, res) => {
  const rawEvents = Array.isArray(req.body?.events) ? req.body.events : req.body ? [req.body] : [];
  if (rawEvents.length === 0) throw badRequest('At least one log event is required');
  if (rawEvents.length > 25) throw badRequest('Maximum 25 events per batch allowed');

  const verifiedActorId = extractVerifiedActorId(req);
  const accepted = [];

  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const rawApp = String(ev.sourceApplication || ev.app || 'CRM_ADMIN').toUpperCase();
    const sourceApplication = ALLOWED_APPS.has(rawApp) ? rawApp : 'UNKNOWN_CLIENT';
    const rawLevel = String(ev.level || 'info').toLowerCase();
    const level = ALLOWED_LEVELS.has(rawLevel) ? rawLevel : 'info';
    const message = String(ev.message || 'Client diagnostic event').slice(0, 500);
    const category = String(ev.category || 'CLIENT_DIAGNOSTIC').slice(0, 64);

    // Never trust client-submitted actorUserId; always derive from verified JWT if present
    const safeEvent = redact({
      category,
      sourceApplication,
      actorUserId: verifiedActorId,
      clientDiagnostic: true,
      requestId: typeof ev.requestId === 'string' ? ev.requestId.slice(0, 128) : req.requestId,
      route: typeof ev.route === 'string' ? ev.route.slice(0, 255) : undefined,
      appVersion: typeof ev.appVersion === 'string' ? ev.appVersion.slice(0, 40) : undefined,
      platform: typeof ev.platform === 'string' ? ev.platform.slice(0, 40) : undefined,
      metadata: ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : undefined,
    });

    logger[level](message, safeEvent);
    accepted.push({ requestId: safeEvent.requestId, status: 'accepted' });
  }

  return res.status(202).json({
    success: true,
    acceptedCount: accepted.length,
    requestId: req.requestId,
  });
});

module.exports = router;
