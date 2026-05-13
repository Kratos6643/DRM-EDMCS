const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

function tokenize(rule) {
  if (!rule) return [];
  return String(rule)
    .replace(/[+;|]/g, ',')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const i = t.indexOf(':');
      return i === -1
        ? { op: t.toUpperCase(), param: '' }
        : { op: t.slice(0, i).trim().toUpperCase(), param: t.slice(i + 1) };
    });
}

export function buildNormalizeExpr(colSql, rule) {
  let expr = `COALESCE(CAST(${colSql} AS VARCHAR), '')`;
  for (const { op, param } of tokenize(rule)) {
    switch (op) {
      case 'TRIM':
        expr = `TRIM(${expr})`; break;
      case 'UPPER':
        expr = `UPPER(${expr})`; break;
      case 'LOWER':
        expr = `LOWER(${expr})`; break;
      case 'TRIM_UPPER':
        expr = `UPPER(TRIM(${expr}))`; break;
      case 'TRIM_LOWER':
        expr = `LOWER(TRIM(${expr}))`; break;
      case 'BOOLEAN_UPPER':
      case 'BOOLEAN_STANDARD':
        expr = `CASE LOWER(TRIM(${expr}))
                  WHEN 'true' THEN 'TRUE' WHEN 'yes' THEN 'TRUE'
                  WHEN 'y' THEN 'TRUE' WHEN '1' THEN 'TRUE'
                  WHEN 'false' THEN 'FALSE' WHEN 'no' THEN 'FALSE'
                  WHEN 'n' THEN 'FALSE' WHEN '0' THEN 'FALSE'
                  ELSE ${expr} END`;
        break;
      case 'NULL_EQ_EMPTY':
        expr = `CASE WHEN LOWER(TRIM(${expr})) IN ('', 'null', 'n/a') THEN '' ELSE ${expr} END`;
        break;
      case 'NUMBER':
        expr = `COALESCE(CAST(TRY_CAST(REPLACE(TRIM(${expr}), ',', '') AS DOUBLE) AS VARCHAR), ${expr})`;
        break;
      case 'PREFIX_STRIP':
        if (param) expr = `regexp_replace(${expr}, ${sqlStr('^' + escapeRegex(param))}, '')`;
        break;
      case 'SUFFIX_STRIP':
        if (param) expr = `regexp_replace(${expr}, ${sqlStr(escapeRegex(param) + '$')}, '')`;
        break;
      case 'REPLACE': {
        const sep = param.indexOf(':');
        if (sep > 0) {
          const from = param.slice(0, sep);
          const to = param.slice(sep + 1);
          expr = `REPLACE(${expr}, ${sqlStr(from)}, ${sqlStr(to)})`;
        }
        break;
      }
      case 'REGEX_REPLACE': {
        const sep = param.indexOf(':');
        if (sep > 0) {
          const from = param.slice(0, sep);
          const to = param.slice(sep + 1);
          expr = `regexp_replace(${expr}, ${sqlStr(from)}, ${sqlStr(to)}, 'g')`;
        }
        break;
      }
    }
  }
  return expr;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeJs(val, rule) {
  let res = val == null ? '' : String(val);
  for (const { op, param } of tokenize(rule)) {
    switch (op) {
      case 'TRIM': res = res.trim(); break;
      case 'UPPER': res = res.toUpperCase(); break;
      case 'LOWER': res = res.toLowerCase(); break;
      case 'TRIM_UPPER': res = res.trim().toUpperCase(); break;
      case 'TRIM_LOWER': res = res.trim().toLowerCase(); break;
      case 'BOOLEAN_UPPER':
      case 'BOOLEAN_STANDARD': {
        const l = res.trim().toLowerCase();
        if (['true', 'yes', 'y', '1'].includes(l)) res = 'TRUE';
        else if (['false', 'no', 'n', '0'].includes(l)) res = 'FALSE';
        break;
      }
      case 'NULL_EQ_EMPTY': {
        const l = res.trim().toLowerCase();
        if (['', 'null', 'n/a'].includes(l)) res = '';
        break;
      }
      case 'NUMBER': {
        const cand = res.trim().replace(/,/g, '');
        if (cand !== '' && !Number.isNaN(Number(cand))) res = String(Number(cand));
        break;
      }
      case 'PREFIX_STRIP':
        if (param && res.startsWith(param)) res = res.slice(param.length);
        break;
      case 'SUFFIX_STRIP':
        if (param && res.endsWith(param)) res = res.slice(0, -param.length);
        break;
      case 'REPLACE': {
        const sep = param.indexOf(':');
        if (sep > 0) {
          const from = param.slice(0, sep);
          const to = param.slice(sep + 1);
          res = res.split(from).join(to);
        }
        break;
      }
      case 'REGEX_REPLACE': {
        const sep = param.indexOf(':');
        if (sep > 0) {
          try {
            const from = param.slice(0, sep);
            const to = param.slice(sep + 1);
            res = res.replace(new RegExp(from, 'g'), to);
          } catch {}
        }
        break;
      }
    }
  }
  return res;
}
