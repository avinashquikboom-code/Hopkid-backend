const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest, notFound } = require('../../../common/http/errors');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const { listItems, findOr404 } = require('../shared/records');
const { assertPublicUrl, deliver } = require('./delivery');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('settings', action)];

/** The form sends these as JSON text. */
const json = {
  convert: (value, name) => {
    let parsed = value;
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value);
      } catch {
        throw badRequest(`${name.replace(/_json$/, '').replace(/_/g, ' ')} is not valid JSON.`);
      }
    }
    return f.object().convert(parsed, name);
  },
};
const FIELDS = {
  name: f.string({ required: true, max: 150 }),
  event_type: f.string({ required: true, max: 80 }),
  callback_url: f.string({ required: true, max: 1000 }),
  http_method: f.oneOf(['POST', 'PUT', 'PATCH', 'GET']),
  auth_type: f.string({ max: 30 }),
  auth_config_json: json,
  headers_json: json,
  payload_template_json: json,
  secret_key: f.string({ max: 300 }),
  active: f.bool(),
};
const COLUMNS = { callback_url: 'url', auth_config_json: 'auth_config', headers_json: 'headers', payload_template_json: 'payload_template', secret_key: 'secret' };

function read(body, options) {
  const { active, ...input } = parseFields(body, FIELDS, options);
  const data = Object.fromEntries(Object.entries(input).map(([key, value]) => [COLUMNS[key] || key, value]));
  if (active !== undefined) data.active = Number(active);
  if (data.url) data.url = assertPublicUrl(data.url).toString();
  for (const [name, value] of Object.entries(data.headers || {})) {
    if (!/^[\w-]{1,80}$/.test(name) || /[\r\n]/.test(String(value))) throw badRequest(`The header "${name}" is not valid.`);
  }
  return data;
}

/** The signing secret and login of the other server are not sent back. Left blank, they stay as saved. */
const toWebhook = ({ secret, auth_config, headers, payload_template, ...w }) => ({
  ...w,
  callback_url: w.url,
  has_secret: Boolean(secret),
  has_auth_config: Object.keys(auth_config || {}).length > 0,
  headers_json: JSON.stringify(headers || {}),
  payload_template_json: JSON.stringify(payload_template || {}),
});
const find = (req) => findOr404(crm.crmWebhook, { id: idOf(req.params.id) }, 'Webhook');
const audit = (req, action, w, verb) => recordCrmAudit({ req, action, module: 'Webhooks', entityType: 'CrmWebhook', entityId: w.id, description: `${verb} webhook ${w.name}` });

async function send(webhook, payload) {
  const result = await deliver(webhook, payload);
  return crm.crmWebhookLog.create({ data: { ...result, webhook_id: webhook.id, webhook_name: webhook.name, event_type: webhook.event_type, payload } });
}

router.get('/webhooks', can('canView'), handle(async (req, res) => res.json(await listItems(crm.crmWebhook, req.query, { map: toWebhook }))));
router.post('/webhooks', can('canCreate'), handle(async (req, res) => {
  const item = await crm.crmWebhook.create({ data: read(req.body) });
  await audit(req, 'CREATE', item, 'Created');
  return res.status(201).json({ item: toWebhook(item) });
}));
router.put('/webhooks/:id', can('canEdit'), handle(async (req, res) => {
  const { id } = await find(req);
  const data = read(req.body, { partial: true });
  // The form shows an empty object because the saved login is hidden from it.
  if (data.auth_config && !Object.keys(data.auth_config).length && data.auth_type !== 'NONE') delete data.auth_config;
  const item = await crm.crmWebhook.update({ where: { id }, data });
  await audit(req, 'UPDATE', item, 'Updated');
  return res.json({ item: toWebhook(item) });
}));
router.patch('/webhooks/:id/status', can('canEdit'), handle(async (req, res) => {
  const current = await find(req);
  const item = await crm.crmWebhook.update({ where: { id: current.id }, data: { active: 1 - current.active } });
  await audit(req, 'UPDATE', item, item.active ? 'Turned on' : 'Turned off');
  return res.json({ item: toWebhook(item) });
}));
router.delete('/webhooks/:id', can('canDelete'), handle(async (req, res) => {
  const webhook = await find(req);
  await crm.crmWebhook.delete({ where: { id: webhook.id } });
  await audit(req, 'DELETE', webhook, 'Deleted');
  return res.json({ ok: true });
}));
router.post('/webhooks/:id/test', can('canEdit'), handle(async (req, res) => {
  const webhook = await find(req);
  const payload = { ...webhook.payload_template, event: webhook.event_type, test: true, sent_at: new Date().toISOString() };
  return res.json({ log: await send(webhook, payload) });
}));

router.get('/webhook-logs', can('canView'), handle(async (req, res) => res.json(await listItems(crm.crmWebhookLog, req.query, { defaultLimit: 200 }))));
const retry = handle(async (req, res) => {
  const log = await findOr404(crm.crmWebhookLog, { id: idOf(req.params.id) }, 'Webhook log');
  const webhook = log.webhook_id
    ? await crm.crmWebhook.findUnique({ where: { id: log.webhook_id } })
    : await crm.crmWebhook.findFirst({ where: { name: log.webhook_name, event_type: log.event_type } });
  if (!webhook) throw notFound('This webhook was deleted.');
  return res.json({ log: await send(webhook, log.payload) });
});
router.post('/webhook-logs/:id/retry', can('canEdit'), retry);
router.post('/webhooks/logs/:id/retry', can('canEdit'), retry);

module.exports = router;
