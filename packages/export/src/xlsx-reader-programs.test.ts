/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files as real programs write them, and the rules those files made necessary.
 * `__fixtures__/xlsx` holds one workbook saved by Excel 16 in both forms of the
 * format, and by LibreOffice 26.8. Only the author and a folder name were changed.
 * The rules come from the reviews of #14830.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { readXlsxWorkbook } from './index.js';
import { buildWorkbook, enc } from './__fixtures__/xlsx-test-workbook.js';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const readXml = (xml: string, extras: Record<string, string> = {}) => readXlsxWorkbook(buildWorkbook([{ name: 'S', xml }], extras));
const read = (rows: string, extras: Record<string, string> = {}, rest = '') =>
  readXml(`<worksheet><sheetData>${rows}</sheetData>${rest}</worksheet>`, extras);
const cellsOf = (rows: string, extras: Record<string, string> = {}) => read(rows, extras).rows.flatMap((row) => row.cells);
const values = (rows: string, extras: Record<string, string> = {}): string[] => cellsOf(rows, extras).map((cell) => cell.value);
const styles = (ids: number[], numFmts = ''): Record<string, string> => ({
  'xl/styles.xml': `<styleSheet><numFmts>${numFmts}</numFmts><cellXfs>${ids.map((id) => `<xf numFmtId="${id}"/>`).join('')}</cellXfs></styleSheet>`,
});
const strings = (...items: string[]): Record<string, string> => ({ 'xl/sharedStrings.xml': `<sst>${items.join('')}</sst>` });
const invalid = (message: string) => expect.objectContaining({ code: 'INVALID_XLSX', message: expect.stringContaining(message) as unknown }) as Error;

describe('XLSX reader: workbooks saved by Excel and LibreOffice', () => {
  const SHEET = 'Rooms _x0041_ & <1>';
  const fixture = (name: string) =>
    readXlsxWorkbook(readFileSync(new URL(`./__fixtures__/xlsx/${name}.xlsx`, import.meta.url)), { sheet: SHEET });
  const expected = [
    ['Name', 'Area', 'Start', 'Time', 'Elapsed', 'Total', 'Done', 'Note', 'Raw'],
    ['Office A_x0042_', '1.1', '2025-01-01', '12:00:00', '36:00:00', '2.2', 'true', 'two\nlines & <tag>', '2025-01-02'],
    ['Hall', '-12.25', '1900-03-01', '', '', '', '', ''],
    ['Rich text'], ['Merged'], ['Indented'],
  ];
  const table = (wb: ReturnType<typeof fixture>): string[][] => wb.rows.map((row) => row.cells.map((cell) => cell.value));

  it.each(['excel', 'libreoffice'])('reads the values of %s', (name) => {
    const wb = fixture(name);
    expect(table(wb)).toEqual(expected);
    expect(wb.rows[1]!.cells.map((cell) => cell.rawNumber)).toEqual([undefined, 1.1, undefined, 0.5, 1.5, 2.2, undefined, undefined, 45_659]);
    expect([wb.rows[2]!.cells[5]!.error, wb.rows[2]!.cells[7]!.kind, wb.rows[3]!.cells[0]!.kind, wb.rows[5]!.cells[0]!.indent])
      .toEqual(['#DIV/0!', 'formula', 'richText', 2]);
    expect(wb.merges.map((merge) => merge.ref)).toEqual(['A5:C6']);
    expect(wb.warnings).toHaveLength(2);
    expect(wb.sheets.at(-1)).toMatchObject({ name: 'Hidden', state: 'hidden' });
  });

  it('reads the Strict form, which stores dates and times as text and has its own last day of February 1900', () => {
    const strict = expected.map((row) => [...row]);
    strict[1]![3] = '12:00:00.000';
    strict[2]![2] = '1900-02-28';
    expect(table(fixture('excel-strict'))).toEqual(strict);
  });

  it('lists the chart sheet of Excel nowhere', () => {
    expect(fixture('excel').sheetNames).toEqual([SHEET, 'Hidden']);
  });
});

