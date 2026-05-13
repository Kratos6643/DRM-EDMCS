import fs from 'node:fs/promises';

const CANDIDATES = [',', '\t', ';', '|'];

export async function detectCsvFormat(filePath) {
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

    const lines = text.split(/\r?\n/).filter((l) => l.length > 0).slice(0, 8);
    if (!lines.length) return { delimiter: ',', quote: '"' };

    const counts = new Map(CANDIDATES.map((d) => [d, []]));

    for (const line of lines) {
      const per = new Map(CANDIDATES.map((d) => [d, 0]));
      let inQuote = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') {
          if (inQuote && line[i + 1] === '"') { i++; continue; }
          inQuote = !inQuote;
        } else if (!inQuote && per.has(c)) {
          per.set(c, per.get(c) + 1);
        }
      }
      for (const [d, n] of per) counts.get(d).push(n);
    }

    // Score: candidate is the one with the highest minimum per-line count
    // (consistent presence across rows is the strongest signal).
    let best = ',';
    let bestScore = -1;
    for (const [d, arr] of counts) {
      const min = Math.min(...arr);
      const sum = arr.reduce((a, b) => a + b, 0);
      const score = min * 1000 + sum; // prefer consistency, break ties by total
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return { delimiter: best, quote: '"' };
  } finally {
    await fh.close();
  }
}

export function delimLabel(d) {
  if (d === '\t') return 'tab';
  if (d === ',') return 'comma';
  if (d === ';') return 'semicolon';
  if (d === '|') return 'pipe';
  return d;
}
