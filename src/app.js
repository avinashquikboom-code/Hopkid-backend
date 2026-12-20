const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const apiV1Routes = require('./routes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();

app.use(helmet());
app.use(cors({ origin: env.corsOrigin, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
if (env.nodeEnv !== 'test') {
  app.use(morgan('dev'));
}

app.get('/', (_req, res) => {
  res.json({ success: true, service: 'Hopkid-backend', status: 'running' });
});

app.use('/api/v1', apiV1Routes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
