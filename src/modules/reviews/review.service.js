/** Product reviews. New ones wait for an admin's approval before customers see them. */
const { crm } = require('../../database');
const { conflict, notFound } = require('../../common/http/errors');
const { findPage } = require('../../common/http/pagination');
const { f, parseFields } = require('../../common/validators/fields');

const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'FLAGGED'];
const WITH_PRODUCT = { product: { include: { images: { orderBy: { position: 'asc' }, take: 1 } } } };

const toPublic = (r) => ({ id: String(r.id), authorName: r.author_name, rating: r.rating, title: r.title, comment: r.comment, createdAt: r.createdAt });

const toAdmin = (r) => ({
  ...toPublic(r),
  authorEmail: r.author_email,
  customerId: r.customer_id ? String(r.customer_id) : null,
  productId: String(r.product_id),
  product: { id: String(r.product.id), name: r.product.name, sku: r.product.sku, images: r.product.images.map((i) => i.url) },
  status: r.status,
  adminNotes: r.admin_notes,
  moderationHistory: r.moderation_history,
  updatedAt: r.updatedAt,
});

async function listApproved(productId, query) {
  const { rows, meta } = await findPage(crm.productReview, query, { where: { product_id: productId, status: 'APPROVED' }, orderBy: { id: 'desc' } });
  return { data: rows.map(toPublic), meta };
}

/** One review per customer and product. Sending another one replaces it and needs approval again. */
async function submit(product, customer, body) {
  const input = parseFields(body, {
    rating: f.int({ required: true, min: 1, max: 5 }),
    title: f.string({ max: 150, nullable: true }),
    comment: f.string({ max: 2000, nullable: true }),
  });
  const data = { ...input, status: 'PENDING', author_name: customer.name, author_email: customer.email };
  const key = { product_id: product.id, customer_id: customer.id };
  const review = await crm.productReview.upsert({ where: { product_id_customer_id: key }, create: { ...key, ...data }, update: data });
  return { ...toPublic(review), status: review.status };
}

const SORT_FIELDS = { createdAt: 'createdAt', rating: 'rating' };

async function listAdmin(query) {
  const and = [];
  if (STATUSES.includes(query.status)) and.push({ status: query.status });
  if (Number(query.rating)) and.push({ rating: Number(query.rating) });
  if (query.search) {
    const contains = { contains: String(query.search), mode: 'insensitive' };
    and.push({ OR: [{ author_name: contains }, { author_email: contains }, { title: contains }, { comment: contains }, { product: { name: contains } }] });
  }
  const orderBy = { [SORT_FIELDS[query.sortBy] || 'createdAt']: query.sortOrder === 'asc' ? 'asc' : 'desc' };
  const { rows, meta } = await findPage(crm.productReview, query, { where: { AND: and }, orderBy, include: WITH_PRODUCT });
  return { data: rows.map(toAdmin), meta };
}

async function stats() {
  const [groups, approved] = await Promise.all([
    crm.productReview.groupBy({ by: ['status'], _count: true }),
    crm.productReview.aggregate({ where: { status: 'APPROVED' }, _avg: { rating: true } }),
  ]);
  const count = (status) => groups.find((g) => g.status === status)?._count || 0;
  return {
    totalReviews: groups.reduce((sum, g) => sum + g._count, 0),
    pendingReviews: count('PENDING'),
    approvedReviews: count('APPROVED'),
    rejectedReviews: count('REJECTED'),
    flaggedReviews: count('FLAGGED'),
    averageRating: Math.round((approved._avg.rating || 0) * 10) / 10,
  };
}

async function getReview(id) {
  const review = await crm.productReview.findUnique({ where: { id }, include: WITH_PRODUCT });
  if (!review) throw notFound('Review not found.');
  return review;
}

async function moderate(id, status, { adminNotes } = {}, actor) {
  const review = await getReview(id);
  if (review.status === status) throw conflict(`This review is already ${status.toLowerCase()}.`);
  const notes = adminNotes ? String(adminNotes).slice(0, 2000) : null;
  const entry = { from: review.status, to: status, notes, moderatedBy: actor.fullName, moderatedAt: new Date().toISOString() };
  return toAdmin(
    await crm.productReview.update({
      where: { id },
      data: { status, admin_notes: notes ?? review.admin_notes, moderation_history: [...review.moderation_history, entry] },
      include: WITH_PRODUCT,
    })
  );
}

module.exports = { listApproved, submit, listAdmin, stats, getReview, moderate, toAdmin };
