/** Banners shown in the online store. */
const { main, mainPool } = require('../../database');
const { badRequest, notFound } = require('../../common/http/errors');
const { findPage } = require('../../common/http/pagination');
const { f, parseFields, idOf } = require('../../common/validators/fields');

const STATUSES = ['DRAFT', 'PUBLISHED', 'SCHEDULED', 'EXPIRED', 'ARCHIVED'];
const url = f.string({ max: 1000, nullable: true });
const FIELDS = {
  title: f.string({ max: 200, nullable: true }),
  subtitle: f.string({ max: 300, nullable: true }),
  description: f.string({ max: 2000, nullable: true }),
  internalName: f.string({ max: 200, nullable: true }),
  imageUrl: url,
  desktopImageUrl: url,
  tabletImageUrl: url,
  mobileImageUrl: url,
  thumbnailUrl: url,
  ctaText: f.string({ max: 100, nullable: true }),
  redirectType: f.string({ max: 50, nullable: true }),
  linkUrl: url,
  showPrimaryCta: f.bool(),
  showSecondaryCta: f.bool(),
  secondaryCtaText: f.string({ max: 100, nullable: true }),
  secondaryLinkUrl: url,
  placement: f.string({ max: 60, default: 'HOME_HERO' }),
  status: f.oneOf(STATUSES, { default: 'DRAFT' }),
  priority: f.int(),
  startsAt: f.date({ nullable: true }),
  endsAt: f.date({ nullable: true }),
  websiteVisible: f.bool(),
  appVisible: f.bool(),
  autoPublish: f.bool(),
  autoExpire: f.bool(),
  isActive: f.bool(),
};

/** Dates decide the status that applies now: nothing has to run in the background. */
const effectiveStatus = (b, now = new Date()) => {
  if (!['PUBLISHED', 'SCHEDULED'].includes(b.status)) return b.status;
  if (b.endsAt && b.endsAt < now) return 'EXPIRED';
  if (b.startsAt && b.startsAt > now) return 'SCHEDULED';
  return b.status === 'SCHEDULED' && !b.startsAt ? 'SCHEDULED' : 'PUBLISHED';
};

const statusWhere = (status, now = new Date()) => {
  const placed = { status: { in: ['PUBLISHED', 'SCHEDULED'] } };
  const notEnded = { OR: [{ endsAt: null }, { endsAt: { gte: now } }] };
  switch (status) {
    case 'EXPIRED':
      return { OR: [{ status: 'EXPIRED' }, { ...placed, endsAt: { lt: now } }] };
    case 'SCHEDULED':
      return { AND: [notEnded, { OR: [{ ...placed, startsAt: { gt: now } }, { status: 'SCHEDULED', startsAt: null }] }] };
    case 'PUBLISHED':
      return { AND: [notEnded, { OR: [{ ...placed, startsAt: { lte: now } }, { status: 'PUBLISHED', startsAt: null }] }] };
    default:
      return { status };
  }
};

let ctaColsReady = false;
async function ensureBannerCtaColumns() {
  if (ctaColsReady) return;
  await mainPool.query(`
    ALTER TABLE "EcomBanner"
      ADD COLUMN IF NOT EXISTS "showPrimaryCta" boolean DEFAULT false,
      ADD COLUMN IF NOT EXISTS "showSecondaryCta" boolean DEFAULT false,
      ADD COLUMN IF NOT EXISTS "secondaryCtaText" text,
      ADD COLUMN IF NOT EXISTS "secondaryLinkUrl" text;
  `);
  ctaColsReady = true;
}

const CTA_KEYS = ['showPrimaryCta', 'showSecondaryCta', 'secondaryCtaText', 'secondaryLinkUrl'];

async function fetchCtaMap(ids) {
  if (!ids.length) return new Map();
  await ensureBannerCtaColumns();
  const r = await mainPool.query(
    `SELECT id, "showPrimaryCta", "showSecondaryCta", "secondaryCtaText", "secondaryLinkUrl" FROM "EcomBanner" WHERE id = ANY($1::int[])`,
    [ids]
  );
  return new Map(r.rows.map((row) => [row.id, row]));
}

