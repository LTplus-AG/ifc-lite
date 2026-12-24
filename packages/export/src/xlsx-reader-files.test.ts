/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Files the reader meets in practice (other writers, other scripts) and files made to be slow or wrong. */

import { describe, expect, it } from 'vitest';
import { unzipSync, Zip, ZipDeflate, zipSync } from 'fflate';
import { readXlsxWorkbook, selectXlsxHeaderRow, XlsxReadError } from './index.js';
import { DEFAULT_XLSX_LIMITS, type XlsxLimits } from './xlsx-zip.js';
import { buildWorkbook, enc } from './__fixtures__/xlsx-test-workbook.js';

const sheet = (rows: string, rest = ''): string => `<worksheet><sheetData>${rows}</sheetData>${rest}</worksheet>`;
const text = (value: string): string => `<c t="inlineStr"><is><t>${value}</t></is></c>`;
const read = (rows: string, extras: Record<string, string> = {}, options: { date1904?: boolean } = {}) =>
  readXlsxWorkbook(buildWorkbook([{ name: 'S', xml: sheet(rows) }], extras, options));
const styles = (...ids: number[]): Record<string, string> => ({
  'xl/styles.xml': `<styleSheet><cellXfs>${ids.map((id) => `<xf numFmtId="${id}"/>`).join('')}</cellXfs></styleSheet>`,
});

function refusal(run: () => unknown): XlsxReadError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(XlsxReadError);
    return error as XlsxReadError;
  }
  throw new Error('The file was read, but it had to be refused.');
}

describe('XLSX reader: empty cells', () => {
  const readLimited = (rows: string, limits: Partial<XlsxLimits>, rest = '') =>
    readXlsxWorkbook(buildWorkbook([{ name: 'S', xml: sheet(rows, rest) }]), { limits });

  it('counts blank cells, blank rows and covered merged cells against their own limit', () => {
    const blank = {
      'self-closing cells': '<row r="1"><c/><c/><c/><c/></row>',
      'cells with an empty value': '<row r="1"><c><v/></c><c><v></v></c><c t="s"><v/></c><c t="inlineStr"><is/></c></row>',
      'rows': '<row/><row/><row></row><row> </row>',
    };
    for (const [kind, rows] of Object.entries(blank)) {
      expect(refusal(() => readLimited(rows, { maxEmptyCells: 3 })).details, kind)
        .toMatchObject({ limitKind: 'empty-cells', limit: 3 });
      expect(readLimited(rows, { maxEmptyCells: 4 }).rows, kind).toEqual([]);
    }
    const merged = '<row r="1"><c r="A1"><v>1</v></c><c r="B1"/><c r="C1"/></row>';
    const range = '<mergeCells><mergeCell ref="A1:C1"/></mergeCells>';
    expect(refusal(() => readLimited(merged, { maxEmptyCells: 1 }, range)).details)
      .toMatchObject({ limitKind: 'empty-cells' });
  });

  it('does not count blank cells as content', () => {
    const rows = '<row r="1"><c r="A1"><v>1</v></c><c r="B1" s="0"/><c r="C1" s="0"/></row>';
    expect(readLimited(rows, { maxCells: 1 }).rows[0]?.cells).toHaveLength(1);
  });

  it('stops at the limit in a small file with very many empty cells next to many merged ranges', () => {
    expect(DEFAULT_XLSX_LIMITS.maxEmptyCells).toBe(1_000_000);
    const merges = Array.from({ length: 2_000 }, (_, i) => `<mergeCell ref="A${i + 2}:B${i + 2}"/>`).join('');
    const rows = Array.from({ length: 6 }, (_, i) => `<row r="${i + 3_000}">${'<c/>'.repeat(10_000)}</row>`).join('');
    const bytes = buildWorkbook([{ name: 'S', xml: sheet(rows, `<mergeCells>${merges}</mergeCells>`) }]);
    expect(bytes.length).toBeLessThan(100_000);
    expect(refusal(() => readXlsxWorkbook(bytes, { limits: { maxEmptyCells: 30_000 } })).details)
      .toMatchObject({ limitKind: 'empty-cells', limit: 30_000 });
    expect(readXlsxWorkbook(bytes).rows).toEqual([]);
  });

  it('ignores a formatted blank cell beyond the column limit, but not content there', () => {
    expect(readLimited('<row r="1"><c r="A1"><v>1</v></c><c r="XFD1" s="0"/></row>', {}).rows[0]?.cells).toHaveLength(1);
    expect(refusal(() => readLimited('<row r="1"><c r="XFD1"><v>1</v></c></row>', {})).details)
      .toMatchObject({ limitKind: 'columns' });
  });

  it('reads past a large number of comments', () => {
    const rows = `<row r="1">${'<!--x-->'.repeat(200_000)}${text('<![CDATA[<!--kept-->]]>')}</row>`;
    expect(read(rows).rows[0]?.cells[0]?.value).toBe('<!--kept-->');
  });
});

