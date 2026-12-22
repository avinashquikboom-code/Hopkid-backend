/**
 * Clearing test data. Only marketing content, carts, reviews and expired sign-ins can be
 * cleared. Orders, payments, invoices, returns, customers, products and logs never are.
 */
const { main, crm, mainTransaction, crmTransaction } = require('../../../database');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { f, parseFields } = require('../../../common/validators/fields');
const { recordAdminAudit } = require('../audit/audit.service');
const { SUPER_ADMIN } = require('../access/permissions.catalog');

const PHRASE = 'RESET HOPKID DATA';
const SCOPES = ['SELECTED_MODULES', 'TEMPORARY_DATA', 'SELECTED_RECORDS'];
const TEMPORARY = ['temporary_data', 'cart_data', 'notifications'];
const none = async () => 0;

const ended = (revoked, expires) => ({ OR: [{ [revoked]: { not: null } }, { [expires]: { lt: new Date() } }] });
/** Sign-ins that ended and used or expired reset links, in both databases. */
const TEMPORARY_TABLES = [
  [main.ecomAdminSession, () => ended('revokedAt', 'expiresAt')],
  [main.ecomPasswordReset, () => ended('usedAt', 'expiresAt')],
  [crm.customerSession, () => ended('revoked_at', 'expires_at')],
  [crm.customerPasswordReset, () => ended('used_at', 'expires_at')],
];

/**
 * One category that maps to one table. `db` and `model` name it, `keep` matches rows that stay,
 * `active` and `archived` are filters for the overview.
 */
const table = ({ db, model, keep, active, archived, related = none, ...category }) => {
  const client = db === 'main' ? main : crm;
  const run = db === 'main' ? mainTransaction : crmTransaction;
  const chosen = (ids) => (ids ? { id: { in: ids } } : {});
  const removable = (ids) => ({ AND: [chosen(ids), keep ? { NOT: keep } : {}] });
  return {
    ...category,
    eligibility: keep ? 'PROTECTED_PARTIAL' : 'ELIGIBLE',
    total: (ids) => client[model].count({ where: chosen(ids) }),
    removable: (ids) => client[model].count({ where: removable(ids) }),
    active: () => (active ? client[model].count({ where: active }) : client[model].count()),
    archived: () => (archived ? client[model].count({ where: archived }) : none()),
    related,
    remove: (ids) => run(async (tx) => (await tx[model].deleteMany({ where: removable(ids) })).count),
  };
};

const countTemporary = async () => (await Promise.all(TEMPORARY_TABLES.map(([model, where]) => model.count({ where: where() })))).reduce((a, b) => a + b, 0);

const CATEGORIES = [
  {
    key: 'temporary_data', label: 'Expired sessions and tokens', group: 'System', highImpact: false, eligibility: 'ELIGIBLE',
    description: 'Ended sign-ins and used or expired password links. Nobody is signed out.',
    total: countTemporary, removable: countTemporary, active: none, archived: none, related: none,
    remove: async () => (await Promise.all(TEMPORARY_TABLES.map(([model, where]) => model.deleteMany({ where: where() })))).reduce((sum, r) => sum + r.count, 0),
  },
  table({ key: 'cart_data', label: 'Saved carts', group: 'System', highImpact: false, description: 'Items that signed-in customers left in their cart.', db: 'crm', model: 'customerCartItem' }),
  table({
    key: 'notifications', label: 'Notifications', group: 'Marketing', highImpact: false, description: 'Marketing notifications with their delivery logs.', db: 'main', model: 'ecomNotification',
    archived: { status: 'CANCELLED' }, active: { status: { not: 'CANCELLED' } }, related: () => main.ecomNotificationDelivery.count(),
  }),
  table({
    key: 'banners', label: 'Banners', group: 'Marketing', highImpact: true, description: 'Every banner of the website and the app.', db: 'main', model: 'ecomBanner',
    active: { status: 'PUBLISHED' }, archived: { status: 'ARCHIVED' },
  }),
  table({
    key: 'campaigns', label: 'Campaigns', group: 'Marketing', highImpact: true, description: 'Every marketing campaign.', db: 'main', model: 'ecomCampaign',
    active: { status: 'ACTIVE' }, archived: { status: 'ARCHIVED' },
  }),
  table({
    key: 'coupons', label: 'Unused coupons', group: 'Marketing', highImpact: true, description: 'Online coupons that were never used. Used coupons stay for the order history.', db: 'crm', model: 'ecomCoupon',
    keep: { redemptions: { some: {} } }, active: { status: 'ACTIVE' }, archived: { status: 'ARCHIVED' }, related: () => crm.couponRedemption.count(),
  }),
  table({
    key: 'reviews', label: 'Product reviews', group: 'Catalog', highImpact: true, description: 'Every product review, approved or not.', db: 'crm', model: 'productReview',
    active: { status: 'APPROVED' }, archived: { status: 'REJECTED' },
  }),
  table({ key: 'newsletter', label: 'Newsletter subscribers', group: 'Marketing', highImpact: true, description: 'Email addresses collected on the website.', db: 'crm', model: 'newsletterSubscriber' }),
];

