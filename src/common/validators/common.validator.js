const requirePositiveInt = (val, fieldName = 'id') => {
  const num = Number(val);
  if (!Number.isInteger(num) || num <= 0) {
    const err = new Error(`Invalid ${fieldName}`);
    err.statusCode = 400;
    throw err;
  }
  return num;
};

const sanitizeString = (val, fallback = '') =>
  val === undefined || val === null ? fallback : String(val).trim();

module.exports = {
  requirePositiveInt,
  sanitizeString,
};
