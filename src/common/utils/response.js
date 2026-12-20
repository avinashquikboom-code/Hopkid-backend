const { DEFAULT_PAGE, DEFAULT_LIMIT, MAX_LIMIT } = require('../constants');

const sendSuccess = (res, data = {}, status = 200) =>
  res.status(status).json({ success: true, ...data });

const sendError = (res, message = 'Internal server error', status = 500) =>
  res.status(status).json({ success: false, error: message });

const parsePagination = (query = {}) => {
  const page = Math.max(DEFAULT_PAGE, Number(query.page) || DEFAULT_PAGE);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || DEFAULT_LIMIT));
  return { page, limit, offset: (page - 1) * limit };
};

module.exports = {
  sendSuccess,
  sendError,
  parsePagination,
};
