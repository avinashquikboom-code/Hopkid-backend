const express = require('express');
const { crmPool } = require('../../../common/services/db.service');
const { parsePagination } = require('../../../common/utils/response');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = String(req.query.search || '').trim();
    const params = search ? [`%${search}%`] : [];
    const whereSql = search ? `active = 1 AND (name ILIKE $1 OR sku ILIKE $1)` : `active = 1`;

    const [cRes, lRes] = await Promise.all([
      crmPool.query(`SELECT COUNT(*)::int AS c FROM "CrmProduct" WHERE ${whereSql}`, params),
      crmPool.query(`SELECT * FROM "CrmProduct" WHERE ${whereSql} ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`, params),
    ]);
    const total = cRes.rows[0].c;
    return res.json({
      success: true,
      items: lRes.rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
