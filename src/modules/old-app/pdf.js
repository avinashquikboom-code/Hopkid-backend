/** Reports as PDF: a title, a few figures and tables over as many pages as they need. No dependencies. */

// Widths of Helvetica for the characters from space to ~, in thousandths of the size of the letters.
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const widthOf = (text, size) => [...text].reduce((sum, c) => sum + (WIDTHS[c.charCodeAt(0) - 32] ?? 556), 0) * (size / 1000);
/** The built-in letters of PDF cover western text only. */
const plain = (value) => String(value ?? '').replace(/₹\s*/g, 'Rs ').replace(/[–—]/g, '-').replace(/[^\x20-\x7e]/g, '?');
const escaped = (text) => text.replace(/[\\()]/g, '\\$&');
const fit = (value, width, size) => {
  let text = plain(value);
  if (widthOf(text, size) <= width) return text;
  while (text && widthOf(`${text}..`, size) > width) text = text.slice(0, -1);
  return `${text}..`;
};

const COLORS = { ink: '0.06 0.09 0.16', soft: '0.39 0.45 0.55', line: '0.89 0.91 0.94', brand: '0.23 0.64 0.55', stripe: '0.97 0.98 0.99', white: '1 1 1' };

/**
 * @param sections [{ heading, note, figures: [[label, value]], columns: [[title, share, 'right']], rows: [[...]], image, newPage }]
 *                 share is the part of the width that a column gets. image comes from pdfImage.
 */
function buildPdf({ title, lines = [], sections = [], landscape = false }) {
  const [width, height] = landscape ? [842, 595] : [595, 842];
  const margin = 32;
  const inner = width - margin * 2;
  const pages = [];
  const images = [];
  let ops;
  let y;
  const rect = (x, bottom, w, h, color) => ops.push(`${COLORS[color]} rg ${x.toFixed(1)} ${bottom.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  const write = (x, value, { size = 8, bold = false, color = 'ink', space = inner, right = false } = {}) => {
    const text = fit(value, space, bold ? size * 1.06 : size);
    const left = right ? x + space - widthOf(text, bold ? size * 1.06 : size) : x;
    ops.push(`BT ${COLORS[color]} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${left.toFixed(1)} ${y.toFixed(1)} Td (${escaped(text)}) Tj ET`);
  };
  const turnPage = () => {
    ops = [];
    pages.push(ops);
    y = height - margin - 8;
  };
  const need = (space, again) => {
    if (y - space > margin + 14) return;
    turnPage();
    again?.();
  };

  turnPage();
  rect(0, height - 78, width, 78, 'ink');
  rect(0, height - 81, width, 3, 'brand');
  y = height - 32;
  write(margin, title, { size: 15, bold: true, color: 'white' });
  for (const line of lines.slice(0, 2)) {
    y -= 15;
    write(margin, line, { size: 9, color: 'line' });
  }
  y = height - 104;

  sections.forEach((section, index) => {
    if (section.newPage && index) turnPage();
    need(60);
    if (section.heading) {
      write(margin, section.heading, { size: 11, bold: true });
      y -= 14;
    }
    if (section.note) {
      write(margin, section.note, { size: 8, color: 'soft' });
      y -= 14;
    }
    if (section.figures?.length) {
      const each = inner / section.figures.length;
      y -= 8;
      section.figures.forEach(([, value], i) => write(margin + i * each, value, { size: 14, bold: true, space: each - 6 }));
      y -= 11;
      section.figures.forEach(([label], i) => write(margin + i * each, label, { size: 7, color: 'soft', space: each - 6 }));
      y -= 18;
    }
    if (section.columns) {
      const shares = section.columns.reduce((sum, [, share]) => sum + share, 0);
      const cells = (row, style) => {
        let x = margin;
        section.columns.forEach(([, share, align], i) => {
          const space = (inner * share) / shares;
          write(x + 4, row[i], { ...style, space: space - 8, right: align === 'right' });
          x += space;
        });
      };
      const head = () => {
        rect(margin, y - 5, inner, 15, 'brand');
        cells(section.columns.map(([name]) => name), { size: 8, bold: true, color: 'white' });
        y -= 16;
      };
      head();
      section.rows.forEach((row, i) => {
        need(14, head);
        if (i % 2) rect(margin, y - 4.5, inner, 14, 'stripe');
        cells(row, { size: 8, bold: row.bold });
        y -= 14;
      });
      if (!section.rows.length) {
        write(margin + 4, 'Nothing was recorded.', { color: 'soft' });
        y -= 14;
      }
      y -= 12;
    }
    if (section.image) {
      const { width: w, height: h } = section.image;
      // A photo that would get too small here gets a page of its own.
      if (y < height / 2) turnPage();
      const scale = Math.min(inner / w, (y - margin - 14) / h, 1);
      images.push(section.image);
      ops.push(`q ${(w * scale).toFixed(1)} 0 0 ${(h * scale).toFixed(1)} ${margin} ${(y - h * scale).toFixed(1)} cm /I${images.length} Do Q`);
      y -= h * scale + 12;
    }
  });

  const made = `Hopkid  |  ${new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}`;
  pages.forEach((page, i) => {
    ops = page;
    y = margin - 10;
    write(margin, made, { size: 7.5, color: 'soft' });
    write(margin, `Page ${i + 1} of ${pages.length}`, { size: 7.5, color: 'soft', right: true });
  });

  // Objects 1 to 4 are the catalogue, the page tree and the two fonts; then two for each page, then the photos.
  const photos = images.length ? ` /XObject << ${images.map((_, i) => `/I${i + 1} ${5 + pages.length * 2 + i} 0 R`).join(' ')} >>` : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    ...pages.flatMap((page, i) => {
      const content = page.join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${photos} >> /Contents ${6 + i * 2} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
    ...images.map(({ width: w, height: h, color, filter, data }) => `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace ${color} /BitsPerComponent 8 /Filter ${filter} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`),
  ];
  const parts = ['%PDF-1.4\n'];
  let at = parts[0].length;
  const places = objects.map((object, i) => {
    const text = `${i + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(text);
    at += text.length;
    return at - text.length;
  });
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF`);
  return Buffer.from(parts.join(''), 'latin1');
}

const sendPdf = (res, name, report) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${String(name).replace(/[^\w.-]/g, '-')}.pdf"`);
  return res.send(buildPdf(report));
};

module.exports = { buildPdf, sendPdf };
