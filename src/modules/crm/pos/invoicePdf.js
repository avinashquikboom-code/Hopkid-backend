// Minimal zero-dependency PDF 1.4 generator for Hopkid POS Invoices

const escapePdfText = (value) =>
  String(value ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');

const formatAmount = (n) => Number(n || 0).toFixed(2);

const buildInvoicePdfBuffer = ({ invoice, items = [], branch = null }) => {
  const pageWidth = 595; // A4 pt
  const pageHeight = 842;
  const marginX = 40;
  const lines = [];

  const drawText = (x, y, text, size = 10, bold = false) => {
    const font = bold ? '/F2' : '/F1';
    lines.push(`BT ${font} ${size} Tf ${x} ${y} Td (${escapePdfText(text)}) Tj ET`);
  };

  const drawLine = (y, width = 0.5) => {
    lines.push(`${width} w ${marginX} ${y} m ${pageWidth - marginX} ${y} l S`);
  };

  let y = pageHeight - 48;

  // Business Header
  const businessName = branch?.name || invoice.branch_name || 'M/S. LITTLE LAUGH';
  drawText(marginX, y, 'HOPKID', 18, true);
  drawText(pageWidth - marginX - 95, y, 'TAX INVOICE', 14, true);
  y -= 18;
  drawText(marginX, y, businessName, 11, true);
  y -= 14;
  if (branch?.address) {
    drawText(marginX, y, [branch.address, branch.city, branch.state].filter(Boolean).join(', '), 9);
    y -= 12;
  }
  const metaParts = [
    branch?.gstin ? `GSTIN: ${branch.gstin}` : null,
    branch?.phone ? `Ph: ${branch.phone}` : null,
    branch?.email ? `Email: ${branch.email}` : null,
  ].filter(Boolean);
  if (metaParts.length > 0) {
    drawText(marginX, y, metaParts.join('  |  '), 8.5);
    y -= 12;
  }

  y -= 4;
  drawLine(y, 1);
  y -= 18;

  // Invoice Details
  drawText(marginX, y, `Invoice No: ${invoice.invoice_no}`, 10, true);
  drawText(330, y, `Date: ${invoice.invoice_date}`, 10);
  y -= 14;
  drawText(marginX, y, `Customer: ${invoice.customer_name || 'Walk-in Customer'}`, 9.5);
  drawText(330, y, `Mobile: ${invoice.customer_mobile || '-'}`, 9.5);
  y -= 14;
  if (invoice.customer_gstin) {
    drawText(marginX, y, `Customer GSTIN: ${invoice.customer_gstin}`, 9.5);
    y -= 14;
  }
  drawText(marginX, y, `Salesman: ${invoice.salesman_name || '-'}`, 9.5);
  drawText(330, y, `Payment Mode: ${invoice.payment_mode || 'CASH'}`, 9.5);
  y -= 14;
  drawText(marginX, y, `Status: ${invoice.status || 'COMPLETED'}`, 9.5);
  drawText(330, y, `Created By: ${invoice.created_by_name || '-'}`, 9.5);

  y -= 16;
  drawLine(y, 0.8);
  y -= 15;

  // Table Header
  drawText(marginX, y, 'Sr', 9, true);
  drawText(marginX + 28, y, 'Item', 9, true);
  drawText(320, y, 'Qty', 9, true);
  drawText(365, y, 'MRP', 9, true);
  drawText(425, y, 'Disc', 9, true);
  drawText(490, y, 'Net Amt', 9, true);
  y -= 8;
  drawLine(y, 0.5);
  y -= 14;

  // Items
  const maxRows = Math.min(items.length, 32);
  let totalQty = 0;
  let totalMrp = 0;
  for (let i = 0; i < maxRows; i += 1) {
    const it = items[i] || {};
    const qty = Number(it.qty || 1);
    const mrp = Number(it.mrp ?? it.unit_cost ?? it.selling_price ?? 0);
    const net = Number(it.net_amount ?? it.total ?? Number(it.unit_cost ?? it.selling_price ?? mrp) * qty);
    const disc = Math.max(0, mrp * qty - net);
    const name = String(it.product_name || it.name || it.item_code || 'Item').slice(0, 42);
    totalQty += qty;
    totalMrp += mrp * qty;

    drawText(marginX, y, String(i + 1), 8.5);
    drawText(marginX + 28, y, name, 8.5);
    drawText(322, y, String(qty), 8.5);
    drawText(365, y, formatAmount(mrp), 8.5);
    drawText(425, y, formatAmount(disc), 8.5);
    drawText(490, y, formatAmount(net), 8.5);
    y -= 14;
    if (y < 140) break;
  }

  y -= 4;
  drawLine(y, 0.8);
  y -= 18;

  // Summary
  const grandTotal = Number(invoice.total_amount || 0);
  const paidAmount = Number(invoice.paid_amount ?? grandTotal);
  const dueAmount = Number(invoice.due_amount ?? Math.max(0, grandTotal - paidAmount));
  const discountTotal = Math.max(0, totalMrp - grandTotal);

  drawText(marginX, y, `Total Qty: ${totalQty}`, 9.5);
  drawText(365, y, 'Total MRP:', 9.5);
  drawText(490, y, `Rs ${formatAmount(totalMrp)}`, 9.5);
  y -= 14;
  drawText(365, y, 'Discount:', 9.5);
  drawText(490, y, `Rs ${formatAmount(discountTotal)}`, 9.5);
  y -= 16;
  drawText(365, y, 'GRAND TOTAL:', 11, true);
  drawText(482, y, `Rs ${formatAmount(grandTotal)}`, 11, true);
  y -= 15;
  drawText(365, y, 'Amount Paid:', 9.5);
  drawText(490, y, `Rs ${formatAmount(paidAmount)}`, 9.5);
  if (dueAmount > 0) {
    y -= 14;
    drawText(365, y, 'Balance Due:', 9.5, true);
    drawText(490, y, `Rs ${formatAmount(dueAmount)}`, 9.5, true);
  }

  y -= 28;
  drawLine(y, 0.5);
  y -= 16;
  drawText(marginX, y, 'Thank You For Shopping With Hopkid!', 10, true);
  y -= 13;
  drawText(marginX, y, 'Goods once sold can be exchanged within 7 days with original bill & tags.', 8.5);
  y -= 12;
  drawText(marginX, y, `Generated on: ${new Date().toLocaleString('en-IN')}`, 8);

  const streamContent = lines.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj`,
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj',
    `6 0 obj << /Length ${Buffer.byteLength(streamContent, 'utf8')} >> stream\n${streamContent}\nendstream endobj`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
};

module.exports = { buildInvoicePdfBuffer };
