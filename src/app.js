const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const apiV1Routes = require('./routes');
const { notFoundHandler, errorHandler } = require('./common/middleware/errorHandler');
const { requestLogger, errorLogger } = require('./common/logging');

const app = express();

// The API runs behind nginx, which passes on the address of the visitor.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: env.corsOrigin, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);
if (env.nodeEnv !== 'test') app.use(morgan('dev'));

app.get('/', (_req, res) => res.json({ success: true, service: 'Hopkid-backend', status: 'running' }));
app.use('/api/v1', apiV1Routes);

app.use(notFoundHandler);
app.use(errorLogger);
app.use(errorHandler);

module.exports = app;
