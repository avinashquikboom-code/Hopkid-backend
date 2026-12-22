const express = require('express');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const { listItems } = require('../shared/records');
const { runReport } = require('./reports.service');

const router = express.Router();
router.use(authenticateCrm, requireCrmPermission('reports', 'canView'));
router.get('/', handle(async (req, res) => res.json(await listItems(crm.crmInvoice, req.query, { where: { status: { not: 'HOLD' } }, defaultLimit: 100 }))));
router.get('/run', handle(async (req, res) => res.json({ rows: await runReport(req.query) })));

module.exports = router;
