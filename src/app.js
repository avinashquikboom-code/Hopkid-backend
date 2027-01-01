const zlib = require('node:zlib');
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const apiV1Routes = require('./routes');
const oldAppRoutes = require('./modules/old-app');
const { notFoundHandler, errorHandler } = require('./common/middleware/errorHandler');
const { requestLogger, errorLogger } = require('./common/logging');

const app = express();

// The API runs behind nginx, which passes on the address of the visitor.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: env.corsOrigin, credentials: true }));
// nginx passes answers on as they are, so they are compressed here. The fastest levels make lists and
// reports five to twenty times smaller and take about 5 ms of a CPU per MB, outside the main thread.
app.use(compression({ level: 1, brotli: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } } }));
app.use(oldAppRoutes.readPhotos);
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/api/v1/webhooks/razorpay')) {
      req.rawBody = buf;
    }
  },
}));
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);
if (env.nodeEnv !== 'test') app.use(morgan('dev'));

app.get('/', (_req, res) => res.json({ success: true, service: 'Hopkid-backend', status: 'running' }));
app.use('/api/v1', apiV1Routes);
// The old HRM app, until everybody has the new one.
app.use('/api', oldAppRoutes);

app.use(notFoundHandler);
app.use(errorLogger);
app.use(errorHandler);

module.exports = app;
