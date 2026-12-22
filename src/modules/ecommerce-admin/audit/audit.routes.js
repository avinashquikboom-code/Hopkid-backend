const express = require('express');
const { ok, okPage, handle } = require('../../../common/http/respond');
const { sendCsv } = require('../../../common/http/csv');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const audit = require('./audit.service');

const router = express.Router();
router.get('/', can('audit_logs.view'), handle(async (req, res) => okPage(res, await audit.listLogs(req.query))));
router.get('/stats', can('audit_logs.view'), handle(async (_req, res) => ok(res, await audit.logStats())));
router.get('/filters', can('audit_logs.view'), handle(async (_req, res) => ok(res, await audit.filterOptions())));
router.get('/export', can('audit_logs.export'), handle(async (req, res) =>
  sendCsv(res, 'audit-logs', [
    ['Date', (l) => l.createdAt], ['User', (l) => l.actorNameSnapshot], ['Email', (l) => l.actorEmailSnapshot], ['Role', (l) => l.actorRoleSnapshot], ['Module', (l) => l.module], ['Action', (l) => l.action],
    ['Description', (l) => l.description], ['Status', (l) => l.status], ['IP address', (l) => l.ipAddress],
  ], await audit.exportLogs(req.query))));
router.get('/:id', can('audit_logs.view'), handle(async (req, res) => ok(res, await audit.getLog(idOf(req.params.id)))));

module.exports = router;
