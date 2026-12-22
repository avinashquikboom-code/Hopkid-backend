const crypto = require('crypto');
const multer = require('multer');
const env = require('../../config/env');
const { main } = require('../../database');
const { badRequest } = require('./errors');

const MAX_BYTES = 5 * 1024 * 1024;

// The type is read from the file's first bytes, never from the name or header the client sent.
// SVG is left out on purpose: it can carry scripts.
const SIGNATURES = [
  { mimeType: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mimeType: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mimeType: 'image/gif', test: (b) => ['GIF87a', 'GIF89a'].includes(b.toString('latin1', 0, 6)) },
  { mimeType: 'image/webp', test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { mimeType: 'image/avif', test: (b) => b.toString('latin1', 4, 8) === 'ftyp' && /avi[fs]/.test(b.toString('latin1', 8, 32)) },
];

const parseMultipart = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
}).single('file');

/** Reads the multipart field "file" into req.file. */
const singleImage = (req, res, next) =>
  parseMultipart(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(badRequest('Images can be at most 5 MB.'));
    if (err) return next(err instanceof multer.MulterError ? badRequest('Upload one image in the "file" field.') : err);
    if (!req.file) return next(badRequest('Choose an image to upload.'));
    return next();
  });

const publicBaseUrl = (req) => env.publicApiUrl || `${req.protocol}://${req.get('host')}`;

/** Stores the uploaded image and returns the fields every upload endpoint responds with. */
async function saveImage(req) {
  const { buffer, originalname, size } = req.file;
  const type = SIGNATURES.find((s) => s.test(buffer));
  if (!type) throw badRequest('Only PNG, JPG, WebP, GIF and AVIF images can be uploaded.');

  const id = crypto.randomUUID();
  const fileName = String(originalname || 'image').slice(-150);
  await main.ecomFile.create({ data: { id, fileName, mimeType: type.mimeType, size, data: buffer } });
  const url = `${publicBaseUrl(req)}/api/v1/files/${id}`;
  return { url, storageKey: id, fileName, mimeType: type.mimeType, fileSize: size };
}

module.exports = { singleImage, saveImage };
