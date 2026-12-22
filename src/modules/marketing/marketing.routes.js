/** Public campaigns for the website and the app. */
const express = require('express');
const { ok, handle } = require('../../common/http/respond');
const { listActive } = require('./campaign.service');

const router = express.Router();
router.get('/campaigns/active', handle(async (req, res) => ok(res, await listActive(req.query.platform))));

module.exports = router;
