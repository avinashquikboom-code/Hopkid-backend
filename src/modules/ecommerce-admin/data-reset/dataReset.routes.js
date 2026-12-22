const express = require('express');
const { ok, okPage, handle } = require('../../../common/http/respond');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission } = require('../../auth/authenticate');
const dataReset = require('./dataReset.service');

const router = express.Router();
router.use(requirePermission('data_reset.view'));
router.get('/overview', handle(async (_req, res) => ok(res, await dataReset.overview())));
router.post('/preview', handle(async (req, res) => ok(res, await dataReset.preview(req.body))));
router.post('/execute', handle(async (req, res) => ok(res, await dataReset.execute(req))));
router.get('/history', handle(async (req, res) => okPage(res, await dataReset.history(req.query))));
router.get('/history/:id', handle(async (req, res) => ok(res, await dataReset.getRun(idOf(req.params.id)))));

module.exports = router;
