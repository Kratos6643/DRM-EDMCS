import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import path from 'node:path';

function actionHeaders(keyCount, pairs) {
  const h = ['ActionCode', 'Name'];
  if (keyCount >= 2) h.push('Parent');
  for (let i = 2; i < keyCount; i++) h.push(`Key_${i + 1}`);
  for (const p of pairs) h.push(p.edmcs);
  return h;
}

export async function writeActionScript(outDir, viewpointName, keyCount, pairs, actionRows) {
  if (!actionRows.length) return null;
  const headers = actionHeaders(keyCount, pairs);
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet((viewpointName || 'Viewpoint').slice(0, 31));
  sheet.addRow(headers);
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };

  for (const r of actionRows) {
    sheet.addRow(r.map((v) => (v == null ? '' : String(v))));
  }
  sheet.columns.forEach((col) => {
    let max = 10;
    col.eachCell({ includeEmpty: false }, (cell) => {
      const len = String(cell.value ?? '').length;
      if (len > max) max = len;
    });
    col.width = Math.min(max + 2, 40);
  });

  const ts = timestamp();
  const safeVp = (viewpointName || 'Viewpoint').replace(/[^A-Za-z0-9_-]+/g, '_');
  const filename = `Action_Script_${safeVp}_${ts}.xlsx`;
  const fullPath = path.join(outDir, filename);
  await wb.xlsx.writeFile(fullPath);
  return filename;
}

export async function writeCsv(outDir, prefix, headers, rows) {
  if (!rows.length) return null;
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => csvCell(r[h])).join(','));
  }
  const filename = `${prefix}_${timestamp()}.csv`;
  await fs.writeFile(path.join(outDir, filename), lines.join('\n'), 'utf8');
  return filename;
}

function csvCell(v) {
  if (v == null || v === '') return '';
  // Always quote string cells so embedded commas, quotes, newlines, and
  // leading/trailing whitespace round-trip cleanly through any consumer
  // (Excel, pandas, vendor importers).
  const s = String(v).replace(/"/g, '""');
  return `"${s}"`;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