describe('XLSX reader: dates', () => {
  const dates = (values: number[], options: { date1904?: boolean } = {}) =>
    read(`<row r="1">${values.map((v) => `<c s="0"><v>${v}</v></c>`).join('')}</row>`, styles(14), options)
      .rows[0]!.cells.map((c) => c.value);

  it('reads the days around the 29 February 1900 that Excel counts but the calendar does not have', () => {
    expect(dates([1, 59, 61, 45_658])).toEqual(['1900-01-01', '1900-02-28', '1900-03-01', '2025-01-01']);
  });

  it('gives a cell without a style the first cell format', () => {
    const cells = read('<row r="1"><c><v>45658</v></c><c s="1"><v>45658</v></c></row>', styles(14, 0)).rows[0]!.cells;
    expect(cells.map((c) => c.value)).toEqual(['2025-01-01', '45658']);
  });

  it('counts 1904 workbooks from 1 January 1904 without the false leap day', () => {
    expect(dates([0, 59, 60, 61, 44_196], { date1904: true }))
      .toEqual(['1904-01-01', '1904-02-29', '1904-03-01', '1904-03-02', '2025-01-01']);
    expect(read('<row r="1"><c s="0"><v>60</v></c></row>', styles(14), { date1904: true }).warnings).toEqual([]);
  });

  it('reads the East Asian built-in formats that name the same kind of value in every language', () => {
    const cells = [31, 57, 32, 34].map((_, i) => `<c s="${i}"><v>45658.5</v></c>`).join('');
    expect(read(`<row r="1">${cells}</row>`, styles(31, 57, 32, 34)).rows[0]!.cells.map((c) => c.value))
      .toEqual(['2025-01-01T12:00:00Z', '2025-01-01T12:00:00Z', '12:00:00', '45658.5']);
  });

  const inFormat = (format: number, values: number[], options: { date1904?: boolean } = {}) =>
    read(`<row r="1">${values.map((v) => `<c s="0"><v>${v}</v></c>`).join('')}</row>`, styles(format), options);

  it('keeps a number no date can stand for, with a warning', () => {
    const outside = [4_006_381_333_931, 3_000_000, -5, 2_958_466];
    for (const format of [14, 20]) {
      const { rows, warnings } = inFormat(format, outside);
      expect(rows[0]!.cells).toEqual(outside.map((value, i) => (
        { value: `${value}`, kind: 'number', col: i + 1, indent: 0, rawNumber: value, numFmt: format === 14 ? 'mm-dd-yy' : 'h:mm' })));
      expect(warnings).toEqual(outside.map((value, i) =>
        `Row 1, column ${i + 1}: ${value} is outside the dates of Excel and was read as a number`));
    }
    // An elapsed time may be negative, but not longer than all of the dates.
    expect(inFormat(46, [4_006_381_333_931, -0.5]).rows[0]!.cells.map((c) => c.value)).toEqual(['4006381333931', '-12:00:00']);
  });

  it('gives the number behind a time, because a time-only format hides the date', () => {
    expect(inFormat(20, [45_658.5]).rows[0]!.cells[0]).toMatchObject({ value: '12:00:00', kind: 'date', rawNumber: 45_658.5 });
    expect(inFormat(46, [1.5]).rows[0]!.cells[0]).toMatchObject({ value: '36:00:00', kind: 'date', rawNumber: 1.5 });
  });

  it('ends the dates at 31 December 9999 in both date systems', () => {
    const lastSecond = (day: number): number => day + 86_399 / 86_400;
    expect(dates([0, 2_958_465, lastSecond(2_958_465)])).toEqual(['1899-12-31', '9999-12-31', '9999-12-31T23:59:59Z']);
    expect(dates([2_957_003, lastSecond(2_957_003), 2_957_004, -1], { date1904: true }))
      .toEqual(['9999-12-31', '9999-12-31T23:59:59Z', '2957004', '-1']);
    // Rounds up to midnight of the next day, which has no date.
    expect(dates([2_958_465.999999999])).toEqual(['2958465.999999999']);
  });

  it('keeps a formula result outside the dates as the result of a formula', () => {
    expect(read('<row r="1"><c s="0"><f>B1</f><v>3000000</v></c></row>', styles(14)).rows[0]!.cells[0])
      .toMatchObject({ value: '3000000', kind: 'formula', rawNumber: 3_000_000 });
  });
});

