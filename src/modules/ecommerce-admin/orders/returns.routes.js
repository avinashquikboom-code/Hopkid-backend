/** Returns, refunds and product reviews. */
const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const returns = require('../../orders/return.service');
const reviews = require('../../reviews/review.service');

const id = (req) => idOf(req.params.id);

const returnsRouter = express.Router();
returnsRouter.use(auditChanges('Returns'), can('returns.manage'));
returnsRouter.get('/', handle(async (req, res) => okPage(res, await returns.listReturns(req.query))));
returnsRouter.get('/stats', handle(async (_req, res) => ok(res, await returns.stats())));
returnsRouter.get('/:id', handle(async (req, res) => ok(res, await returns.getReturn(id(req)))));
const RETURN_STEPS = {
  approve: returns.approve,
  reject: returns.reject,
  'request-information': returns.requestInformation,
  'schedule-pickup': returns.schedulePickup,
  receive: returns.receive,
  'complete-inspection': returns.completeInspection,
};
for (const [path, step] of Object.entries(RETURN_STEPS)) {
  returnsRouter.post(`/:id/${path}`, handle(async (req, res) => ok(res, await step(id(req), req.body, req.admin))));
}

const refundsRouter = express.Router();
refundsRouter.use(auditChanges('Refunds'), can('refunds.manage'));
refundsRouter.post('/', handle(async (req, res) => created(res, await returns.createRefund(req.body, req.admin))));
refundsRouter.post('/:id/process', handle(async (req, res) => ok(res, await returns.processRefund(id(req), req.body, req.admin))));

const reviewsRouter = express.Router();
reviewsRouter.use(auditChanges('Reviews'), can('reviews.moderate'));
reviewsRouter.get('/', handle(async (req, res) => okPage(res, await reviews.listAdmin(req.query))));
reviewsRouter.get('/stats', handle(async (_req, res) => ok(res, await reviews.stats())));
reviewsRouter.get('/:id', handle(async (req, res) => ok(res, reviews.toAdmin(await reviews.getReview(id(req))))));
for (const [path, status] of Object.entries({ approve: 'APPROVED', reject: 'REJECTED', flag: 'FLAGGED' })) {
  reviewsRouter.post(`/:id/${path}`, handle(async (req, res) => ok(res, await reviews.moderate(id(req), status, req.body, req.admin))));
}

module.exports = { returnsRouter, refundsRouter, reviewsRouter };
