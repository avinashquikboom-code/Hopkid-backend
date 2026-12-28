/** Private HR files: receipts, papers, task photos. Unlike shop images they always need a sign-in. */
const crypto = require('crypto');
const multer = require('multer');
const { crm } = require('../../../database');
const { badRequest, notFound } = require('../../../common/http/errors');
const { hasCrmPermission } = require('../../crm/middleware/crmAuth');
const { branchOf } = require('./access');

const MAX_BYTES = 5 * 1024 * 1024;
const starts = (bytes) => (b) => b.subarray(0, bytes.length).equals(Buffer.from(bytes));
/** The type is read from the first bytes, never from the name or header the client sent. */
const TYPES = [
  { mime: 'application/pdf', test: (b) => b.toString('latin1', 0, 5) === '%PDF-' },
  { mime: 'image/png', test: starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mime: 'image/jpeg', test: starts([0xff, 0xd8, 0xff]) },
  { mime: 'image/webp', test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
];

const parse = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } }).single('file');
const readUpload = (req, res, next) =>
  parse(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(badRequest('Files can be at most 5 MB.'));
    if (err) return next(err instanceof multer.MulterError ? badRequest('Upload one file in the "file" field.') : err);
    return next(req.file ? undefined : badRequest('Choose a file to upload.'));
  });

async function storeFile({ file, employeeId = null, userId, imagesOnly = false }) {
  const type = TYPES.find((t) => t.test(file.buffer));
  if (!type || (imagesOnly && !type.mime.startsWith('image/'))) throw badRequest(imagesOnly ? 'Only PNG, JPG and WebP images can be uploaded.' : 'Only PDF, PNG, JPG and WebP files can be uploaded.');
  const id = crypto.randomUUID();
  const fileName = String(file.originalname || 'file').replace(/[^\w. ()-]/g, '_').slice(-120);
  await crm.hrFile.create({ data: { id, employee_id: employeeId, file_name: fileName, mime_type: type.mime, size: file.size, data: file.buffer, uploaded_by: userId } });
  return { id, file_name: fileName, mime_type: type.mime, size: file.size };
}

/** A file id that this employee uploaded, so that nobody can attach somebody else's paper. */
async function assertOwnFile(id, employeeId, tx = crm) {
  if (!id) return null;
  const file = await tx.hrFile.findFirst({ where: { id: String(id), employee_id: employeeId }, select: { id: true } });
  if (!file) throw badRequest('The attached file was not found. Please upload it again.');
  return file.id;
}

async function readFile(id, user) {
  const missing = notFound('File not found');
  const file = await crm.hrFile.findUnique({ where: { id: String(id) } });
  if (!file) throw missing;
  if (file.employee_id === null) return file;
  const owner = await crm.crmEmployee.findUnique({ where: { id: file.employee_id }, select: { userId: true, branchId: true } });
  if (owner?.userId === user.id) return file;
  const mayReview = ['hr_staff', 'hr_payroll', 'hr_tasks'].some((area) => hasCrmPermission(user, area, 'canView'));
  // Who only decides on attendance sees what was sent with a correction, and no other paper.
  const isProof = async () => hasCrmPermission(user, 'hr_attendance', 'canView') && Boolean(await crm.hrAttendanceCorrection.findFirst({ where: { proof_file_id: file.id }, select: { id: true } }));
  if ((!branchOf(user) || branchOf(user) === owner?.branchId) && (mayReview || (await isProof()))) return file;
  // The same answer as for a file that does not exist, so that ids cannot be tried out.
  throw missing;
}

const sendFile = (res, file) => {
  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${file.file_name}"`);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(Buffer.from(file.data));
};

module.exports = { readUpload, storeFile, assertOwnFile, readFile, sendFile };