async function saveCtaFields(id, body = {}) {
  await ensureBannerCtaColumns();
  const sets = [];
  const params = [];
  for (const key of CTA_KEYS) {
    if (body[key] !== undefined) {
      if (key === 'showPrimaryCta' || key === 'showSecondaryCta') {
        params.push(Boolean(body[key]));
      } else {
        params.push(body[key] === '' || body[key] === null ? null : String(body[key]).trim());
      }
      sets.push(`"${key}" = $${params.length}`);
    }
  }
  if (!sets.length) return;
  params.push(id);
  await mainPool.query(`UPDATE "EcomBanner" SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

const stripCta = ({ showPrimaryCta, showSecondaryCta, secondaryCtaText, secondaryLinkUrl, ...rest }) => rest;

const toPublic = (b, cta = null) => ({
  id: String(b.id),
  title: b.title,
  subtitle: b.subtitle,
  description: b.description,
  imageUrl: b.imageUrl || b.desktopImageUrl,
  desktopImageUrl: b.desktopImageUrl || b.imageUrl,
  tabletImageUrl: b.tabletImageUrl,
  mobileImageUrl: b.mobileImageUrl,
  ctaText: b.ctaText,
  redirectType: b.redirectType,
  linkUrl: b.linkUrl,
  showPrimaryCta: Boolean(cta?.showPrimaryCta ?? false),
  showSecondaryCta: Boolean(cta?.showSecondaryCta ?? false),
  secondaryCtaText: cta?.secondaryCtaText ?? null,
  secondaryLinkUrl: cta?.secondaryLinkUrl ?? null,
  placement: b.placement,
  priority: b.priority,
});

const toAdmin = (b, cta = null) => ({
  ...b,
  id: String(b.id),
  status: effectiveStatus(b),
  showPrimaryCta: Boolean(cta?.showPrimaryCta ?? false),
  showSecondaryCta: Boolean(cta?.showSecondaryCta ?? false),
  secondaryCtaText: cta?.secondaryCtaText ?? null,
  secondaryLinkUrl: cta?.secondaryLinkUrl ?? null,
});
const channelWhere = (channel) => (/APP/i.test(channel || '') ? { appVisible: true } : { websiteVisible: true });
const BY_PRIORITY = [{ priority: 'asc' }, { id: 'desc' }];

async function listPublic({ channel, placement } = {}) {
  const where = { AND: [statusWhere('PUBLISHED'), { isActive: true }, channelWhere(channel), placement ? { placement: String(placement) } : {}] };
  const rows = await main.ecomBanner.findMany({ where, orderBy: BY_PRIORITY, take: 50 });
  const ctaMap = await fetchCtaMap(rows.map((r) => r.id));
  return rows.map((r) => toPublic(r, ctaMap.get(r.id)));
}

async function listAdmin(query) {
  const and = [];
  if (query.status) and.push(statusWhere(String(query.status).toUpperCase()));
  else if (String(query.includeArchived) !== 'true') and.push({ status: { not: 'ARCHIVED' } });
  if (query.placement) and.push({ placement: String(query.placement) });
  if (query.channel) and.push(channelWhere(query.channel));
  if (query.search) {
    const contains = { contains: String(query.search), mode: 'insensitive' };
    and.push({ OR: [{ title: contains }, { internalName: contains }] });
  }
  const orderBy = query.sortBy === 'createdAt' ? { createdAt: 'desc' } : BY_PRIORITY;
  const { rows, meta } = await findPage(main.ecomBanner, query, { where: { AND: and }, orderBy });
  const ctaMap = await fetchCtaMap(rows.map((r) => r.id));
  return { data: rows.map((r) => toAdmin(r, ctaMap.get(r.id))), meta };
}

async function stats() {
  const banners = (await main.ecomBanner.findMany({ where: { status: { not: 'ARCHIVED' } } })).map((b) => ({ ...b, status: effectiveStatus(b) }));
  const count = (test) => banners.filter(test).length;
  const live = (b) => b.status === 'PUBLISHED' && b.isActive;
  return {
    totalBanners: banners.length,
    activeBanners: count(live),
    draftBanners: count((b) => b.status === 'DRAFT'),
    scheduledBanners: count((b) => b.status === 'SCHEDULED'),
    expiredBanners: count((b) => b.status === 'EXPIRED'),
    websitePublished: count((b) => live(b) && b.websiteVisible),
    appPublished: count((b) => live(b) && b.appVisible),
  };
}

async function getBanner(id) {
  const banner = await main.ecomBanner.findUnique({ where: { id } });
  if (!banner) throw notFound('Banner not found.');
  return banner;
}

function validate(banner) {
  if (banner.startsAt && banner.endsAt && banner.endsAt <= banner.startsAt) throw badRequest('The end date must be after the start date.');
  if (['PUBLISHED', 'SCHEDULED'].includes(banner.status) && !(banner.imageUrl || banner.desktopImageUrl)) throw badRequest('Add an image before publishing this banner.');
  if (banner.status === 'SCHEDULED' && !banner.startsAt) throw badRequest('Choose a start date to schedule this banner.');
}

async function create(body) {
  const data = parseFields(body, FIELDS);
  data.title = typeof data.title === 'string' ? data.title : '';
  validate(data);
  const created = await main.ecomBanner.create({ data: stripCta(data) });
  await saveCtaFields(created.id, data);
  const cta = (await fetchCtaMap([created.id])).get(created.id);
  return toAdmin(created, cta);
}

async function update(id, body) {
  const current = await getBanner(id);
  const data = parseFields(body, FIELDS, { partial: true });
  if ('title' in data && (data.title === null || data.title === undefined)) {
    data.title = '';
  }
  validate({ ...current, ...data });
  const prismaData = stripCta(data);
  const updated = Object.keys(prismaData).length
    ? await main.ecomBanner.update({ where: { id }, data: prismaData })
    : current;
  await saveCtaFields(id, data);
  const cta = (await fetchCtaMap([id])).get(id);
  return toAdmin(updated, cta);
}

const setStatus = (id, { status, isActive } = {}) => update(id, { status, isActive });

async function duplicate(id) {
  const { id: _id, createdAt, updatedAt, ...banner } = await getBanner(id);
  return toAdmin(await main.ecomBanner.create({ data: { ...banner, title: `${banner.title} (Copy)`, status: 'DRAFT' } }));
}

async function remove(id) {
  await getBanner(id);
  await main.ecomBanner.delete({ where: { id } });
}

/** The first banner of the list is shown first. */
async function reorder(bannerIds) {
  const ids = f.list().convert(bannerIds ?? [], 'bannerIds').map((id) => idOf(id, 'banner ID'));
  await main.$transaction(ids.map((id, index) => main.ecomBanner.updateMany({ where: { id }, data: { priority: index + 1 } })));
}

module.exports = { listPublic, listAdmin, stats, create, update, setStatus, duplicate, remove, reorder };
