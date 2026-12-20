const express = require('express');
const jwt = require('jsonwebtoken');
const { logger, redact } = require('../../common/logging');
const { CRM_JWT_SECRET } = require('../crm/middleware/crmAuth');
const env = require('../../config/env');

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
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;
const ipHits = new Map();

const rateLimit = (req, res, next) => {
  const key = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = ipHits.get(key);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    ipHits.set(key, { windowStart: now, count: 1 });
    return next();
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT_MAX) {
    return res.status(429).json({
      success: false,
      error: 'Too many log events. Please slow down.',
    });
  }
  return next();
};

const extractVerifiedActorId = (req) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  for (const secret of [CRM_JWT_SECRET, env.jwtSecret]) {
    try {
      const decoded = jwt.verify(token, secret);
      return decoded?.sub ?? null;
    } catch {
      // try next secret
    }
  }
  return null;
};

router.post('/client-events', rateLimit, (req, res) => {
  const rawEvents = Array.isArray(req.body?.events) ? req.body.events : req.body ? [req.body] : [];
  if (rawEvents.length === 0) {
    return res.status(400).json({ success: false, error: 'At least one log event is required' });
  }
  if (rawEvents.length > 25) {
    return res.status(400).json({ success: false, error: 'Maximum 25 events per batch allowed' });
  }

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
