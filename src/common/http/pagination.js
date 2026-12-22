const MAX_LIMIT = 100;

const parsePage = (query = {}, defaultLimit = 20, maxLimit = MAX_LIMIT) => {
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Math.trunc(Number(query.limit ?? query.pageSize)) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit, take: limit };
};

const pageMeta = ({ page, limit }, total) => ({
  total,
  page,
  limit,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

/** Runs findMany and count for one page of a Prisma model. */
const findPage = async (model, query, { defaultLimit, maxLimit, ...args }) => {
  const paging = parsePage(query, defaultLimit, maxLimit);
  const [rows, total] = await Promise.all([
    model.findMany({ ...args, skip: paging.skip, take: paging.take }),
    model.count({ where: args.where }),
  ]);
  return { rows, meta: pageMeta(paging, total) };
};

module.exports = { parsePage, pageMeta, findPage };
