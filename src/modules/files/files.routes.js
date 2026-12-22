/** Serves uploaded images. The random id is the only way to find one, and a file never changes. */
const express = require('express');
const { main } = require('../../database');
const { handle } = require('../../common/http/respond');
const { notFound } = require('../../common/http/errors');

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

router.get('/:id', handle(async (req, res) => {
  const file = UUID_RE.test(req.params.id) ? await main.ecomFile.findUnique({ where: { id: req.params.id } }) : null;
  if (!file) throw notFound('File not found.');
  res.set({
    'Content-Type': file.mimeType,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.send(Buffer.from(file.data));
}));

module.exports = router;
