import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import { runComparison } from '../engine/compare.js';
import { getMappingPairs } from '../engine/mapping.js';
import { writeActionScript, writeCsv } from '../engine/excel.js';
import { createJob, getJob, appendLog, finishJob, failJob } from '../jobStore.js';
import { UPLOAD_DIR } from './files.js';

const router = Router();
const OUTPUT_DIR = path.resolve('outputs');
await fs.mkdir(OUTPUT_DIR, { recursive: true });

function resolveUploadId(id) {
  if (!id) return null;
  return path.join(UPLOAD_DIR, path.basename(id));
}

router.post('/mapping-pairs', async (req, res) => {
  try {
    const { mapping_id, drm_id, edmcs_id } = req.body;
    const mp = resolveUploadId(mapping_id);
    const dp = resolveUploadId(drm_id);
    const ep = resolveUploadId(edmcs_id);
    if (!mp || !dp || !ep) return res.status(400).json({ error: 'Missing file ids' });

    const { readHeaders } = await import('../engine/compare.js');
    const [drmHeaders, edmcsHeaders] = await Promise.all([readHeaders(dp), readHeaders(ep)]);
    const pairs = await getMappingPairs(mp, drmHeaders, edmcsHeaders);
    res.json({ pairs, drmHeaders, edmcsHeaders });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/run', async (req, res) => {
  try {
    const body = req.body;
    const config = {
      drm_file: resolveUploadId(body.drm_id),
      edmcs_file: resolveUploadId(body.edmcs_id),
      mapping_file: body.mapping_id ? resolveUploadId(body.mapping_id) : '',
      calc_props_file: body.calc_id ? resolveUploadId(body.calc_id) : '',
      drm_keys: body.drm_keys || [],
      edmcs_keys: body.edmcs_keys || [],
      mapping_mode: body.mapping_mode || 'no',
      viewpoint_name: body.viewpoint_name || 'Viewpoint',
      selected_fields: body.selected_fields || [],
    };
    if (!config.drm_file || !config.edmcs_file) {
      return res.status(400).json({ error: 'DRM and EDMCS files are required' });
    }

    const job = createJob();
    res.json({ jobId: job.id });

    runJob(job, config).catch((err) => failJob(job, err));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function runJob(job, config) {
  job.status = 'running';
  const log = (msg) => appendLog(job, msg);
  try {
    const result = await runComparison(config, log);

    log('Writing output files...');
    const keyHeaders = result.pairs.length
      ? Array.from({ length: result.keyCount }, (_, i) => `Key_${i + 1}`)
      : [];

    const missingHeaders = [...keyHeaders];
    const extraHeaders = [...keyHeaders];
    const detailHeaders = [...keyHeaders, 'Field', 'DRM_Val', 'EDMCS_Val', 'Rule'];

    const missingExtraRows = [
      ...result.missing.map((r) => ({ ...r, Source: 'DRM', Status: 'MISSING_IN_EDMCS' })),
      ...result.extra.map((r) => ({ ...r, Source: 'EDMCS', Status: 'EXTRA_IN_EDMCS' })),
    ];

    const missingExtraFile = await writeCsv(
      OUTPUT_DIR,
      'Missing_Extra',
      [...keyHeaders, 'Source', 'Status'],
      missingExtraRows
    );
    const detailFile = await writeCsv(OUTPUT_DIR, 'Detailed_Diffs', detailHeaders, result.detail);
    const actionFile = await writeActionScript(
      OUTPUT_DIR,
      config.viewpoint_name,
      result.keyCount,
      result.pairs,
      result.actionRows
    );

    log('Done.');
    finishJob(job, {
      stats: result.stats,
      pairs: result.pairs,
      keyCount: result.keyCount,
      missing: result.missing,
      extra: result.extra,
      detail: result.detail,
      downloads: {
        missingExtra: missingExtraFile,
        detail: detailFile,
        action: actionFile,
      },
    });
  } catch (err) {
    log(`ERROR: ${err.message}`);
    failJob(job, err);
  }
}

router.get('/events/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) return res.status(404).end();

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (evt) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };

  for (const entry of job.log) send({ type: 'log', ...entry });
  if (job.status === 'done') { send({ type: 'done' }); res.end(); return; }
  if (job.status === 'error') { send({ type: 'error', message: job.error }); res.end(); return; }

  const listener = (evt) => {
    send(evt);
    if (evt.type === 'done' || evt.type === 'error') {
      job.listeners.delete(listener);
      res.end();
    }
  };
  job.listeners.add(listener);

  req.on('close', () => {
    job.listeners.delete(listener);
  });
});

router.get('/result/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(202).json({ status: job.status, error: job.error });
  res.json(job.result);
});

router.get('/download/:filename', async (req, res) => {
  const filename = path.basename(req.params.filename);
  const full = path.join(OUTPUT_DIR, filename);
  try {
    await fs.access(full);
    res.download(full, filename);
  } catch {
    res.status(404).json({ error: 'File not found' });
  }
});

export default router;
