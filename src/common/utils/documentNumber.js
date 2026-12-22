const crypto = require('crypto');

/** Today's date in India (UTC+5:30), where the stores are. The server clock runs in UTC. */
const todayIso = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);

/**
 * Human-readable unique number such as PO-20261222-7F3K9A. Random instead of max(id)+1, because
 * two people saving at the same moment would get the same max(id)+1.
 */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const documentNumber = (prefix) => {
  const day = todayIso().replace(/-/g, '');
  const suffix = Array.from(crypto.randomBytes(6), (byte) => ALPHABET[byte % ALPHABET.length]).join('');
  return `${prefix}-${day}-${suffix}`;
};

const money = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** Indian financial year of a date, e.g. 2026-2027. */
const financialYearOf = (day = todayIso()) => {
  const [year, month] = day.split('-').map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${start + 1}`;
};

module.exports = { documentNumber, todayIso, money, financialYearOf };
