import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import { runComparison, checkDuplicates, drilldownRecord, readHeaders } from '../engine/compare.js';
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
    const { mapping_id, drm_id, edmcs_id, drm_delim, edmcs_delim } = req.body;
    const mp = resolveUploadId(mapping_id);
    const dp = resolveUploadId(drm_id);
    const ep = resolveUploadId(edmcs_id);
    if (!mp || !dp || !ep) return res.status(400).json({ error: 'Missing file ids' });

    const [drmHeaders, edmcsHeaders] = await Promise.all([
      readHeaders(dp, drm_delim),
      readHeaders(ep, edmcs_delim),
    ]);
    const pairs = await getMappingPairs(mp, drmHeaders, edmcsHeaders);
    res.json({ pairs, drmHeaders, edmcsHeaders });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/validate', async (req, res) => {
  try {
    const body = req.body;
    const drmFile = resolveUploadId(body.drm_id);
    const edmcsFile = resolveUploadId(body.edmcs_id);
    if (!drmFile || !edmcsFile) return res.status(400).json({ error: 'DRM and EDMCS files are required' });
    if (!Array.isArray(body.drm_keys) || !Array.isArray(body.edmcs_keys)) {
      return res.status(400).json({ error: 'Key columns missing' });
    }
    if (body.drm_keys.length !== body.edmcs_keys.length) {
      return res.status(400).json({ error: 'DRM and EDMCS must have the same number of key columns' });
    }
    if (body.drm_keys.some((k) => !k) || body.edmcs_keys.some((k) => !k)) {
      return res.status(400).json({ error: 'All key column slots must be filled' });
    }

    const keyRules = Array.isArray(body.key_rules) ? body.key_rules : [];
    const [dDups, eDups] = await Promise.all([
      checkDuplicates(drmFile, body.drm_keys, body.drm_delim, keyRules),
      checkDuplicates(edmcsFile, body.edmcs_keys, body.edmcs_delim, keyRules),
    ]);

    res.json({
      ok: dDups.count === 0 && eDups.count === 0,
      drm: dDups,
      edmcs: eDups,
    });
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
      drm_delim: body.drm_delim || null,
      edmcs_delim: body.edmcs_delim || null,
      key_rules: Array.isArray(body.key_rules) ? body.key_rules : [],
    };
    if (!config.drm_file || !config.edmcs_file) {
      return res.status(400).json({ error: 'DRM and EDMCS files are required' });
    }

    const job = createJob();
    job.config = config;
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
    const keyHeaders = Array.from({ length: result.keyCount }, (_, i) => `Key_${i + 1}`);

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
    const detailFile = await writeCsv(
      OUTPUT_DIR,
      'Detailed_Diffs',
      [...keyHeaders, 'Field', 'DRM_Val', 'EDMCS_Val', 'Rule'],
      result.detail
    );
    const mainFile = await writeCsv(
      OUTPUT_DIR,
      'Main_Results',
      [...keyHeaders, 'Status', 'DiffCount', 'Diffs'],
      result.main
    );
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
      drmKeys: result.drmKeys,
      edmcsKeys: result.edmcsKeys,
      main: result.main,
      missing: result.missing,
      extra: result.extra,
      detail: result.detail,
      downloads: {
        action: actionFile,
        main: mainFile,
        detail: detailFile,
        missingExtra: missingExtraFile,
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

router.get('/drilldown/:jobId', async (req, res) => {
  try {
    const job = getJob(req.params.jobId);
    if (!job || !job.config) return res.status(404).json({ error: 'Job not found' });
    const keysParam = req.query.keys;
    if (!keysParam) return res.status(400).json({ error: 'Missing keys query param' });
    let keyVals;
    try { keyVals = JSON.parse(String(keysParam)); }
    catch { return res.status(400).json({ error: 'keys must be a JSON array' }); }
    if (!Array.isArray(keyVals)) return res.status(400).json({ error: 'keys must be a JSON array' });
    const data = await drilldownRecord(
      job.config.drm_file,
      job.config.edmcs_file,
      job.config.drm_keys,
      job.config.edmcs_keys,
      keyVals,
      {
        drmDelim: job.config.drm_delim,
        edmcsDelim: job.config.edmcs_delim,
        keyRules: job.config.key_rules || [],
      },
    );
    res.json({ ...data, drmKeys: job.config.drm_keys, edmcsKeys: job.config.edmcs_keys });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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