async function overview() {
  const categories = await Promise.all(
    CATEGORIES.map(async ({ key, label, group, highImpact, eligibility, description, ...c }) => {
      const [totalRecords, activeRecords, archivedRecords, relatedRecordCount] = await Promise.all([c.total(), c.active(), c.archived(), c.related()]);
      return { key, label, group, highImpact, eligibility, description, totalRecords, activeRecords, archivedRecords, relatedRecordCount, lastUpdatedAt: new Date() };
    })
  );
  const [payments, invoices, returns, protectedOrders, auditLogs] = await Promise.all([
    crm.crmPayment.count(), crm.crmInvoice.count(), crm.onlineOrderReturn.count(), crm.onlineOrder.count(), main.ecomAuditLog.count(),
  ]);
  return { categories, protectedSummary: { payments, invoices, returns, protectedOrders, auditLogs } };
}

function readSelection(body) {
  const { scope, categories } = parseFields(body, { scope: f.oneOf(SCOPES, { required: true }), categories: f.list({ of: f.string(), default: [] }) });
  const keys = scope === 'TEMPORARY_DATA' ? TEMPORARY : [...new Set(categories)];
  if (!keys.length) throw badRequest('Select at least one category.');
  return {
    scope,
    selected: keys.map((key) => {
      const category = CATEGORIES.find((c) => c.key === key);
      if (!category) throw badRequest(`"${key}" cannot be cleared.`);
      if (scope !== 'SELECTED_RECORDS') return { category };
      const ids = (body.selectedIds?.[key] || []).map(Number);
      if (!ids.length || !ids.every((id) => Number.isInteger(id) && id > 0)) throw badRequest(`Enter the record IDs to clear for ${category.label}.`);
      if (key === 'temporary_data') throw badRequest('Expired sessions can only be cleared all at once.');
      return { category, ids };
    }),
  };
}

const sum = (counts) => Object.values(counts).reduce((total, n) => total + n, 0);

async function preview(body) {
  const { scope, selected } = readSelection(body);
  const [selectedForDeletion, dependentRecords, retainedRecords] = [{}, {}, {}];
  for (const { category, ids } of selected) {
    const [total, removable] = [await category.total(ids), await category.removable(ids)];
    selectedForDeletion[category.key] = removable;
    if (total > removable) retainedRecords[category.key] = total - removable;
    if (category.key === 'notifications' && removable && !ids) dependentRecords.notification_delivery_logs = await category.related();
  }
  return {
    scope,
    categories: selected.map((s) => s.category.key),
    summary: { totalSelectedForDeletion: sum(selectedForDeletion), totalDependentRecords: sum(dependentRecords) },
    selectedForDeletion,
    dependentRecords,
    retainedRecords,
    blockingRecords: {},
    requiresBackupVerification: selected.some((s) => s.category.highImpact),
  };
}

const toRun = (r) => ({
  id: String(r.id),
  auditReference: `RESET-${String(r.id).padStart(5, '0')}`,
  requestedBy: r.requestedBy,
  requestedById: r.requestedById ? String(r.requestedById) : null,
  categories: r.categories,
  scope: r.scope,
  status: r.status,
  affectedCounts: r.affectedCounts,
  retainedCounts: r.retainedCounts,
  backupReference: r.backupReference,
  failureReason: r.failureReason,
  createdAt: r.createdAt,
});

async function execute(req) {
  const { admin, body } = req;
  if (admin.role !== SUPER_ADMIN) throw forbidden('Only a Super Admin can clear data.');
  const input = parseFields(body, { confirmationPhrase: f.string(), backupVerified: f.bool(), backupReference: f.string({ max: 300 }), idempotencyKey: f.string({ max: 200 }) });
  if (input.confirmationPhrase !== PHRASE) throw badRequest(`Type "${PHRASE}" to confirm.`);
  const { scope, selected } = readSelection(body);
  const plan = await preview(body);
  if (plan.requiresBackupVerification && !(input.backupVerified && input.backupReference)) throw badRequest('Confirm that a backup exists and enter its reference.');

  // The unique key makes a second click return the first run instead of starting another one.
  let run;
  try {
    run = await main.ecomDataResetRun.create({
      data: {
        idempotencyKey: input.idempotencyKey, requestedById: admin.id, requestedBy: admin.name, scope, categories: plan.categories, status: 'RUNNING', retainedCounts: plan.retainedRecords, backupReference: input.backupReference,
      },
    });
  } catch (err) {
    if (err.code !== 'P2002') throw err;
    const earlier = await main.ecomDataResetRun.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (earlier.status === 'RUNNING') throw conflict('This reset is already running.');
    return toRun(earlier);
  }

  const affectedCounts = {};
  let failure = null;
  try {
    for (const { category, ids } of selected) affectedCounts[category.key] = await category.remove(ids);
  } catch (err) {
    failure = err;
  }
  run = await main.ecomDataResetRun.update({
    where: { id: run.id },
    data: { status: failure ? 'FAILED' : 'COMPLETED', affectedCounts, failureReason: failure ? 'The database refused a step. Categories listed as affected were already cleared.' : null },
  });
  await recordAdminAudit({
    req, action: 'DATA_RESET', module: 'Data Reset', entityType: 'EcomDataResetRun', entityId: run.id, description: `Cleared ${plan.categories.join(', ')}`, metadata: { affectedCounts }, status: failure ? 'FAILURE' : 'SUCCESS',
  });
  if (failure) throw failure;
  return toRun(run);
}

async function history(query) {
  const { rows, meta } = await findPage(main.ecomDataResetRun, query, { orderBy: { id: 'desc' } });
  return { data: rows.map(toRun), meta };
}

async function getRun(id) {
  const run = await main.ecomDataResetRun.findUnique({ where: { id } });
  if (!run) throw notFound('Reset not found.');
  return toRun(run);
}

module.exports = { overview, preview, execute, history, getRun };
