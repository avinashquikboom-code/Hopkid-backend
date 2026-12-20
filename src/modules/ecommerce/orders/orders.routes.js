const express = require('express');
const { crmPool } = require('../../../common/services/db.service');
const { authenticate } = require('../../auth/authorization/authorize.middleware');

const router = express.Router();
router.use(authenticate);

router.get('/', async (_req, res, next) => {
  try {
    const r = await crmPool.query(
      `SELECT * FROM "CrmInvoice" WHERE invoice_no LIKE 'ONL%' OR payment_mode = 'ONLINE' ORDER BY id DESC LIMIT 100`
    );
    return res.json({ success: true, items: r.rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
