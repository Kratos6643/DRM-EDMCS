import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs/promises';
import { v4 as uuid } from 'uuid';
import { readHeaders, previewCsv } from '../engine/compare.js';
import { detectCsvFormat, delimLabel } from '../engine/csvFormat.js';

const router = Router();

const UPLOAD_DIR = path.resolve('uploads');
await fs.mkdir(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.csv';
    cb(null, `${uuid()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 4 * 1024 * 1024 * 1024 },
});

router.post('/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  let fmt = { delimiter: ',', quote: '"' };
  try { fmt = await detectCsvFormat(req.file.path); } catch {}
  res.json({
    id: path.basename(req.file.filename),
    originalName: req.file.originalname,
    size: req.file.size,
    path: req.file.path,
    delimiter: fmt.delimiter,
    delimiterLabel: delimLabel(fmt.delimiter),
  });
});

router.get('/headers/:id', async (req, res) => {
  try {
    const full = path.join(UPLOAD_DIR, req.params.id);
    await fs.access(full);
    const headers = await readHeaders(full, req.query.delim);
    res.json({ headers });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/preview/:id', async (req, res) => {
  try {
    const full = path.join(UPLOAD_DIR, req.params.id);
    await fs.access(full);
    const limit = Number(req.query.limit) || 100;
    const result = await previewCsv(full, limit, req.query.delim);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const full = path.join(UPLOAD_DIR, req.params.id);
    await fs.unlink(full);
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

export default router;
export { UPLOAD_DIR };
