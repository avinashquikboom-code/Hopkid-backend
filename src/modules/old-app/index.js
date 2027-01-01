/**
 * The addresses of the old HRM app (QuickBoom-HRM-App), under /api. Each answers in the shape that app
 * reads. They only translate: every rule stays in modules/hr, which the new app uses too.
 * docs/migration/old-app-routes.md lists them.
 */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { notFound } = require('../../common/http/errors');
const { sendFile } = require('../hr/shared/files.service');
const { assertFileKey } = require('./shared');

const router = express.Router();

/** The old app puts photos into the JSON it sends. Only these addresses take more than the usual 2 MB. */
const json = express.json({ limit: '7mb' });
const WITH_PHOTOS = /^\/api\/(mobile\/attendance\/correction-request|mobile\/auth\/profile\/avatar|employee\/(expenses|tasks|rkd|documents)|mobile\/(tasks|documents))/;
const readPhotos = (req, res, next) => (req.method !== 'GET' && WITH_PHOTOS.test(req.path) ? json(req, res, next) : next());

/** The old app reads the kind of an error from errorCode. */
router.use((_req, res, next) => {
  const send = res.json.bind(res);
  res.json = (body) => send(res.statusCode >= 400 && body?.code ? { errorCode: body.code, ...body } : body);
  next();
});

router.get('/files/:id', handle(async (req, res) => {
  assertFileKey(req.params.id, req.query);
  const file = await crm.hrFile.findUnique({ where: { id: req.params.id } });
  if (!file) throw notFound('File not found');
  return sendFile(res, file);
}));
router.use(require('./account.routes'));
router.use(require('./attendance.routes'));
router.use(require('./location.routes'));
router.use(require('./leave.routes'));
router.use(require('./shifts.routes'));
router.use(require('./payroll.routes'));
router.use(require('./wallet.routes'));
router.use(require('./commission.routes'));
router.use(require('./tasks.routes'));
router.use(require('./dashboard.routes'));

module.exports = Object.assign(router, { readPhotos });
