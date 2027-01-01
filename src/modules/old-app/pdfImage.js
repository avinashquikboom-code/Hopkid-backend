/** Photos for the PDFs: JPEG as it is, and PNG with its transparency taken out. Others give null. */
const zlib = require('zlib');

const SIZES = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
function jpeg(bytes) {
  for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    if (!SIZES.has(bytes[at + 1])) continue;
    const parts = bytes[at + 9];
    const color = { 1: '/DeviceGray', 3: '/DeviceRGB' }[parts];
    return color ? { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5), color, filter: '/DCTDecode', data: bytes } : null;
  }
  return null;
}

const paeth = (a, b, c) => {
  const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};
const MAX_PIXELS = 16e6;
function png(bytes) {
  const [width, height, depth, type, , , interlaced] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20), ...bytes.subarray(24, 29)];
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !channels || interlaced || width * height > MAX_PIXELS) return null;
  const packed = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(at);
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') packed.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const line = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(packed), { maxOutputLength: (line + 1) * height });
  if (raw.length < (line + 1) * height) return null;
  const colors = channels > 2 ? 3 : 1;
  const out = Buffer.alloc(width * height * colors);
  let before = Buffer.alloc(line);
  for (let y = 0; y < height; y += 1) {
    const kind = raw[y * (line + 1)];
    const row = raw.subarray(y * (line + 1) + 1, (y + 1) * (line + 1));
    for (let x = 0; x < line; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const corner = x >= channels ? before[x - channels] : 0;
      row[x] += kind === 1 ? left : kind === 2 ? before[x] : kind === 3 ? (left + before[x]) >> 1 : kind === 4 ? paeth(left, before[x], corner) : 0;
    }
    for (let x = 0; x < width; x += 1) {
      // See-through parts turn white.
      const alpha = channels % 2 ? 255 : row[(x + 1) * channels - 1];
      for (let c = 0; c < colors; c += 1) out[(y * width + x) * colors + c] = Math.round((row[x * channels + c] * alpha + 255 * (255 - alpha)) / 255);
    }
    before = row;
  }
  return { width, height, color: colors === 3 ? '/DeviceRGB' : '/DeviceGray', filter: '/FlateDecode', data: zlib.deflateSync(out) };
}

function pdfImage(file) {
  const bytes = Buffer.from(file.data);
  try {
    return { 'image/jpeg': jpeg, 'image/png': png }[file.mime_type]?.(bytes) ?? null;
  } catch {
    return null;
  }
}

module.exports = { pdfImage };
