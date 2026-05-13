import { createDb, q, lit } from '../db.js';
import { buildNormalizeExpr } from './normalize.js';
import { getMappingPairs, getCalcProps } from './mapping.js';

export async function readHeaders(filePath) {
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW v AS SELECT * FROM read_csv_auto(${lit(filePath)}, all_varchar=true)`);
    const cols = await db.all(`DESCRIBE v`);
    return cols.map((c) => c.column_name);
  } finally {
    await db.close();
  }
}

export async function previewCsv(filePath, limit = 100) {
  const db = await createDb();
  try {
    await db.exec(`CREATE VIEW v AS SELECT * FROM read_csv_auto(${lit(filePath)}, all_varchar=true)`);
    const cols = await db.all(`DESCRIBE v`);
    const headers = cols.map((c) => c.column_name);
    const rows = await db.all(`SELECT * FROM v LIMIT ${Number(limit) || 100}`);
    const total = (await db.all(`SELECT COUNT(*) AS n FROM v`))[0].n;
    return { headers, rows, total: Number(total) };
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
    await db.exec(`CREATE VIEW drm AS SELECT * FROM read_csv_auto(${lit(config.drm_file)}, all_varchar=true)`);
    await db.exec(`CREATE VIEW edmcs AS SELECT * FROM read_csv_auto(${lit(config.edmcs_file)}, all_varchar=true)`);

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

    const joinCond = dKeys.map((dk, i) => `d.${q(dk)} = e.${q(eKeys[i])}`).join(' AND ');
    const keySelD = dKeys.map((dk, i) => `d.${q(dk)} AS ${q(`Key_${i + 1}`)}`).join(', ');
    const keySelE = eKeys.map((ek, i) => `e.${q(ek)} AS ${q(`Key_${i + 1}`)}`).join(', ');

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

    log('Building Action Script rows...');
    const calcProps = await getCalcProps(config.calc_props_file);
    const keyCols = dKeys.map((_, i) => `Key_${i + 1}`);

    const actionRows = [];

    if (detail.length) {
      const grouped = new Map();
      for (const row of detail) {
        const k = keyCols.map((c) => row[c]).join('');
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
      for (let i = 0; i < missingKeyVals.length; i += batchSize) {
        const batch = missingKeyVals.slice(i, i + batchSize);
        const conds = batch
          .map((vals) => '(' + dKeys.map((dk, j) => `${q(dk)} = ${lit(vals[j] ?? '')}`).join(' AND ') + ')')
          .join(' OR ');
        const rows = await db.all(`SELECT * FROM drm WHERE ${conds}`);
        const byKey = new Map();
        for (const r of rows) {
          const k = dKeys.map((dk) => r[dk]).join('');
          byKey.set(k, r);
        }
        for (const vals of batch) {
          const k = vals.join('');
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
      updates: actionRows.filter((r) => r[0] === 'Update').length,
      adds: actionRows.filter((r) => r[0] === 'Add').length,
      deletes: actionRows.filter((r) => r[0] === 'Delete').length,
      durationMs: Date.now() - t0,
    };
    log(`Done in ${(stats.durationMs / 1000).toFixed(2)}s.`);

    return {
      stats,
      pairs,
      keyCount: dKeys.length,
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