describe('XLSX reader: elements of other programs', () => {
  const cell = (ref: string, value: number): string => `<c r="${ref}"><v>${value}</v></c>`;
  const root = `<worksheet xmlns="${MAIN}" xmlns:mc="${MC}" xmlns:x14="urn:x14">`;
  const first = (xml: string): string[] => readXml(xml).rows.flatMap((row) => row.cells.map((c) => c.value));

  it('reads only elements of the namespace of the workbook', () => {
    expect(first(`${root}<x14:sheetData><row r="9">${cell('A9', 9)}</row></x14:sheetData><sheetData><row r="1">`
      + `<x14:c r="A1"><v>7</v></x14:c><c r="A1"><v>1</v><x14:v>8</x14:v></c><c r="B1" xmlns="urn:other"><v>5</v></c>${cell('B1', 2)}</row></sheetData>`
      + `<extLst><ext><sheetData><row r="3">${cell('A3', 3)}</row></sheetData></ext></extLst></worksheet>`)).toEqual(['1', '2']);
  });

  it('knows one namespace by all of its prefixes', () => {
    expect(first(`<a:worksheet xmlns:a="${MAIN}" xmlns:b="${MAIN}"><b:sheetData><b:row r="1"><a:c r="A1"><b:v>1</b:v></a:c>`
      + `<c xmlns="${MAIN}" r="B1"><v>2</v></c></b:row></b:sheetData></a:worksheet>`)).toEqual(['1', '2']);
  });

  it('takes the fallback where a program offers its own form', () => {
    const choice = `<mc:Choice Requires="x14"><row r="1">${cell('A1', 9)}</row></mc:Choice>`;
    expect(first(`${root}<sheetData><mc:AlternateContent>${choice}<mc:Fallback><row r="1">${cell('A1', 1)}</row></mc:Fallback></mc:AlternateContent>`
      + `<mc:AlternateContent>${choice}</mc:AlternateContent><row r="2">${cell('A2', 2)}</row></sheetData></worksheet>`)).toEqual(['1', '2']);
    expect(() => first(`${root}<sheetData><mc:AlternateContent><mc:Choice><row/></mc:Choice></mc:AlternateContent></sheetData></worksheet>`))
      .toThrow(invalid('alternative'));
  });

  it('refuses rows, cells and values without the namespace of the workbook, which would get lost', () => {
    const rows = [
      `<row r="1">${cell('A1', 1)}</row><row xmlns="" r="2">${cell('A2', 5)}</row>`,
      '<row r="1"><c xmlns="" r="A1"><v>5</v></c></row>',
      '<row r="1"><c r="A1"><v xmlns="">5</v></c></row>',
    ];
    for (const row of rows) expect(() => first(`${root}<sheetData>${row}</sheetData></worksheet>`), row).toThrow(invalid('has no namespace'));
    expect(first(`${root}<sheetData><row r="1">${cell('A1', 1)}</row></sheetData><note xmlns="">x</note></worksheet>`)).toEqual(['1']);
    const strict = `<row xmlns="http://purl.oclc.org/ooxml/spreadsheetml/main" r="1">${cell('A1', 1)}</row>`;
    expect(() => first(`${root}<sheetData>${strict}</sheetData></worksheet>`)).toThrow(invalid('another namespace than the file'));
    expect(() => first(`<worksheet><sheetData>${strict}</sheetData></worksheet>`)).toThrow(invalid('another namespace than the file'));
    // Without any namespace in the file there is nothing to mix up.
    expect(first(`<worksheet><sheetData><row xmlns="" r="1">${cell('A1', 1)}</row></sheetData></worksheet>`)).toEqual(['1']);
  });

  it('does not look at namespaces inside elements it leaves out', () => {
    const inner = `<row xmlns="" r="2">${cell('A2', 5)}</row><t xmlns="">x</t>`;
    const rows = `<row r="1">${cell('A1', 1)}</row>`;
    for (const [inTable, behind] of [
      ['', `<extLst><ext><x14:foo>${inner}</x14:foo></ext></extLst>`],
      [`<x14:foo>${inner}</x14:foo>`, ''],
      [`<mc:AlternateContent><mc:Choice Requires="x14">${inner}</mc:Choice><mc:Fallback/></mc:AlternateContent>`, ''],
    ]) {
      const wb = readXml(`${root}<sheetData>${rows}${inTable}</sheetData>${behind}</worksheet>`);
      expect([wb.rows.map((row) => row.cells.map((c) => c.value)), wb.warnings], inTable || behind).toEqual([[['1']], []]);
    }
  });

  it('refuses a prefix nobody declares, and reads names in any script', () => {
    expect(() => first('<worksheet><sheetData><x:row/></sheetData></worksheet>')).toThrow(invalid('prefix "x"'));
    expect(first(`<ß:worksheet xmlns:ß="${MAIN}"><ß:sheetData><ß:row r="1"><ß:c r="A1"><ß:v>1</ß:v></ß:c></ß:row></ß:sheetData></ß:worksheet>`))
      .toEqual(['1']);
    expect(() => first('<worksheet><sheetData><row r="1"><c$ r="A1"/></row></sheetData></worksheet>')).toThrow(invalid('invalid name'));
  });

  it('reads past an instruction for another program inside a text', () => {
    expect(values('<row r="1"><c t="inlineStr"><is><t>a<?note <b> it\'s ?>b</t></is></c><c><v>1<?x?>2</v></c></row>')).toEqual(['ab', '12']);
  });
});

