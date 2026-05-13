import { createDb, q, lit } from '../db.js';
import { buildNormalizeExpr } from './normalize.js';
import { getMappingPairs, getCalcProps } from './mapping.js';
import { detectCsvFormat } from './csvFormat.js';

function readCsvSql(filePath, delim) {
  return `read_csv(${lit(filePath)}, delim=${lit(delim)}, quote='"', escape='"', header=true, all_varchar=true, ignore_errors=true, null_padding=true, strict_mode=false)`;
}

export async function readHeaders(filePath, delim) {
  const d = delim || (await detectCsvFormat(filePath)).delimiter;
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW v AS SELECT * FROM ${readCsvSql(filePath, d)}`);
    const cols = await db.all(`DESCRIBE v`);
    return cols.map((c) => c.column_name);
  } finally {
    await db.close();
  }
}

export async function previewCsv(filePath, limit = 100, delim) {
  const d = delim || (await detectCsvFormat(filePath)).delimiter;
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW v AS SELECT * FROM ${readCsvSql(filePath, d)}`);
    const cols = await db.all(`DESCRIBE v`);
    const headers = cols.map((c) => c.column_name);
    const rows = await db.all(`SELECT * FROM v LIMIT ${Number(limit) || 100}`);
    const total = (await db.all(`SELECT COUNT(*) AS n FROM v`))[0].n;
    return { headers, rows, total: Number(total), delimiter: d };
  } finally {
    await db.close();
  }
}

export async function checkDuplicates(filePath, keys, delim, keyRules = []) {
  if (!keys || !keys.length) return { count: 0, samples: [] };
  const d = delim || (await detectCsvFormat(filePath)).delimiter;
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW v AS SELECT * FROM ${readCsvSql(filePath, d)}`);
    const keyExprs = keys.map((k, i) => {
      const rule = keyRules[i] || '';
      const expr = rule ? buildNormalizeExpr(q(k), rule) : q(k);
      return `${expr} AS ${q(`Key_${i + 1}`)}`;
    }).join(', ');
    const keyGroup = keys.map((k, i) => {
      const rule = keyRules[i] || '';
      return rule ? buildNormalizeExpr(q(k), rule) : q(k);
    }).join(', ');
    const dupRows = await db.all(`
      SELECT ${keyExprs}, COUNT(*) AS n
      FROM v
      GROUP BY ${keyGroup}
      HAVING COUNT(*) > 1
      ORDER BY n DESC
      LIMIT 5
    `);
    const total = await db.all(`
      SELECT COUNT(*) AS n FROM (
        SELECT ${keyGroup} FROM v GROUP BY ${keyGroup} HAVING COUNT(*) > 1
      )
    `);
    return {
      count: Number(total[0].n),
      samples: dupRows.map((r) => {
        const out = {};
        for (const [k, v] of Object.entries(r)) {
          out[k] = typeof v === 'bigint' ? v.toString() : v;
        }
        return out;
      }),
    };
  } finally {
    await db.close();
  }
}

export async function drilldownRecord(drmFile, edmcsFile, dKeys, eKeys, keyVals, opts = {}) {
  const dDelim = opts.drmDelim || (await detectCsvFormat(drmFile)).delimiter;
  const eDelim = opts.edmcsDelim || (await detectCsvFormat(edmcsFile)).delimiter;
  const keyRules = opts.keyRules || [];
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW drm AS SELECT * FROM ${readCsvSql(drmFile, dDelim)}`);
    await db.exec(`CREATE VIEW edmcs AS SELECT * FROM ${readCsvSql(edmcsFile, eDelim)}`);

    const buildCond = (cols) => cols.map((k, i) => {
      const rule = keyRules[i] || '';
      const expr = rule ? buildNormalizeExpr(q(k), rule) : q(k);
      return `${expr} = ${lit(keyVals[i] ?? '')}`;
    }).join(' AND ');

    const [drm] = await db.all(`SELECT * FROM drm WHERE ${buildCond(dKeys)} LIMIT 1`);
    const [edmcs] = await db.all(`SELECT * FROM edmcs WHERE ${buildCond(eKeys)} LIMIT 1`);
    return {
      drm: drm ? stringify(drm) : null,
      edmcs: edmcs ? stringify(edmcs) : null,
    };
  } finally {
    await db.close();
  }
}

