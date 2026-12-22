/** Marketing campaigns: pop-ups and promotions for the website and the app. */
const crypto = require('crypto');
const { main } = require('../../database');
const { badRequest, conflict, notFound } = require('../../common/http/errors');
const { findPage } = require('../../common/http/pagination');
const { f, parseFields } = require('../../common/validators/fields');

const STATUSES = ['DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'EXPIRED', 'ARCHIVED'];
const PLATFORMS = ['WEBSITE', 'FLUTTER_APP'];

const asset = {
  convert: (value) =>
    parseFields(typeof value === 'string' ? { imageUrl: value } : value, {
      deviceType: f.string({ max: 40, default: 'DESKTOP' }),
      imageUrl: f.string({ required: true, max: 1000, message: 'Every campaign image needs a URL.' }),
      storageKey: f.string({ max: 200, nullable: true }),
      altText: f.string({ max: 300, nullable: true }),
      fileName: f.string({ max: 200, nullable: true }),
      mimeType: f.string({ max: 60, nullable: true }),
      fileSize: f.int({ min: 0, nullable: true }),
    }),
};

const FIELDS = {
  name: f.string({ required: true, max: 200 }),
  description: f.string({ max: 2000, nullable: true }),
  campaignCode: f.string({ max: 60 }),
  campaignType: f.string({ max: 60 }),
  destinationType: f.string({ max: 60, nullable: true }),
  destinationUrl: f.string({ max: 1000, nullable: true }),
  internalRoute: f.string({ max: 500, nullable: true }),
  platforms: f.list({ of: f.oneOf(PLATFORMS) }),
  audienceType: f.string({ max: 60, default: 'ALL_CUSTOMERS' }),
  startAt: f.date({ nullable: true }),
  endAt: f.date({ nullable: true }),
  timezone: f.string({ max: 60 }),
  priority: f.int(),
  displayOrder: f.int(),
  isFeatured: f.bool(),
  status: f.oneOf(STATUSES),
  assets: f.list({ of: asset, max: 20 }),
};

const effectiveStatus = (c, now = new Date()) => {
  if (!['ACTIVE', 'SCHEDULED'].includes(c.status)) return c.status;
  if (c.endAt && c.endAt < now) return 'EXPIRED';
  if (c.startAt ? c.startAt > now : c.status === 'SCHEDULED') return 'SCHEDULED';
  return 'ACTIVE';
};

const toPublic = (c) => ({
  id: String(c.id),
  name: c.name,
  description: c.description,
  campaignCode: c.campaignCode,
  campaignType: c.campaignType,
  destinationType: c.destinationType,
  destinationUrl: c.destinationUrl,
  internalRoute: c.internalRoute,
  platforms: c.platforms,
  priority: c.priority,
  displayOrder: c.displayOrder,
  isFeatured: c.isFeatured,
  startAt: c.startAt,
  endAt: c.endAt,
  assets: c.assets,
});

const toAdmin = (c) => ({
  ...toPublic(c),
  status: effectiveStatus(c),
  timezone: c.timezone,
  audienceType: c.audienceType,
  audiences: [{ audienceType: c.audienceType }],
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const BY_PRIORITY = [{ priority: 'desc' }, { displayOrder: 'asc' }, { id: 'desc' }];
const platformOf = (value) => (/APP/i.test(value || '') ? 'FLUTTER_APP' : 'WEBSITE');

async function listActive(platform) {
  const rows = await main.ecomCampaign.findMany({ where: { status: { in: ['ACTIVE', 'SCHEDULED'] } }, orderBy: BY_PRIORITY });
  const wanted = platformOf(platform);
  return rows.filter((c) => effectiveStatus(c) === 'ACTIVE' && (!c.platforms.length || c.platforms.includes(wanted))).slice(0, 20).map(toPublic);
}

async function listAdmin(query) {
  const and = [];
  if (query.status) and.push({ status: String(query.status) === 'EXPIRED' ? { in: ['EXPIRED', 'ACTIVE', 'SCHEDULED'] } : String(query.status) });
  if (query.campaignType) and.push({ campaignType: String(query.campaignType) });
  if (query.platform) and.push({ platforms: { array_contains: [String(query.platform)] } });
  if (query.search) {
    const contains = { contains: String(query.search), mode: 'insensitive' };
    and.push({ OR: [{ name: contains }, { campaignCode: contains }] });
  }
  const now = new Date();
  if (query.status === 'EXPIRED') and.push({ OR: [{ status: 'EXPIRED' }, { endAt: { lt: now } }] });
  if (query.status === 'ACTIVE') and.push({ OR: [{ endAt: null }, { endAt: { gte: now } }] });
  const { rows, meta } = await findPage(main.ecomCampaign, query, { where: { AND: and }, orderBy: { id: 'desc' } });
  return { data: rows.map(toAdmin), meta };
}

async function stats() {
  const statuses = (await main.ecomCampaign.findMany({ select: { status: true, startAt: true, endAt: true } })).map((c) => effectiveStatus(c));
  const count = (status) => statuses.filter((s) => s === status).length;
  return {
    totalCampaigns: statuses.length,
    draftCampaigns: count('DRAFT'),
    scheduledCampaigns: count('SCHEDULED'),
    activeCampaigns: count('ACTIVE'),
    pausedCampaigns: count('PAUSED'),
    expiredCampaigns: count('EXPIRED'),
    archivedCampaigns: count('ARCHIVED'),
  };
}

async function getCampaign(id) {
  const campaign = await main.ecomCampaign.findUnique({ where: { id } });
  if (!campaign) throw notFound('Campaign not found.');
  return campaign;
}

const newCode = () => `CMP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

async function save(id, data, current = {}) {
  const { startAt, endAt } = { ...current, ...data };
  if (startAt && endAt && endAt <= startAt) throw badRequest('The end date must be after the start date.');
  try {
    return toAdmin(id ? await main.ecomCampaign.update({ where: { id }, data }) : await main.ecomCampaign.create({ data }));
  } catch (err) {
    if (err.code === 'P2002') throw conflict('This campaign code is already used.', { code: 'DUPLICATE' });
    throw err;
  }
}

const read = (body, options) => parseFields({ ...body, audienceType: body?.audienceType ?? body?.audiences?.[0]?.audienceType }, FIELDS, options);

const create = (body) => {
  const data = read(body);
  return save(null, { ...data, campaignCode: data.campaignCode || newCode(), platforms: data.platforms?.length ? data.platforms : PLATFORMS });
};

const update = async (id, body) => save(id, read(body, { partial: true }), await getCampaign(id));

async function publish(id) {
  const campaign = await getCampaign(id);
  if (campaign.endAt && campaign.endAt < new Date()) throw badRequest('This campaign has already ended. Change its end date first.');
  return save(id, { status: campaign.startAt && campaign.startAt > new Date() ? 'SCHEDULED' : 'ACTIVE' });
}

async function pause(id) {
  if (!['ACTIVE', 'SCHEDULED'].includes(effectiveStatus(await getCampaign(id)))) throw conflict('Only active or scheduled campaigns can be paused.');
  return save(id, { status: 'PAUSED' });
}

const archive = async (id) => {
  await getCampaign(id);
  return save(id, { status: 'ARCHIVED' });
};

async function duplicate(id) {
  const { id: _id, createdAt, updatedAt, ...campaign } = await getCampaign(id);
  return save(null, { ...campaign, name: `${campaign.name} (Copy)`, campaignCode: newCode(), status: 'DRAFT' });
}

async function remove(id) {
  await getCampaign(id);
  await main.ecomCampaign.delete({ where: { id } });
}

module.exports = { listActive, listAdmin, stats, create, update, publish, pause, archive, duplicate, remove };