describe('XLSX reader: sheets, strings and formats the workbook declares', () => {
  const row = (value: number): string => `<worksheet><sheetData><row r="1"><c r="A1"><v>${value}</v></c></row></sheetData></worksheet>`;
  const two = buildWorkbook([{ name: 'First', xml: row(1) }, { name: 'Second', xml: row(2) }], { 'xl/styles.xml': '<styleSheet/>', 'xl/other.xml': '<x/>' });
  const withRels = (...rels: Array<[type: string, target: string, rest?: string]>): Uint8Array => zipSync({
    ...unzipSync(two),
    'xl/_rels/workbook.xml.rels': enc(`<Relationships>${rels.map(([type, target, rest = ''], i) =>
      `<Relationship Id="rId${i + 1}" Type="${type.includes(':') ? type : `${RELS}/${type}`}" Target="${target}"${rest}/>`).join('')}</Relationships>`),
  });
  const sheet1: [string, string] = ['worksheet', 'worksheets/sheet1.xml'];
  const sheet2: [string, string] = ['worksheet', 'worksheets/sheet2.xml'];

  it('refuses a sheet that points to something else, instead of moving on to the next', () => {
    for (const type of ['styles', 'unknown', 'http://example.com/worksheets']) {
      expect(() => readXlsxWorkbook(withRels([type, 'styles.xml'], sheet2)), type).toThrow(invalid('"First" points to a file that is no worksheet'));
    }
    expect(() => readXlsxWorkbook(withRels(sheet1, ['worksheet', 'worksheets/SHEET1.xml']))).toThrow(invalid('"Second" has the same file'));
  });

  it('skips the tabs that hold no table', () => {
    for (const type of ['chartsheet', 'dialogsheet', 'http://schemas.microsoft.com/office/2006/relationships/xlMacrosheet']) {
      expect(readXlsxWorkbook(withRels([type, 'other.xml'], sheet2)).sheetNames, type).toEqual(['Second']);
    }
  });

  it('refuses strings and formats that are declared but missing, and does without when they are not declared', () => {
    for (const type of ['styles', 'sharedStrings']) {
      expect(() => readXlsxWorkbook(withRels(sheet1, sheet2, [type, 'gone.xml'])), type).toThrow(invalid('"xl/gone.xml" is missing'));
      expect(() => readXlsxWorkbook(withRels(sheet1, sheet2, [type, 'http://example.com/a.xml', ' TargetMode="External"'])), type)
        .toThrow(invalid('no single file'));
      expect(() => readXlsxWorkbook(withRels(sheet1, sheet2, [type, 'styles.xml'], [type, 'other.xml'])), type).toThrow(invalid('no single file'));
    }
    expect(readXlsxWorkbook(withRels(sheet1, sheet2)).rows[0]!.cells[0]!.value).toBe('1');
  });

  it('decodes escapes in sheet names once, and compares the decoded names', () => {
    const named = (...names: string[]): Uint8Array => buildWorkbook(names.map((name, i) => ({ name, xml: row(i) })));
    expect(readXlsxWorkbook(named('_x005F_x0041_', '_x0041_', 'a&amp;b')).sheetNames).toEqual(['_x0041_', 'A', 'a&b']);
    expect(() => readXlsxWorkbook(named('A', '_x0041_'))).toThrow(invalid('two sheets named "A"'));
  });
});

