const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const moduleErrorHandler = (domain) => (err, _req, res, _next) => {
  const status = err.statusCode || 500;
  return res.status(status).json({
    success: false,
    domain,
    error: err.message || `Internal ${domain} error`,
  });
};

module.exports = {
  asyncHandler,
  moduleErrorHandler,
};
