/** The till for a separate POS app. Billing is shared with the CRM. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { authenticateCrm, requireCrmPermission } = require('../crm/middleware/crmAuth');
const { listItems } = require('../crm/shared/records');
const posRoutes = require('../crm/pos/pos.routes');

const router = express.Router();
router.get('/health', (_req, res) => res.json({ success: true, domain: 'POS', status: 'UP' }));

const list = (path, model, options) =>
  router.get(path, authenticateCrm, requireCrmPermission('pos', 'canView'), handle(async (req, res) => res.json({ success: true, ...(await listItems(model, req.query, { defaultLimit: 100, ...options })) })));
list('/payments', crm.crmPayment);
list('/returns', crm.crmMasterRecord, { where: { collection: 'exchanges' } });
list('/cash-management', crm.crmCashControlLog);
list('/loyalty', crm.crmMasterRecord, { where: { collection: 'loyalty-rules' } });
list('/shifts', crm.crmPosRegister);

router.use('/billing', posRoutes);
router.use(posRoutes);

module.exports = router;