describe('XLSX reader: values that must not get lost', () => {
  it('refuses a cell whose value does not match its type', () => {
    for (const cell of [
      '<c r="A1"><v>1</v><is><t>a</t></is></c>',
      '<c r="A1" t="inlineStr"><is><t>a</t></is><v>1</v></c>',
      '<c r="A1" t="inlineStr"><v>text</v></c>',
      '<c r="A1"><is><t>text</t></is></c>',
    ]) {
      expect(() => read(`<row r="1">${cell}</row>`), cell).toThrow(invalid('value'));
    }
  });

  it('keeps a formula with an empty text as its result, in every way to store it', () => {
    const cells = cellsOf('<row r="1"><c t="s"><f>B1</f><v>0</v></c><c t="str"><f>B1</f><v></v></c>'
      + '<c t="inlineStr"><f>B1</f><is><t/></is></c><c t="inlineStr"><f>B1</f><is><t>x</t></is></c></row>', strings('<si/>'));
    expect(cells.map((cell) => [cell.value, cell.kind])).toEqual([['', 'formula'], ['', 'formula'], ['', 'formula'], ['x', 'formula']]);
  });

  it('reports an inline formula without a result, and does not take it for an empty text', () => {
    const wb = read('<row r="1"><c r="A1" t="inlineStr"><f>B1&amp;C1</f></c><c r="B1"><v>1</v></c></row>');
    expect(wb.rows[0]!.cells[0]!.kind).toBe('formula-uncached');
    expect(wb.warnings).toEqual(['Row 1, column 1: formula cell has no cached value']);
  });

  it('gives each cell to the first of two merged ranges that overlap, and says so', () => {
    const repeated = (...refs: string[]) => readXlsxWorkbook(buildWorkbook([{
      name: 'S',
      xml: '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>x</v></c></row><row r="2"><c r="A2" t="str"><v>y</v></c></row></sheetData>'
        + `<mergeCells>${refs.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells></worksheet>`,
    }]), { mergeMode: 'repeat-master' });
    const table = (wb: ReturnType<typeof repeated>): string[][] => wb.rows.map((row) => row.cells.map((c) => c.value));
    const same = repeated('A1:B1', 'A1:B1');
    expect([table(same), same.warnings]).toEqual([[['x', 'x'], ['y']], []]);
    const overlapping = repeated('B1:B2', 'A2:C2');
    expect([table(overlapping), overlapping.warnings]).toEqual([
      [['x'], ['y', '', 'y']],
      ['1 merged range(s) overlap an earlier one, to which the shared cells belong, so their values can be incomplete, the first is A2:C2 with B1:B2'],
    ]);
    // The first cell of the second range belongs to the first one, so there is nothing to fill it with.
    const covered = repeated('A1:A2', 'A2:B2');
    expect([table(covered), covered.warnings.length]).toEqual([[['x'], ['x']], 2]);
  });

  it('gives the stored number of a formula that shows a date', () => {
    const [formula, plain] = cellsOf('<row r="1"><c s="0"><f>DATE(2025,1,1)</f><v>45658</v></c><c s="0"><v>45658</v></c></row>', styles([14]));
    expect(formula).toMatchObject({ value: '2025-01-01', kind: 'formula', rawNumber: 45_658 });
    expect(plain).toEqual({ value: '2025-01-01', kind: 'date', col: 2, indent: 0, numFmt: 'mm-dd-yy' });
  });

  it('reports a formula behind a merged cell, with or without a result, but no cell without content', () => {
    const warnings = (body: string) => read(`<row r="1"><c r="A1"><v>1</v></c><c r="B1">${body}</c></row>`, {},
      '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>').warnings;
    for (const body of ['<f>C1</f>', '<f>C1</f><v/>', '<f>C1</f><v></v>', '<f t="shared" si="0"/>', '<v>0</v>', '<v xml:space="preserve">0</v>']) {
      expect(warnings(body), body).toEqual(['1 cell(s) hidden behind merged cells hold a value or a formula that was left out, the first at row 1, column 2']);
    }
    for (const body of ['', '<v/>', '<v />', '<v></v>', '<is/>', '<is></is>']) expect(warnings(body), body).toEqual([]);
  });

  it('refuses a broken cell behind a merged one without reading it again and again', () => {
    const start = performance.now();
    for (const body of ['<v ', '<is\t', '<x:v ', '<x']) {
      expect(() => read(`<row r="1"><c r="A1"/><c r="B1">${body.repeat(120_000)}</c></row>`, {},
        '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>'), body).toThrow(expect.objectContaining({ code: 'INVALID_XLSX' }) as Error);
    }
    expect(performance.now() - start).toBeLessThan(4_000);
  });

  it('reports values behind merged cells, which it leaves out', () => {
    const wb = read('<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1" t="inlineStr"><is><t>x</t></is></c><c r="D1"></c></row>', {},
      '<mergeCells><mergeCell ref="A1:D1"/></mergeCells>');
    expect(wb.rows[0]!.cells.map((cell) => cell.value)).toEqual(['1']);
    expect(wb.warnings).toEqual(['2 cell(s) hidden behind merged cells hold a value or a formula that was left out, the first at row 1, column 2']);
  });
});

