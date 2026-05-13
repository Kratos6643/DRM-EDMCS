async function jsonOrThrow(res) {
  if (!res.ok) {
    const body = await res.text();
    try { throw new Error(JSON.parse(body).error || body); }
    catch { throw new Error(body || res.statusText); }
  }
  return res.json();
}

export async function uploadFile(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/files/upload', { method: 'POST', body: fd });
  return jsonOrThrow(res);
}

export async function getHeaders(id, delim) {
  const q = delim ? `?delim=${encodeURIComponent(delim)}` : '';
  return jsonOrThrow(await fetch(`/api/files/headers/${id}${q}`));
}

export async function previewFile(id, limit = 100, delim) {
  const params = new URLSearchParams({ limit });
  if (delim) params.set('delim', delim);
  return jsonOrThrow(await fetch(`/api/files/preview/${id}?${params}`));
}

export async function clearFile(id) {
  return jsonOrThrow(await fetch(`/api/files/${id}`, { method: 'DELETE' }));
}

export async function fetchMappingPairs(payload) {
  const res = await fetch('/api/compare/mapping-pairs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return jsonOrThrow(res);
}

export async function validateSetup(payload) {
  const res = await fetch('/api/compare/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return jsonOrThrow(res);
}

export async function fetchDrilldown(jobId, keys) {
  const res = await fetch(`/api/compare/drilldown/${jobId}?keys=${encodeURIComponent(JSON.stringify(keys))}`);
  return jsonOrThrow(res);
}

export async function startRun(config) {
  const res = await fetch('/api/compare/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
  return jsonOrThrow(res);
}

export function subscribeEvents(jobId, onEvent) {
  const ev = new EventSource(`/api/compare/events/${jobId}`);
  ev.onmessage = (m) => {
    try { onEvent(JSON.parse(m.data)); } catch {}
  };
  ev.onerror = () => { ev.close(); };
  return () => ev.close();
}

export async function getResult(jobId) {
  return jsonOrThrow(await fetch(`/api/compare/result/${jobId}`));
}

export function downloadUrl(filename) {
  return `/api/compare/download/${encodeURIComponent(filename)}`;
}
