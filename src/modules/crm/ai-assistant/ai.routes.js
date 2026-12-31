/** HopKid AI endpoints under /crm/ai. Keys stay on the server; the browser only sees provider names. */
const express = require('express');
const env = require('../../../config/env');
const { handle, ok } = require('../../../common/http/respond');
const { badRequest, forbidden } = require('../../../common/http/errors');
const { bearerToken } = require('../../../common/security/tokens');
const { authenticateCrm, hasCrmPermission } = require('../middleware/crmAuth');
const providers = require('./ai.providers');
const { chat } = require('./ai.service');
const { loadAiConfig } = require('./ai.settings');
const { TOOLS, ACTIONS } = require('./ai.tools');

const router = express.Router();
router.use(authenticateCrm);

const allowed = (user, tool) => !tool.permission || hasCrmPermission(user, ...tool.permission);

router.get('/status', handle(async (req, res) => {
  const { config: cfg, sources, primary } = await loadAiConfig();
  return ok(res, {
    name: 'HopKid AI',
    primaryProvider: primary,
    providers: providers.providerStatus(cfg, sources),
    available: providers.providerOrder(cfg, primary).length > 0,
    tools: TOOLS.filter((tool) => allowed(req.crmUser, tool)).map((tool) => tool.name),
  });
}));

router.post('/chat', handle(async (req, res) => {
  const { config: cfg, primary } = await loadAiConfig();
  const order = providers.providerOrder(cfg, String(req.body?.provider || primary).toUpperCase());
  const tools = TOOLS.filter((tool) => allowed(req.crmUser, tool));
  const adapters = Object.fromEntries(order.map((name) => [name, (turn) => providers.ADAPTERS[name](cfg[name], turn)]));
  const result = await chat({ message: req.body?.message, history: req.body?.history, order, adapters, tools, context: { user: req.crmUser }, logger: console });
  return ok(res, result);
}));

/**
 * Runs an add the user confirmed. It calls the existing CRM add route with the same token, so the
 * route's own validation and permission checks still apply. Only allowlisted actions run.
 */
router.post('/actions', handle(async (req, res) => {
  const type = String(req.body?.type || '');
  const action = ACTIONS[type];
  if (!action) throw badRequest('This action is not available in HopKid AI.');
  const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
  const body = Object.fromEntries(action.fields.filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]]));
  const token = bearerToken(req);
  if (!token) throw forbidden('CRM authentication required');
  const response = await fetch(`http://127.0.0.1:${env.port}${action.path}`, {
    method: action.method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  return res.status(response.status).json({ ...data, aiAction: type });
}));

module.exports = router;
