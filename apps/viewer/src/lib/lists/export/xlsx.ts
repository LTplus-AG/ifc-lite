/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Workbook } from 'exceljs';
import type { CellValue } from '@ifc-lite/lists';
import { clampXlsxCellText, sanitizeSheetName } from '@ifc-lite/export';
import { displayCell, exportMetadata, neutralizeSpreadsheetFormula, totalsRowCells, type ExportModel, type ExportColumn } from './model';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const NUM_FMT = '#,##0.####';

/** px → Excel column-width units (≈ 7px per char). */
const excelWidth = (px: number): number => Math.max(8, Math.min(80, Math.round(px / 7)));

/** Excel keeps real numbers (so the recipient can re-aggregate); other types
 *  fall back to the same display string the table shows. */
function cellValue(v: CellValue, c: ExportColumn): string | number | null {
  if (v === null || v === undefined) return null;
  if (c.numeric && typeof v === 'number' && Number.isFinite(v)) return v;
  // String cells derive from attacker-controllable IFC values — neutralize
  // spreadsheet formula injection before Excel treats a leading =/+/-/@ as one.
  return clampXlsxCellText(neutralizeSpreadsheetFormula(displayCell(v)));
}

function worksheetName(title: string, used: Set<string>): string {
  const base = sanitizeSheetName(title, 'List');
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    // Reserve space for the suffix without cutting a UTF-16 surrogate pair.
    name = base.slice(0, 31 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

/** Write each sheet as it arrives so only one list result has to be live at a time. */
export async function toXlsx(input: ExportModel | Iterable<ExportModel> | AsyncIterable<ExportModel>): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'IFClite';
  const used = new Set<string>();
  for await (const model of ('columns' in input ? [input] : input)) {
    if (!model.columns.length) throw new Error('A worksheet needs at least one column.');
    appendSheet(wb, model, worksheetName(model.title, used));
  }
  if (!used.size) throw new Error('Select at least one list.');
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: XLSX_MIME });
}

function appendSheet(wb: Workbook, model: ExportModel, name: string) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 4 }],
  });

  // Schedule / pivot presentation (issue #1790 round 2): grouping columns
  // become leading columns, one row per group-value tuple, then Count and any
  // configured sums — matching the on-screen schedule view exactly.
  const cols = model.schedule?.columns ?? model.columns;
  const ncol = cols.length;

  // Title + meta.
  ws.addRow([clampXlsxCellText(neutralizeSpreadsheetFormula(model.title || 'List'))]);
  ws.mergeCells(1, 1, 1, ncol);
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  const metadata = clampXlsxCellText(exportMetadata(model));
  ws.addRow([metadata]);
  ws.mergeCells(2, 1, 2, ncol);
  ws.getCell(2, 1).font = { italic: true, size: 9, color: { argb: 'FF94A3B8' } };
  let extra = 0;
  if (model.warning) {
    ws.getCell(2, 1).font = { bold: true, size: 10, color: { argb: 'FF92400E' } };
    ws.getCell(2, 1).alignment = { wrapText: true };
    // Excel does not auto-fit wrapped merged cells. Keep narrow sheets
    // readable and reserve extra space for word breaks and wider glyphs.
    const width = cols.reduce((sum, col) => sum + excelWidth(col.width), 0);
    extra = Math.max(0, 48 - width);
    const lines = Math.ceil(metadata.length / ((width + extra) * 0.75)) + 1;
    ws.getRow(2).height = Math.min(409, lines * 15);
  }
  ws.addRow([]);

  // Header. Column labels can be user-authored (custom pset/regex columns), so
  // they pass through the same formula-injection guard.
  const header = ws.addRow(cols.map((c) => clampXlsxCellText(neutralizeSpreadsheetFormula(c.label))));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
    cell.alignment = { vertical: 'middle' };
  });

  // Column widths + numeric formatting/alignment.
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = excelWidth(c.width) + (i === 0 ? extra : 0);
    if (c.numeric) { col.numFmt = NUM_FMT; col.alignment = { horizontal: 'right' }; }
  });

  const addDataRow = (values: CellValue[], outline?: number) => {
    const r = ws.addRow(cols.map((c, i) => cellValue(values[i], c)));
    if (outline) r.outlineLevel = outline;
  };

  if (model.schedule) {
    for (const row of model.schedule.rows) addDataRow(row);
  } else if (model.groups) {
    // Nested (multi-criteria) grouping: sub-group headers indent one step per
    // level and carry their own count; member rows sit on leaf groups only.
    // Outline levels are clamped to Excel's maximum of 8.
    const MAX_OUTLINE = 8;
    for (const g of model.groups) {
      const gr = ws.addRow(cols.map((c, i) => (i === 0 ? clampXlsxCellText(`${'  '.repeat(g.level)}${neutralizeSpreadsheetFormula(g.label)} (${g.count})`) : (c.summed ? g.sums[c.id] : null))));
      gr.font = { bold: true };
      gr.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }; });
      if (g.level > 0) gr.outlineLevel = Math.min(g.level, MAX_OUTLINE);
      for (const row of g.rows) addDataRow(row, Math.min(g.level + 1, MAX_OUTLINE));
    }
    ws.properties.outlineLevelRow = Math.min(model.groups.reduce((m, g) => Math.max(m, g.level + 1), 1), MAX_OUTLINE);
  } else {
    for (const row of model.rows) addDataRow(row);
  }

  // Grand total.
  if (model.sumColumnIds.length > 0) {
    const tr = ws.addRow(totalsRowCells(model, cols, `Total (${model.totals.count})`).map((v) => (typeof v === 'string' ? clampXlsxCellText(v) : v)));
    tr.font = { bold: true };
    tr.eachCell((cell) => { cell.border = { top: { style: 'double', color: { argb: 'FF334155' } } }; });
  }
}
