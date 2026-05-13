const jobs = new Map();

export function createJob() {
  const id = cryptoId();
  const job = {
    id,
    status: 'pending',
    log: [],
    listeners: new Set(),
    result: null,
    error: null,
    createdAt: Date.now(),
  };
  jobs.set(id, job);
  return job;
}

export function getJob(id) {
  return jobs.get(id);
}

export function appendLog(job, msg) {
  const entry = { t: Date.now(), msg };
  job.log.push(entry);
  for (const l of job.listeners) {
    try { l({ type: 'log', ...entry }); } catch {}
  }
}

export function finishJob(job, result) {
  job.status = 'done';
  job.result = result;
  for (const l of job.listeners) {
    try { l({ type: 'done' }); } catch {}
  }
}

export function failJob(job, err) {
  job.status = 'error';
  job.error = err.message || String(err);
  for (const l of job.listeners) {
    try { l({ type: 'error', message: job.error }); } catch {}
  }
}

function cryptoId() {
  return 'j_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