export async function runComparison(config, log = console.log) {
  const t0 = Date.now();
  log('Starting DRM x EDMCS DuckDB Comparator...');

  const dKeys = config.drm_keys || config.key_columns || [];
  const eKeys = config.edmcs_keys || config.key_columns || [];
  if (!dKeys.length || dKeys.length !== eKeys.length) {
    throw new Error('You must specify a matching number of DRM and EDMCS key columns.');
  }

  const db = await createDb();
  try {
    log('Indexing CSV files...');
    const dDelim = config.drm_delim || (await detectCsvFormat(config.drm_file)).delimiter;
    const eDelim = config.edmcs_delim || (await detectCsvFormat(config.edmcs_file)).delimiter;
    log(`Detected delimiters — DRM: ${JSON.stringify(dDelim)}  EDMCS: ${JSON.stringify(eDelim)}`);
    await db.exec(`CREATE VIEW drm AS SELECT * FROM ${readCsvSql(config.drm_file, dDelim)}`);
    await db.exec(`CREATE VIEW edmcs AS SELECT * FROM ${readCsvSql(config.edmcs_file, eDelim)}`);

    const drmHeaders = (await db.all('DESCRIBE drm')).map((c) => c.column_name);
    const edmcsHeaders = (await db.all('DESCRIBE edmcs')).map((c) => c.column_name);

    const drmCount = Number((await db.all('SELECT COUNT(*) AS n FROM drm'))[0].n);
    const edmcsCount = Number((await db.all('SELECT COUNT(*) AS n FROM edmcs'))[0].n);
    log(`DRM rows: ${drmCount.toLocaleString()} | EDMCS rows: ${edmcsCount.toLocaleString()}`);

    let pairs;
    if (Array.isArray(config.selected_fields) && config.selected_fields.length) {
      pairs = config.selected_fields;
    } else if ((config.mapping_mode || '').toLowerCase() === 'yes' && config.mapping_file) {
      pairs = await getMappingPairs(config.mapping_file, drmHeaders, edmcsHeaders);
    } else {
      pairs = [];
      const eSet = new Set(edmcsHeaders);
      for (const h of drmHeaders) {
        if (eSet.has(h) && !dKeys.includes(h) && !eKeys.includes(h)) {
          pairs.push({ drm: h, edmcs: h, rule: '' });
        }
      }
    }
    pairs = pairs.filter((p) => !dKeys.includes(p.drm) && !eKeys.includes(p.edmcs));
    log(`Comparing ${pairs.length} fields across ${dKeys.length} key column(s).`);

    const keyRules = Array.isArray(config.key_rules) ? config.key_rules : [];
    if (keyRules.some(Boolean)) {
      log(`Applying key rules: ${keyRules.map((r, i) => `Key_${i + 1}=${r || '∅'}`).join(', ')}`);
    }

    const dKeyExpr = (i) => {
      const r = keyRules[i] || '';
      return r ? buildNormalizeExpr(`d.${q(dKeys[i])}`, r) : `d.${q(dKeys[i])}`;
    };
    const eKeyExpr = (i) => {
      const r = keyRules[i] || '';
      return r ? buildNormalizeExpr(`e.${q(eKeys[i])}`, r) : `e.${q(eKeys[i])}`;
    };

    const joinCond = dKeys.map((_, i) => `${dKeyExpr(i)} = ${eKeyExpr(i)}`).join(' AND ');
    const keySelD = dKeys.map((_, i) => `${dKeyExpr(i)} AS ${q(`Key_${i + 1}`)}`).join(', ');
    const keySelE = eKeys.map((_, i) => `${eKeyExpr(i)} AS ${q(`Key_${i + 1}`)}`).join(', ');

    log('Finding rows missing in EDMCS...');
    const missing = await db.all(`
      SELECT ${keySelD}
      FROM drm d LEFT JOIN edmcs e ON ${joinCond}
      WHERE e.${q(eKeys[0])} IS NULL
    `);

    log('Finding rows extra in EDMCS...');
    const extra = await db.all(`
      SELECT ${keySelE}
      FROM edmcs e LEFT JOIN drm d ON ${joinCond}
      WHERE d.${q(dKeys[0])} IS NULL
    `);

    log(`Missing in EDMCS: ${missing.length.toLocaleString()} | Extra in EDMCS: ${extra.length.toLocaleString()}`);

    let detail = [];
    if (pairs.length) {
      log('Diffing common rows field-by-field...');
      const diffQueries = pairs.map((p) => {
        const dExpr = buildNormalizeExpr(`d.${q(p.drm)}`, p.rule);
        const eExpr = buildNormalizeExpr(`e.${q(p.edmcs)}`, p.rule);
        return `
          SELECT ${keySelD},
                 ${lit(`${p.drm} -> ${p.edmcs}`)} AS Field,
                 d.${q(p.drm)} AS DRM_Val,
                 e.${q(p.edmcs)} AS EDMCS_Val,
                 ${lit(p.rule || '')} AS Rule
          FROM drm d JOIN edmcs e ON ${joinCond}
          WHERE ${dExpr} IS DISTINCT FROM ${eExpr}
        `;
      });
      detail = await db.all(diffQueries.join(' UNION ALL '));
    }
    log(`Detailed diffs: ${detail.length.toLocaleString()}`);

    // ---- Main per-record results ----
    log('Building per-record main view...');
    const keyCols = dKeys.map((_, i) => `Key_${i + 1}`);
    const diffByKey = new Map();
    for (const r of detail) {
      const k = keyCols.map((c) => r[c] ?? '').join('');
      const cur = diffByKey.get(k) || { count: 0, fields: [] };
      cur.count++;
      cur.fields.push(String(r.Field));
      diffByKey.set(k, cur);
    }

    const allDrmKeys = await db.all(`
      SELECT ${keySelD}, CASE WHEN e.${q(eKeys[0])} IS NULL THEN 1 ELSE 0 END AS _missing
      FROM drm d LEFT JOIN edmcs e ON ${joinCond}
    `);

    const main = [];
    for (const r of allDrmKeys) {
      const row = {};
      for (const c of keyCols) row[c] = r[c] ?? '';
      const ck = keyCols.map((c) => r[c] ?? '').join('');
      if (Number(r._missing) === 1) {
        row.Status = 'MISSING_IN_EDMCS';
        row.DiffCount = 0;
        row.Diffs = '';
      } else {
        const dk = diffByKey.get(ck);
        if (dk) {
          row.Status = 'VALUE_DIFFERENT';
          row.DiffCount = dk.count;
          row.Diffs = dk.fields.join(' | ');
        } else {
          row.Status = 'MATCH';
          row.DiffCount = 0;
          row.Diffs = '';
        }
      }
      main.push(row);
    }
    for (const r of extra) {
      const row = {};
      for (const c of keyCols) row[c] = r[c] ?? '';
      row.Status = 'EXTRA_IN_EDMCS';
      row.DiffCount = 0;
      row.Diffs = '';
      main.push(row);
    }

    // ---- Action Script rows ----
    log('Building Action Script rows...');
    const calcProps = await getCalcProps(config.calc_props_file);

    const actionRows = [];

    if (detail.length) {
      const grouped = new Map();
      for (const row of detail) {
        const k = keyCols.map((c) => row[c]).join('');
        if (!grouped.has(k)) grouped.set(k, { keys: keyCols.map((c) => row[c]), updates: {} });
        const ep = String(row.Field).split(' -> ')[1];
        const drmV = row.DRM_Val == null ? '' : String(row.DRM_Val);
        grouped.get(k).updates[ep] = drmV === '' ? '<clear>' : drmV;
      }
      for (const { keys, updates } of grouped.values()) {
        const row = ['Update', ...keys];
        for (const p of pairs) {
          if (calcProps.has(p.drm) || calcProps.has(p.edmcs)) row.push('');
          else row.push(updates[p.edmcs] ?? '');
        }
        actionRows.push(row);
      }
    }

    if (missing.length) {
      const missingKeyVals = missing.map((m) => keyCols.map((c) => m[c]));
      const batchSize = 500;
      const dKeyMatchExpr = (i) => {
        const r = keyRules[i] || '';
        return r ? buildNormalizeExpr(q(dKeys[i]), r) : q(dKeys[i]);
      };
      const normalizeJs = (await import('./normalize.js')).normalizeJs;
      const normKey = (r) => dKeys.map((dk, i) => normalizeJs(r[dk], keyRules[i] || '')).join('');
      for (let i = 0; i < missingKeyVals.length; i += batchSize) {
        const batch = missingKeyVals.slice(i, i + batchSize);
        const conds = batch
          .map((vals) => '(' + dKeys.map((_, j) => `${dKeyMatchExpr(j)} = ${lit(vals[j] ?? '')}`).join(' AND ') + ')')
          .join(' OR ');
        const rows = await db.all(`SELECT * FROM drm WHERE ${conds}`);
        const byKey = new Map();
        for (const r of rows) {
          byKey.set(normKey(r), r);
        }
        for (const vals of batch) {
          const k = vals.join('');
          const r = byKey.get(k);
          if (!r) continue;
          const row = ['Add', ...vals];
          for (const p of pairs) {
            if (calcProps.has(p.drm) || calcProps.has(p.edmcs)) row.push('');
            else row.push(r[p.drm] == null ? '' : String(r[p.drm]));
          }
          actionRows.push(row);
        }
      }
    }

    if (extra.length) {
      for (const m of extra) {
        const vals = keyCols.map((c) => m[c]);
        const row = ['Delete', ...vals, ...Array(pairs.length).fill('')];
        actionRows.push(row);
      }
    }

    const stats = {
      drmCount,
      edmcsCount,
      missing: missing.length,
      extra: extra.length,
      mismatchCells: detail.length,
      mismatchRecords: diffByKey.size,
      matchedRecords: drmCount - missing.length - diffByKey.size,
      updates: actionRows.filter((r) => r[0] === 'Update').length,
      adds: actionRows.filter((r) => r[0] === 'Add').length,
      deletes: actionRows.filter((r) => r[0] === 'Delete').length,
      durationMs: Date.now() - t0,
    };
    stats.divergencePct = drmCount ? ((stats.missing + stats.mismatchRecords) / drmCount * 100) : 0;
    log(`Done in ${(stats.durationMs / 1000).toFixed(2)}s.`);

    return {
      stats,
      pairs,
      keyCount: dKeys.length,
      drmKeys: dKeys,
      edmcsKeys: eKeys,
      keyRules,
      main: main.map(stringify),
      missing: missing.map(stringify),
      extra: extra.map(stringify),
      detail: detail.map(stringify),
      actionRows,
    };
  } finally {
    await db.close();
  }
}

function stringify(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v == null) out[k] = '';
    else if (typeof v === 'bigint') out[k] = v.toString();
    else out[k] = v;
  }
  return out;
}
