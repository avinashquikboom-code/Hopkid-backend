/**
 * Marketing notifications and their templates. Push is sent through Firebase (set up on the
 * Integrations page). Email has no provider yet, so sending email says plainly that it is not set up.
 */
const { main } = require('../../../database');
const { conflict, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields } = require('../../../common/validators/fields');
const fcm = require('../../../common/push/fcm');

const CHANNELS = ['EMAIL', 'PUSH', 'BOTH'];
const NOT_SET_UP = 'Sending is not set up on this server yet, because no email or push provider is connected. The notification is saved as a draft.';

const channel = {
  convert: (value) =>
    parseFields(value, {
      channel: f.oneOf(['EMAIL', 'PUSH'], { required: true }),
      subject: f.string({ max: 300, nullable: true }),
      title: f.string({ max: 300, nullable: true }),
      body: f.string({ required: true, max: 20000 }),
      deepLink: f.string({ max: 1000, nullable: true }),
      templateId: f.string({ max: 20, nullable: true }),
    }),
};
const FIELDS = {
  name: f.string({ required: true, max: 200 }),
  description: f.string({ max: 2000, nullable: true }),
  channelType: f.oneOf(CHANNELS, { default: 'PUSH' }),
  audienceType: f.string({ max: 60 }),
  channels: f.list({ of: channel, max: 4 }),
};
const TEMPLATE_FIELDS = {
  name: f.string({ required: true, max: 200 }),
  category: f.string({ max: 60 }),
  channel: f.oneOf(CHANNELS, { default: 'PUSH' }),
  subject: f.string({ max: 300, nullable: true }),
  title: f.string({ max: 300, nullable: true }),
  body: f.string({ required: true, max: 20000 }),
};

const withTextId = (row) => ({ ...row, id: String(row.id) });

const buildWhere = (query) => ({
  channelType: query.channelType || undefined,
  status: query.status || undefined,
  ...(query.search ? { OR: [{ name: { contains: String(query.search), mode: 'insensitive' } }, { description: { contains: String(query.search), mode: 'insensitive' } }] } : {}),
});

async function list(query) {
  const { rows, meta } = await findPage(main.ecomNotification, query, { where: buildWhere(query), orderBy: { id: 'desc' } });
  return { data: rows.map(withTextId), meta };
}
const exportRows = (query) => main.ecomNotification.findMany({ where: buildWhere(query), orderBy: { id: 'desc' }, take: 10000 });

async function stats() {
  const [total, scheduled, { _sum: sum }] = await Promise.all([
    main.ecomNotification.count(),
    main.ecomNotification.count({ where: { status: 'SCHEDULED' } }),
    main.ecomNotification.aggregate({ _sum: { sentCount: true, deliveredCount: true, failedCount: true } }),
  ]);
  return {
    totalNotifications: total, sent: sum.sentCount || 0, delivered: sum.deliveredCount || 0, failed: sum.failedCount || 0, scheduled, opened: 0, clicked: 0,
  };
}

async function get(id) {
  const notification = await main.ecomNotification.findUnique({ where: { id } });
  if (!notification) throw notFound('Notification not found.');
  return notification;
}

const create = async (body) => withTextId(await main.ecomNotification.create({ data: parseFields(body, FIELDS) }));

async function duplicate(id) {
  const { name, description, channelType, audienceType, channels } = await get(id);
  return withTextId(await main.ecomNotification.create({ data: { name: `${name} (Copy)`, description, channelType, audienceType, channels } }));
}

/** Push goes to every registered phone through Firebase. Email has no provider yet, so an email-only notification still says so. */
async function send(id) {
  const n = await get(id);
  if (['SENT', 'PROCESSING', 'CANCELLED'].includes(n.status)) throw conflict('This notification was already sent or cancelled.');
  if (n.channelType === 'EMAIL') throw conflict(NOT_SET_UP, { code: 'PROVIDER_NOT_CONFIGURED' });
  const cfg = await fcm.loadConfig();
  if (!cfg) throw conflict(NOT_SET_UP, { code: 'PROVIDER_NOT_CONFIGURED' });
  const channels = Array.isArray(n.channels) ? n.channels : [];
  const message = channels.find((c) => c && c.channel === 'PUSH');
  if (!message || !message.body) throw conflict('Add a push message (title and body) to this notification first.');
  const devices = await main.ecomPushDevice.findMany({ select: { id: true, token: true, customerId: true } });
  if (!devices.length) throw conflict('No phone has the app registered for push messages yet.');

  await main.ecomNotification.update({ where: { id }, data: { status: 'PROCESSING', recipientCount: devices.length } });
  try {
    const results = await fcm.sendToDevices(cfg, devices, message);
    const gone = results.filter((r) => r.gone).map((r) => r.device.token);
    if (gone.length) await main.ecomPushDevice.deleteMany({ where: { token: { in: gone } } });
    const sentCount = results.filter((r) => r.ok).length;
    const failedCount = results.length - sentCount;
    await main.ecomNotificationDelivery.createMany({
      data: results.map((r) => ({
        notificationId: id,
        customerId: r.device.customerId ?? null,
        channel: 'PUSH',
        status: r.ok ? 'SENT' : 'FAILED',
        failureReason: r.ok ? null : r.error || 'Not delivered',
      })),
    });
    const status = failedCount === 0 ? 'SENT' : sentCount === 0 ? 'FAILED' : 'PARTIALLY_FAILED';
    return withTextId(await main.ecomNotification.update({
      where: { id },
      data: { status, sentAt: new Date(), sentCount, failedCount },
    }));
  } catch (err) {
    await main.ecomNotification.update({ where: { id }, data: { status: 'FAILED' } }).catch(() => {});
    throw err;
  }
}

async function cancel(id) {
  const notification = await get(id);
  if (!['DRAFT', 'SCHEDULED'].includes(notification.status)) throw conflict('Only drafts and scheduled notifications can be cancelled.');
  return withTextId(await main.ecomNotification.update({ where: { id }, data: { status: 'CANCELLED', scheduledAt: null } }));
}

async function analytics(id) {
  const n = await get(id);
  return { campaign: withTextId(n), totalRecipients: n.recipientCount, accepted: n.sentCount, delivered: n.deliveredCount, failed: n.failedCount, opened: 0, clicked: 0 };
}

async function deliveryLogs(id, query) {
  await get(id);
  const { rows, meta } = await findPage(main.ecomNotificationDelivery, query, { where: { notificationId: id }, orderBy: { id: 'desc' } });
  return { data: rows.map(withTextId), meta };
}

const listTemplates = async () => (await main.ecomNotificationTemplate.findMany({ orderBy: { id: 'desc' } })).map(withTextId);
const createTemplate = async (body) => withTextId(await main.ecomNotificationTemplate.create({ data: parseFields(body, TEMPLATE_FIELDS) }));

module.exports = { list, exportRows, stats, create, duplicate, send, cancel, analytics, deliveryLogs, listTemplates, createTemplate };
