/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Excel hard limits the XLSX list export must respect: a sheet name with
// `[ ] : * ? / \` made exceljs throw (export failed outright), and a cell over
// 32,767 characters made Excel offer to "recover" the file.

import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { ColumnDefinition, ListRow } from '@ifc-lite/lists';
import { buildExportModel } from './model';
import { toXlsx } from './xlsx';
import { getLocale, registerLocale, setLocale } from '@/i18n/registry';
import { toCsv } from './csv';
import { toPdf } from './pdf';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const columns: ColumnDefinition[] = [
  { id: 'n', source: 'attribute', propertyName: 'Name' },
  { id: 'q', source: 'quantity', propertyName: 'Area' },
];

async function load(title: string, values: Array<[string, number]>) {
  const rows: ListRow[] = values.map(([a, b], i) => ({ entityId: i, modelId: 'm', values: [a, b] }));
  const model = buildExportModel({ title, columns, rows, numericCols: [false, true], columnWidths: [120, 120], generatedAt: 'now' });
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await (await toXlsx(model)).arrayBuffer());
  return wb;
}

describe('toXlsx Excel limits (#11463)', () => {
  it('exports a list whose name has illegal sheet characters', async () => {
    const wb = await load('Ground floor – Rooms & Areas [Draft]: v2/3', [['Sală', 1]]);
    const name = wb.worksheets[0].name;
    assert.ok(name.length <= 31 && !/[\\/?*[\]:]/.test(name), name);
  });
  it('fits a title, sheet name and cell without splitting a surrogate pair', async () => {
    const long = '😀'.repeat(20000);
    const wb = await load(long, [[`${'x'.repeat(32765)}😀tail`, 1]]);
    const ws = wb.worksheets[0];
    assert.equal(ws.name, '😀'.repeat(15));
    assert.equal(ws.getCell(1, 1).value, `${'😀'.repeat(16383)}…`);
    assert.equal(ws.getCell(5, 1).value, `${'x'.repeat(32765)}…`);
  });
  it('handles empty, quoted and reserved worksheet names', async () => {
    assert.equal((await load('', [])).worksheets[0].name, 'List');
    assert.equal((await load(" 'Sală' ", [])).worksheets[0].name, 'Sală');
    assert.equal((await load('HiStOrY', [])).worksheets[0].name, 'HiStOrY (1)');
  });
  it('caps a long column header, group label and totals row', async () => {
    const long = 'x'.repeat(40000);
    const cols: ColumnDefinition[] = [
      { id: 'n', source: 'attribute', propertyName: 'Name', label: long },
      { id: 'q', source: 'quantity', propertyName: 'Area' },
    ];
    const rows: ListRow[] = [{ entityId: 1, modelId: 'm', values: [long, 1] }];
    const model = buildExportModel({
      title: 't', columns: cols, rows, numericCols: [false, true], columnWidths: [120, 120], generatedAt: 'now',
      grouping: { columnId: 'n', columnIds: ['n'], sumColumnIds: ['q'] },
    });
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await toXlsx(model)).arrayBuffer());
    const ws = wb.worksheets[0];
    let checked = 0;
    ws.eachRow((row) => row.eachCell((cell) => {
      if (typeof cell.value === 'string') { checked += 1; assert.ok(cell.value.length <= 32767, String(cell.value.length)); }
    }));
    assert.ok(checked >= 4, `header, group, member and total strings were all checked (${checked})`);
  });
});

it('writes a single ordered workbook with safe unique sheet names, numeric values and schedule totals', async () => {
  const long = 'a'.repeat(26) + '😀 end';
  const titles = ['Walls/Doors', 'walls:doors', 'WALLS-DOORS (2)', long, long, 'History', '=unsafe'];
  async function* models() {
    for (const [i, title] of titles.entries()) {
      yield buildExportModel({
        title, columns, numericCols: [false, true], columnWidths: [], generatedAt: 'now',
        rows: [
          { entityId: 1, modelId: 'm', values: ['=1+1', 1.25 + i] },
          { entityId: 2, modelId: 'm', values: ['=1+1', 2.5] },
        ],
        grouping: i === 1 ? { columnId: 'n', sumColumnIds: ['q'], view: 'schedule' } : undefined,
      });
    }
  }
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await (await toXlsx(models())).arrayBuffer());
  assert.deepEqual(wb.worksheets.map(ws => ws.name), [
    'Walls-Doors', 'walls-doors (2)', 'WALLS-DOORS (2) (2)', long.slice(0, 31), 'a'.repeat(26) + ' (2)', 'History (1)', '=unsafe',
  ]);
  assert.equal(wb.worksheets[0].getCell('A5').value, "'=1+1");
  assert.equal(wb.worksheets[0].getCell('B5').value, 1.25);
  assert.equal(wb.worksheets[1].getCell('B5').value, 2);
  assert.equal(wb.worksheets[1].getCell('C5').value, 4.75);
  assert.equal(wb.worksheets[1].getCell('C6').value, 4.75);
  assert.equal(wb.worksheets[6].getCell('A1').value, "'=unsafe");
});

it('gives a narrow one-column sheet enough room for the full warning and metadata', async () => {
  const model = buildExportModel({
    title: 'Partial', generatedAt: '13.12.2026 09:00:00', incompleteMaterials: true,
    columns: [columns[0]], numericCols: [false], columnWidths: [77], rows: [],
  });
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await (await toXlsx(model)).arrayBuffer());
  const sheet = wb.worksheets[0];
  const text = String(sheet.getCell('A2').value);
  assert.ok(text.includes(model.warning!) && text.includes(model.generatedAt));
  assert.equal(sheet.getCell('A2').alignment.wrapText, true);
  const width = sheet.getColumn(1).width!;
  const lines = Math.ceil(text.length / (width * 0.8));
  assert.ok(sheet.getRow(2).height >= lines * 15, 'reserve enough lines for wrapped text');
});

it('keeps the selected language for incomplete material warnings in CSV, Excel and PDF', async () => {
  const previous = getLocale();
  const ExcelJS = (await import('exceljs')).default;
  const reader = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(import.meta.url);
  const standardFontDataUrl = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';
  try {
    for (const [locale, messages] of [
      ['de', (await import('@/i18n/locales/de')).default],
      ['fr', (await import('@/i18n/locales/fr')).default],
    ] as const) {
      registerLocale(locale, messages);
      setLocale(locale);
      const warning = messages['lists.resultChrome.incompleteMaterials'];
      assert.ok(typeof warning === 'string' && warning.length > 0);
      const model = buildExportModel({
        title: 'Layers', generatedAt: '13.12.2026 09:00:00', incompleteMaterials: true,
        columns: [columns[0]], numericCols: [false], columnWidths: [77],
        rows: [{ entityId: 1, modelId: 'm', values: ['Board'] }],
      });
      setLocale('en');
      assert.ok(toCsv(model).includes(warning));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(await (await toXlsx(model)).arrayBuffer());
      assert.ok(String(book.worksheets[0].getCell('A2').value).includes(warning));
      const bytes = new Uint8Array(await (await toPdf(model)).arrayBuffer());
      const task = reader.getDocument({ data: bytes, standardFontDataUrl });
      try {
        const page = await (await task.promise).getPage(1);
        const items = (await page.getTextContent()).items.flatMap(item => 'str' in item ? [item] : []);
        const text = items.map(item => item.str).join(' ').replace(/\s+/g, ' ');
        assert.ok(text.includes(warning), text);
        assert.ok(text.includes('Board'));
        assert.ok(items.every(item => item.transform[4] + item.width <= page.view[2]));
      } finally { await task.destroy(); }
    }
  } finally { setLocale(previous); }
});