describe('XLSX reader: numbers and text', () => {
  it('gives the decimal a cell shows, not the 17 digits Excel stores for it', () => {
    const stored = ['1.1000000000000001', '0.28999999999999998', '1.0000000000000001E-5', '375.00', '0.1234567890123456', '12345678901234567', '1.23456789012345678901'];
    const cells = read(`<row r="1">${stored.map((v) => `<c><v>${v}</v></c>`).join('')}</row>`).rows[0]!.cells;
    expect(cells.map((c) => c.value)).toEqual(['1.1', '0.29', '0.00001', ...stored.slice(3)]);
    expect(cells.map((c) => c.rawNumber)).toEqual(stored.map(Number));
  });

  it('reads line ends as XML defines them and keeps an escaped carriage return', () => {
    const cells = read(`<row r="1">${text('a\r\nb\rc')}${text('a_x000D_\nb')}</row>`).rows[0]!.cells;
    expect(cells.map((c) => c.value)).toEqual(['a\nb\nc', 'a\r\nb']);
  });

  it('reads a character written as two escaped halves, and keeps a half that stands alone', () => {
    const cases: Array<[stored: string, expected: string]> = [
      ['_xD83D__xDE00_', '\u{1F600}'],
      ['a_xd83d__xde00_b_xD83D__xDE01_', 'a\u{1F600}b\u{1F601}'],
      ['<![CDATA[_xD83D__xDE00_]]>', '\u{1F600}'],
      ['_xD83D__xD83D__xDE00_', '_xD83D_\u{1F600}'],
      ['_xDE00__xD83D_', '_xDE00__xD83D_'],
      ['_x005F_xD83D__xDE00_', '_xD83D__xDE00_'],
    ];
    const workbook = read(`<row r="1">${cases.map(([stored]) => text(stored)).join('')}</row>`);
    expect(workbook.rows[0]!.cells.map((c) => c.value)).toEqual(cases.map(([, expected]) => expected));
    expect(workbook.warnings.map((warning) => warning.slice(0, 16))).toEqual(['Row 1, column 4:', 'Row 1, column 5:', 'Row 1, column 6:']);
  });

  it('reads text that looks like a declaration, and still refuses a real one behind it', () => {
    const page = '<![CDATA[<!DOCTYPE html><?xml version="1.1"?><!ENTITY a "b">]]>';
    const comment = '<!-- <!DOCTYPE html> <?xml version="1.1"?> -->';
    expect(read(`<row r="1">${comment}${text(page)}</row>`).rows[0]?.cells[0]?.value).toBe(page.slice(9, -3));
    for (const declaration of ['<!DOCTYPE html>', '<!ENTITY a "b">']) {
      expect(refusal(() => read(`<row r="1">${comment}${text(page)}${declaration}</row>`)).message).toMatch(/Disallowed XML declaration/);
    }
    const versioned = (before: string) => buildWorkbook([{ name: 'S', xml: `${before}<?xml version="1.1"?>${sheet('')}` }]);
    expect(refusal(() => readXlsxWorkbook(versioned(comment))).message).toMatch(/Unsupported XML version/);
  });

  it('lists and selects sheets named in any script', () => {
    const names = ['Wände &amp; Türen', '壁', 'Стены', 'الجدران', 'ผนัง', '🧱 1'];
    const bytes = buildWorkbook(names.map((name, i) => ({ name, xml: sheet(`<row r="1">${text(`${i}`)}</row>`) })));
    const listed = readXlsxWorkbook(bytes).sheetNames;
    expect(listed).toEqual(['Wände & Türen', ...names.slice(1)]);
    expect(listed.map((name) => readXlsxWorkbook(bytes, { sheet: name }).rows[0]?.cells[0]?.value))
      .toEqual(names.map((_, i) => `${i}`));
  });
});

