/** An error whose message is safe to show to the person using the app. */
class ApiError extends Error {
  constructor(statusCode, message, { code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, extra) => new ApiError(400, message, extra);
const unauthorized = (message = 'Authentication required.', extra) => new ApiError(401, message, extra);
const forbidden = (message = 'You do not have permission to do this.', extra) => new ApiError(403, message, extra);
const notFound = (message = 'Not found.', extra) => new ApiError(404, message, extra);
const conflict = (message, extra) => new ApiError(409, message, extra);

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict };
