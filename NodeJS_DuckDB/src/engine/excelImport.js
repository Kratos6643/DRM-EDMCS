import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuid } from 'uuid';

export function isExcelFilename(name) {
  const n = String(name || '').toLowerCase();
  return n.endsWith('.xlsx') || n.endsWith('.xlsm');
}

function cellToText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) {
    // ExcelJS returns Date objects for dates. Emit ISO so DuckDB sees a string;
    // users can apply rules / formats later.
    return v.toISOString();
  }
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text || '').join('');
    if (v.text !== undefined) return cellToText(v.text);
    if (v.result !== undefined) return cellToText(v.result);
    if (v.formula !== undefined && v.result === undefined) return '';
    if (v.hyperlink) return v.text ? cellToText(v.text) : String(v.hyperlink);
    return String(v);
  }
  return String(v);
}

function csvCell(v) {
  if (v == null || v === '') return '';
  return `"${String(v).replace(/"/g, '""')}"`;
}

export async function convertExcelToCsvs(filePath, outDir) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const sheets = [];
  for (const sheet of wb.worksheets) {
    if (!sheet || sheet.state === 'hidden' || sheet.state === 'veryHidden') continue;
    if (!sheet.rowCount) continue;

    // Determine the actual column count from the header row (first non-empty row).
    let headerRow = null;
    let headerRowNumber = 0;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (!headerRow) { headerRow = row; headerRowNumber = rowNumber; }
    });
    if (!headerRow) continue;

    const headerValues = headerRow.values.slice(1).map(cellToText);
    const colCount = headerValues.length;
    if (colCount === 0) continue;

    const lines = [headerValues.map(csvCell).join(',')];

    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= headerRowNumber) return;
      const vals = row.values.slice(1).map(cellToText);
      // pad / trim to match header column count
      while (vals.length < colCount) vals.push('');
      if (vals.length > colCount) vals.length = colCount;
      // skip wholly-empty rows
      if (vals.every((v) => v === '')) return;
      lines.push(vals.map(csvCell).join(','));
    });

    if (lines.length < 2) continue;

    const sheetFile = `${uuid()}.csv`;
    await fs.writeFile(path.join(outDir, sheetFile), lines.join('\n'), 'utf8');
    sheets.push({
      id: sheetFile,
      name: sheet.name,
      rowCount: lines.length - 1,
      colCount,
    });
  }
  return sheets;
}