describe('XLSX reader: files of other writers', () => {
  it('reads the cells LibreOffice Calc writes, with a last empty row far below the table', () => {
    const rows = '<row r="1" customFormat="false" ht="12.8" hidden="false"><c r="A1" s="0" t="s"><v>0</v></c>'
      + '<c r="B1" s="0" t="n"><v>2.5</v></c><c r="C1" s="0" t="b"><v>1</v></c>'
      + '<c r="D1" s="0" t="n"><f aca="false">B1*2</f><v>5</v></c>'
      + '<c r="E1" s="0" t="str"><f aca="false">A1&amp;"x"</f><v>Wallx</v></c><c r="F1" s="0"/></row>'
      + '<row r="1048576" customFormat="false" ht="12.8"></row>';
    const wb = read(rows, { 'xl/sharedStrings.xml': '<sst count="1" uniqueCount="1"><si><t xml:space="preserve">Wall</t></si></sst>' });
    expect(wb.rows).toHaveLength(1);
    expect(wb.rows[0]!.cells.map((c) => [c.value, c.kind])).toEqual([
      ['Wall', 'string'], ['2.5', 'number'], ['true', 'boolean'], ['5', 'formula'], ['Wallx', 'formula'],
    ]);
  });

  /** The same files written as a stream: sizes and checksum follow the data, as in the files of Google Sheets. */
  function streamed(bytes: Uint8Array): Uint8Array {
    const chunks: Uint8Array[] = [];
    const zip = new Zip((error, chunk) => {
      if (error) throw error;
      chunks.push(chunk);
    });
    for (const [name, content] of Object.entries(unzipSync(bytes))) {
      const entry = new ZipDeflate(name);
      zip.add(entry);
      entry.push(content, true);
    }
    zip.end();
    return new Uint8Array(Buffer.concat(chunks));
  }

  it('reads an archive with the sizes and checksums behind the data', () => {
    const bytes = streamed(buildWorkbook([{ name: 'S', xml: sheet(`<row r="1">${text('OK')}</row>`) }]));
    const header = new DataView(bytes.buffer);
    expect([header.getUint16(6, true) & 8, header.getUint32(14, true), header.getUint32(18, true)]).toEqual([8, 0, 0]);
    expect(Buffer.from(bytes).includes(Buffer.from([0x50, 0x4b, 7, 8]))).toBe(true);
    expect(readXlsxWorkbook(bytes).rows[0]?.cells[0]?.value).toBe('OK');
  });

  it('reads a workbook in the Strict form of the format, with its own namespaces and ISO dates', () => {
    const rels = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
    const main = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
    const relationships = (list: Array<[string, string]>): string =>
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([type, target], i) =>
        `<Relationship Id="rId${i + 1}" Type="${rels}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const bytes = zipSync(Object.fromEntries(Object.entries({
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
      'xl/_rels/workbook.xml.rels': relationships([
        ['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml'], ['sharedStrings', 'sharedStrings.xml'],
      ]),
      'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rels}" conformance="strict"><workbookPr dateCompatibility="0"/>`
        + '<sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/styles.xml': `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
      'xl/sharedStrings.xml': `<sst xmlns="${main}" count="1" uniqueCount="1"><si><t>Start</t></si></sst>`,
      'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c>`
        + '<c r="B1" s="1" t="d"><v>2025-03-01</v></c><c r="C1" s="1" t="d"><v>2025-03-01T08:30:00</v></c><c r="D1"><v>4.5</v></c></row></sheetData></worksheet>',
    }).map(([name, xml]) => [name, enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`)])));
    const wb = readXlsxWorkbook(bytes);
    expect(wb.sheetNames).toEqual(['Plan']);
    expect(wb.rows[0]!.cells.map((c) => [c.value, c.kind])).toEqual([
      ['Start', 'string'], ['2025-03-01', 'date'], ['2025-03-01T08:30:00', 'date'], ['4.5', 'number'],
    ]);
  });

  it('refuses a compressed entry whose real size differs from the size it states, in both directions', () => {
    const content = enc('<Relationships/>'.padEnd(2_000));
    for (const stated of [1, 1_999, 2_001, 0x7fffffff]) {
      const bytes = zipSync({ '_rels/.rels': content }, { level: 6 });
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const entry = view.getUint32(bytes.length - 6, true);
      for (const at of [entry + 24, view.getUint32(entry + 42, true) + 22]) view.setUint32(at, stated, true);
      expect(refusal(() => readXlsxWorkbook(bytes)), `${stated}`).toMatchObject({
        code: 'INVALID_XLSX',
        message: expect.stringContaining('uncompressed size does not match') as unknown,
      });
    }
  });
});

describe('XLSX reader: header row', () => {
  const table = `<row r="3">${text('Name')}${text('Len')}</row><row r="4">${text('Wall')}<c><v>2</v></c></row>`;
  const indented = { 'xl/styles.xml': '<styleSheet><cellXfs count="1"><xf numFmtId="0"><alignment indent="1"/></xf></cellXfs></styleSheet>' };

  it('takes the first row with a value, not a row of blank cells or spaces', () => {
    for (const first of ['<c r="A1" s="0"/>', text('  ')]) {
      const selected = selectXlsxHeaderRow(read(`<row r="1">${first}</row>${table}`, indented));
      expect(selected.headerRowNumber).toBe(3);
      expect(selected.headers).toEqual(['Name', 'Len']);
      expect(selected.dataRows.map((row) => row.rowNumber)).toEqual([4]);
    }
  });

  it('keeps a first row of errors or formulas without a result as the header row', () => {
    for (const cell of ['<c r="A1"><f>B9</f></c>', '<c r="A1" t="e"><v>#REF!</v></c>']) {
      expect(selectXlsxHeaderRow(read(`<row r="1">${cell}</row>${table}`))).toMatchObject({ headerRowNumber: 1, headers: ['col1', 'col2'] });
    }
  });

  it('reports a sheet of blank cells as empty', () => {
    expect(refusal(() => selectXlsxHeaderRow(read(`<row r="1"><c s="0"/>${text(' ')}</row>`, indented))).code)
      .toBe('EMPTY_SHEET');
  });
});

describe('XLSX reader: list exports of the viewer', () => {
  // The rows the viewer writes for a list of one column. Its writer drops a merge of a single cell.
  const list = (metadata: string, header = `<row r="4">${text('Name')}</row>`) =>
    selectXlsxHeaderRow(read(
      `<row r="1">${text('Wall names')}</row><row r="2">${text(metadata)}</row>${header}<row r="5">${text('W1')}</row><row r="6">${text('W2')}</row>`,
    ));

  it('finds the header of a list with one column, whatever the language of the numbers', () => {
    for (const metadata of [
      '2 rows · 12/23/2026, 10:00:00 AM', '1.234.567 rows · 23.12.2026, 10:00:00', '1’234 rows · 23.12.2026',
      '1 234 rows · 23/12/2026', '١٬٢٣٤ rows · ٢٣/١٢/٢٠٢٦', 'Some models are not loaded · 2 rows · 12/23/2026',
    ]) {
      expect(list(metadata), metadata).toMatchObject({ headerRowNumber: 4, listBannerSkipped: true, headers: ['Name'] });
    }
  });

  it('leaves other sheets with one column alone', () => {
    for (const metadata of ['Ground floor · north', 'rows · columns', 'Draft', '2 rows']) {
      expect(list(metadata), metadata).toMatchObject({ headerRowNumber: 1, listBannerSkipped: false });
    }
    // The header is missing, or stands in another column.
    expect(list('2 rows · 12/23/2026', '')).toMatchObject({ headerRowNumber: 1 });
    expect(list('2 rows · 12/23/2026', `<row r="4"><c r="B4" t="inlineStr"><is><t>Name</t></is></c></row>`))
      .toMatchObject({ headerRowNumber: 1 });
  });
});

describe('XLSX reader: limit options', () => {
  const keys = Object.keys(DEFAULT_XLSX_LIMITS) as Array<keyof XlsxLimits>;
  const bytes = buildWorkbook([{ name: 'S', xml: sheet(`<row r="1">${text('a')}</row>`) }]);

  it('uses the default for a limit given as undefined', () => {
    const undefinedLimits = Object.fromEntries(keys.map((key) => [key, undefined])) as Partial<XlsxLimits>;
    expect(readXlsxWorkbook(bytes, { limits: undefinedLimits }).rows).toHaveLength(1);

    const wide = buildWorkbook([{ name: 'S', xml: sheet(`<row r="1"><c r="ALM1"><v>1</v></c></row>`) }]);
    expect(refusal(() => readXlsxWorkbook(wide, { limits: { maxColumns: undefined } })).details)
      .toMatchObject({ limitKind: 'columns', limit: 1_000 });
  });

  it('refuses a limit that is not a whole number, instead of reading without one', () => {
    for (const key of keys) {
      for (const value of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, null, '5']) {
        expect(() => readXlsxWorkbook(bytes, { limits: { [key]: value } }), `${key}: ${value}`)
          .toThrow(new RangeError(`Invalid limit ${key}: ${value}. Expected a whole number of 0 or more.`));
      }
    }
  });
});