describe('XLSX reader: number formats and dates', () => {
  const number = '<row r="1"><c s="0"><v>45658.5</v></c></row>';

  it('refuses a number in a format of the workbook that it does not define', () => {
    expect(() => read(number, styles([164]))).toThrow(invalid('does not define number format 164'));
    expect(() => read(number, styles([164], '<numFmt numFmtId="164"/>'))).toThrow(invalid('does not define number format 164'));
    // Only a number needs its format.
    expect(values('<row r="1"><c s="0" t="b"><v>1</v></c><c s="0"/><c s="1"><v>7</v></c></row>', styles([164, 0]))).toEqual(['true', '', '7']);
  });

  it('does not take a format without an id for the standard format', () => {
    const plain = cellsOf(number, styles([0], '<numFmt formatCode="yyyy-mm-dd"/>'))[0]!;
    expect([plain.kind, plain.value]).toEqual(['number', '45658.5']);
  });

  it('refuses two definitions of one format, but not the same one twice', () => {
    const format = (code: string): string => `<numFmt numFmtId="164" formatCode="${code}"/>`;
    expect(() => read(number, styles([164], format('0') + format('yyyy')))).toThrow(invalid('number format 164 twice'));
    expect(values(number, styles([164], format('yyyy') + format('yyyy')))).toEqual(['2025-01-01T12:00:00Z']);
    expect(() => read(number, styles([], '<numFmt numFmtId="x" formatCode="0"/>'))).toThrow(invalid('number format id "x"'));
  });

  it('decodes escapes in a format once', () => {
    const coded = (code: string) => cellsOf(number, styles([164], `<numFmt numFmtId="164" formatCode="${code}"/>`))[0];
    expect(coded('_x0079_yyy')).toMatchObject({ value: '2025-01-01T12:00:00Z', numFmt: 'yyyy' });
    expect(coded('0&quot;_x005F_x0079_&quot;')).toMatchObject({ value: '45658.5', numFmt: '0"_x0079_"' });
  });

  it('reads the built-in dates of East Asian and Thai versions, and warns where the meaning depends on the language', () => {
    const kinds = (ids: number[]) => {
      const wb = read(`<row r="1">${ids.map((_, i) => `<c s="${i}"><v>45658.5</v></c>`).join('')}</row>`, styles(ids));
      return { values: [...new Set(wb.rows[0]!.cells.map((cell) => cell.value))], warnings: wb.warnings };
    };
    expect(kinds([27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58, 71, 72, 73, 74, 77, 81])).toEqual({ values: ['2025-01-01T12:00:00Z'], warnings: [] });
    expect(kinds([32, 33, 75, 76, 78, 80])).toEqual({ values: ['12:00:00'], warnings: [] });
    expect(kinds([0, 1, 5, 8, 37, 44, 48, 49, 59, 62, 67, 70])).toEqual({ values: ['45658.5'], warnings: [] });
    expect(kinds([79])).toEqual({ values: ['1095804:00:00'], warnings: [] });
    expect(values('<row r="1"><c s="0"><v>1.5</v></c></row>', styles([79]))).toEqual(['36:00:00']);
    const unclear = kinds([34, 35, 55, 56, 163]);
    expect(unclear.values).toEqual(['45658.5']);
    expect(unclear.warnings).toHaveLength(5);
    expect(unclear.warnings[0]).toContain('number format 34 depends on the language');
  });

  it('counts the days from the rounded number around 29 February 1900', () => {
    const wb = read(`<row r="1">${[59.999999999, 60.999999999, 61].map((n) => `<c s="0"><v>${n}</v></c>`).join('')}</row>`, styles([14]));
    expect(wb.rows[0]!.cells.map((cell) => cell.value)).toEqual(['1900-03-01', '1900-03-01', '1900-03-01']);
    expect(wb.warnings).toEqual(['Row 1, column 1: 29 February 1900 does not exist and was read as 1 March 1900']);
  });

  it('reads the durations of the Strict form', () => {
    const duration = (text: string): string[] => values(`<row r="1"><c t="d"><v>${text}</v></c></row>`);
    expect(['PT36H0M0.000S', 'P1DT1H', 'PT1.5S', '-PT90M'].flatMap(duration)).toEqual(['36:00:00', '25:00:00', '00:00:01.500', '-01:30:00']);
    for (const date1904 of [false, true]) {
      const zero = buildWorkbook([{ name: 'S', xml: '<worksheet><sheetData><row r="1"><c t="d"><v>PT0S</v></c></row></sheetData></worksheet>' }], {}, { date1904 });
      expect(readXlsxWorkbook(zero).rows[0]!.cells[0]!.value).toBe('00:00:00');
    }
    for (const text of ['P', 'PT', 'P1DT', 'P1M', 'P1Y', '36H', '1D', `PT${'9'.repeat(400)}H`, 'P2958466D']) expect(() => duration(text), text).toThrow(invalid('Invalid date'));
  });

  it('reads a number format in one pass, once for all cell formats that use it', () => {
    const time = (ids: number[], codes: string[]): number => {
      const formats = codes.map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${code}"/>`).join('');
      const start = performance.now();
      read('<row r="1"><c s="0"><v>1</v></c></row>', styles(ids, formats));
      return performance.now() - start;
    };
    const long = (part: string): string => part.repeat(Math.floor(16_000 / part.length));
    const ids = Array.from({ length: 300 }, (_, i) => 164 + i);
    for (const part of ['s', 's.', '[', '[h', '[&lt;1', '&quot;', ';']) {
      expect(time(ids, ids.map((id) => `${long(part)}${id}`)), part).toBeLessThan(4_000);
    }
    expect(time(new Array<number>(20_000).fill(164), [long('s')]), 'one format for all').toBeLessThan(4_000);
  }, 60_000);

  it('finds the date codes of a format among its other parts', () => {
    const shown = (code: string, value = '1.5'): string => values(`<row r="1"><c s="0"><v>${value}</v></c></row>`,
      styles([164], `<numFmt numFmtId="164" formatCode="${code}"/>`))[0]!;
    const [date, clock, elapsed, plain] = ['1900-01-01T12:00:00Z', '12:00:00', '36:00:00', '1.5'];
    for (const [code, value] of [
      ['ss.00', clock], ['h:mm:ss.000', clock], ['[ss].00', elapsed], ['[h]:mm', elapsed], ['[H]&quot;0&quot;', elapsed], ['ss[Red].0', clock],
      ['ss\\.0', plain], ['s0', plain], ['0.00', plain], ['mmm', date], ['[$-409]d', date], ['[Red]0', plain], ['General', plain], ['General&quot;d&quot;', plain],
      ['0&quot;d', plain], ['0_d', plain], ['0*d', plain], ['0\\d', plain], ['[d', date], ['yyyy;0', date], ['0;yyyy', plain], ['[&lt;1]0;yyyy', date],
      ['[&gt;1]yyyy;0', date], ['[&gt;=2]yyyy;0', plain], ['0;0;0;yyyy', plain], ['yyyy;@', date], ['yyyy&quot;;&quot;;0', date],
    ] as const) expect(shown(code), code).toBe(value);
  });

  it('refuses a very long run of digits without trying every way to split it', () => {
    const start = performance.now();
    expect(() => read(`<row r="1"><c><v>${'1'.repeat(400_000)}x</v></c></row>`)).toThrow(invalid('Invalid numeric'));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
