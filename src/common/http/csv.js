const escapeCell = (value) => {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  // Spreadsheet programs run cells that start with these characters as formulas.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** columns: [[header, (row) => value], ...] */
const toCsv = (columns, rows) =>
  [columns.map(([header]) => escapeCell(header)), ...rows.map((row) => columns.map(([, read]) => escapeCell(read(row))))]
    .map((cells) => cells.join(','))
    .join('\r\n');

const sendCsv = (res, name, columns, rows) => {
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${date}.csv"`);
  // The byte order mark makes Excel read the file as UTF-8.
  return res.send(`\uFEFF${toCsv(columns, rows)}`);
};

module.exports = { toCsv, sendCsv };
