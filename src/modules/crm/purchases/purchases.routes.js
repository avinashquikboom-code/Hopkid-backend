const express = require('express');
const { handle } = require('../../../common/http/respond');
const { idOf } = require('../../../common/validators/fields');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const purchases = require('./purchase.service');

const router = express.Router();
const can = (action) => [authenticateCrm, requireCrmPermission('purchase', action)];
const audit = (req, entityType, item, description) => recordCrmAudit({ req, action: 'CREATE', module: 'Purchase', entityType, entityId: item.id, description });

const listReturns = handle(async (req, res) => res.json(await purchases.listReturns(req.query)));
const createReturn = handle(async (req, res) => {
  const item = await purchases.createReturn(req.body, req.crmUser);
  await audit(req, 'CrmMasterRecord', item, `Returned ₹${item.total_amount} of goods to ${item.supplier_name} (${item.return_no})`);
  return res.status(201).json({ item });
});
// The panel uses the first path. The second is the older name.
for (const path of ['/purchase-returns', '/purchases/returns']) {
  router.get(path, can('canView'), listReturns);
  router.post(path, can('canCreate'), createReturn);
}

router.get('/purchases', can('canView'), handle(async (req, res) => res.json(await purchases.listPurchases(req.query))));
router.get('/purchases/:id', can('canView'), handle(async (req, res) => res.json(await purchases.getPurchase(idOf(req.params.id)))));
router.post('/purchases', can('canCreate'), handle(async (req, res) => {
  const item = await purchases.createPurchase(req.body, req.crmUser);
  await audit(req, 'CrmPurchase', item, `Created purchase ${item.bill_no} from ${item.supplier_name} (₹${item.total_amount})`);
  return res.status(201).json({ item });
}));

module.exports = router;
