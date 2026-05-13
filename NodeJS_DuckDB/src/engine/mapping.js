import fs from 'node:fs/promises';

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === ',') { out.push(cur); cur = ''; }
      else if (c === '"' && cur === '') inQ = true;
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

export async function parseCsv(filePath) {
  const text = await fs.readFile(filePath, 'utf8');
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = parseCsvLine(lines[0]).map((h) => h.trim());
  const rows = lines.slice(1).map((l) => {
    const cells = parseCsvLine(l);
    const row = {};
    headers.forEach((h, i) => { row[h] = cells[i] ?? ''; });
    return row;
  });
  return { headers, rows };
}

export async function getMappingPairs(mappingFile, drmHeaders, edmcsHeaders) {
  const { headers, rows } = await parseCsv(mappingFile);
  const dh = headers.find((c) => c.toLowerCase() === 'drm properties');
  const eh = headers.find((c) => c.toLowerCase() === 'edmcs properties');
  const rh = headers.find((c) => c.toLowerCase() === 'rule');
  if (!dh || !eh) {
    throw new Error("Mapping file must have 'DRM Properties' and 'EDMCS Properties' columns.");
  }
  const drmSet = new Set(drmHeaders);
  const edmcsSet = new Set(edmcsHeaders);
  const pairs = [];
  for (const row of rows) {
    const dProp = (row[dh] ?? '').trim();
    const eProp = (row[eh] ?? '').trim();
    const rule = rh ? (row[rh] ?? '').trim() : '';
    if (dProp && eProp && drmSet.has(dProp) && edmcsSet.has(eProp)) {
      pairs.push({ drm: dProp, edmcs: eProp, rule });
    }
  }
  return pairs;
}

export async function getCalcProps(calcFile) {
  if (!calcFile) return new Set();
  const { rows, headers } = await parseCsv(calcFile);
  if (headers.length < 2) return new Set();
  const propCol = headers[0];
  const flagCol = headers[1];
  const out = new Set();
  for (const row of rows) {
    const flag = String(row[flagCol] ?? '').trim().toLowerCase();
    if (['true', 'yes', '1'].includes(flag)) {
      const name = String(row[propCol] ?? '').trim();
      if (name) out.add(name);
    }
  }
  return out;
}
