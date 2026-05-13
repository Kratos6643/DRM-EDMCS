import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import filesRouter from './src/routes/files.js';
import compareRouter from './src/routes/compare.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json({ limit: '50mb' }));

app.use('/api/files', filesRouter);
app.use('/api/compare', compareRouter);
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal error' });
});

const PORT = Number(process.env.PORT) || 5173;
app.listen(PORT, () => {
  console.log(`\n  DRM x EDMCS Comparator running at:`);
  console.log(`  http://localhost:${PORT}\n`);
});
