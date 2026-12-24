/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Damaged or contradictory files: the reader refuses them, and never returns wrong data without a word. */

import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { readXlsxWorkbook, XlsxReadError } from './index.js';
import type { XlsxLimits } from './xlsx-zip.js';
import { buildWorkbook, enc } from './__fixtures__/xlsx-test-workbook.js';

const sheet = (rows: string, rest = ''): string => `<worksheet><sheetData>${rows}</sheetData>${rest}</worksheet>`;
const readXml = (xml: string, extras: Record<string, string> = {}, limits?: Partial<XlsxLimits>) =>
  readXlsxWorkbook(buildWorkbook([{ name: 'S', xml }], extras), { limits });
const read = (rows: string, extras: Record<string, string> = {}, limits?: Partial<XlsxLimits>) =>
  readXml(sheet(rows), extras, limits);
const values = (rows: string, extras: Record<string, string> = {}): string[] =>
  read(rows, extras).rows.flatMap((row) => row.cells.map((cell) => cell.value));

function refusal(run: () => unknown): XlsxReadError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(XlsxReadError);
    return error as XlsxReadError;
  }
  throw new Error('The file was read, but it had to be refused.');
}
const expectInvalid = (run: () => unknown, message: string, label = message): void => {
  expect(refusal(run), label).toMatchObject({ code: 'INVALID_XLSX', message: expect.stringContaining(message) as unknown });
};

/** The archive with the given text files replaced, or removed when `null`. */
function withParts(bytes: Uint8Array, parts: Record<string, string | null>): Uint8Array {
  const files: Record<string, Uint8Array> = unzipSync(bytes);
  for (const [name, content] of Object.entries(parts)) {
    if (content === null) delete files[name];
    else files[name] = enc(content);
  }
  return zipSync(files);
}

const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = (id: string, type: string, target: string, rest = ''): string =>
  `<Relationship Id="${id}" Type="${RELS}/${type}" Target="${target}"${rest}/>`;

describe('XLSX reader refuses: sheets that cannot be found', () => {
  const two = buildWorkbook([
    { name: 'First', xml: sheet('<row r="1"><c r="A1"><v>1</v></c></row>') },
    { name: 'Second', xml: sheet('<row r="1"><c r="A1"><v>2</v></c></row>') },
  ]);
  const workbook = (sheets: string): string => `<workbook xmlns:r="${RELS}"><sheets>${sheets}</sheets></workbook>`;
  const sheets = '<sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/>';
  const rels = (...list: string[]): string => `<Relationships>${list.join('')}</Relationships>`;
  const first = rel('rId1', 'worksheet', 'worksheets/sheet1.xml');
  const second = rel('rId2', 'worksheet', 'worksheets/sheet2.xml');
  const build = (sheetList: string, relList: string): Uint8Array =>
    withParts(two, { 'xl/workbook.xml': workbook(sheetList), 'xl/_rels/workbook.xml.rels': relList });

  it('reads the workbook the damaged ones are made from', () => {
    const bytes = build(sheets, rels(first, second));
    expect(readXlsxWorkbook(bytes, { sheetIndex: 1 })).toMatchObject({ sheetName: 'Second', sheetNames: ['First', 'Second'] });
  });

  it('does not move on to the next sheet when the file of one is missing', () => {
    const bytes = withParts(two, { 'xl/worksheets/sheet1.xml': null });
    for (const options of [{}, { sheetIndex: 0 }, { sheet: 'Second' }]) {
      expectInvalid(() => readXlsxWorkbook(bytes, options), 'Worksheet "First" is missing');
    }
  });

  it('refuses a sheet without a usable relationship', () => {
    expectInvalid(() => readXlsxWorkbook(build(sheets, rels(second))), 'Worksheet "First"');
    expectInvalid(
      () => readXlsxWorkbook(build(sheets, rels(rel('rId1', 'worksheet', 'https://example.com/a.xml', ' TargetMode="External"'), second))),
      'Worksheet "First"',
    );
    expectInvalid(() => readXlsxWorkbook(build('<sheet name="First" sheetId="1"/>', rels(first))), 'Worksheet "First"');
    expectInvalid(() => readXlsxWorkbook(build('<sheet sheetId="1" r:id="rId1"/>', rels(first))), 'without a name');
  });

  it('refuses two sheets with one name and two relationships with one id', () => {
    expectInvalid(() => readXlsxWorkbook(build(sheets.replace('Second', 'First'), rels(first, second))), 'two sheets named "First"');
    expectInvalid(
      () => readXlsxWorkbook(build(sheets, rels(first, second, rel('rId1', 'worksheet', 'worksheets/sheet2.xml')))),
      'relationship "rId1" twice',
    );
  });

  it('still skips a chart sheet, which holds no cells', () => {
    const bytes = build(sheets, rels(rel('rId1', 'chartsheet', 'chartsheets/sheet1.xml'), second));
    expect(readXlsxWorkbook(bytes)).toMatchObject({ sheetName: 'Second', sheetNames: ['Second'] });
  });
});

describe('XLSX reader refuses: contradictory cells', () => {
  it('refuses a cell that is given twice', () => {
    for (const rows of [
      '<row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>',
      '<row r="1"><c r="A1"><v>1</v></c></row><row r="1"><c r="A1"><v>2</v></c></row>',
      '<row r="1"><c r="B1"><v>1</v></c><c r="A1"><v>1</v></c><c><v>2</v></c></row>',
      '<row r="1"><c r="A1"/><c r="A1"><v>42</v></c></row>',
      '<row r="1"><c r="C1"/><c r="B1"/><c r="A1"/><c r="B1"><v>42</v></c></row>',
      '<row r="2"><c><v>1</v></c></row><row r="1"/><row r="2"><c r="B2"><v>1</v></c></row>',
    ]) {
      expectInvalid(() => read(rows), 'more than once', rows);
    }
  });

  it('refuses a cell whose reference names another row', () => {
    expectInvalid(() => read('<row r="1"><c r="A1"><v>1</v></c><c r="B9"><v>3</v></c></row>'), '"B9" stands in row 1');
    expectInvalid(() => read('<row><c r="A4"><v>1</v></c><c r="B5"><v>3</v></c></row>'), '"B5" stands in row 4');
  });

  it('refuses a cell with two values, or with another cell inside', () => {
    expectInvalid(() => read('<row r="1"><c r="A1"><v>1</v><v>2</v></c></row>'), 'more than one value');
    expectInvalid(
      () => read('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is><is><t>b</t></is></c></row>'),
      'more than one value',
    );
    expectInvalid(() => read('<row r="1"><c r="A1"><c r="B1"><v>1</v></c></c></row>'), '<c> inside another <c>');
  });

  it('reads rows and cells in any order', () => {
    expect(values('<row r="2"><c r="B2"><v>4</v></c><c r="A2"><v>3</v></c></row><row r="1"><c r="A1"><v>1</v></c></row>'))
      .toEqual(['1', '3', '4']);
  });
});

describe('XLSX reader refuses: broken XML', () => {
  const row = '<row r="1"><c r="A1"><v>1</v></c></row>';

  it('refuses a sheet that is cut off or has tags that do not match', () => {
    for (const xml of [
      `<worksheet><sheetData>${row}</sheetData>`,
      `<worksheet><sheetData>${row}</sheetData></worksheet`,
      `<worksheet><sheetData>${row}</sheetData></sheet>`,
      `<worksheet><sheetData>${row}</worksheet></sheetData>`,
      `<worksheet><sheetData>${row}</row></sheetData></worksheet>`,
      `<worksheet><sheetData>${row}</sheetData></worksheet><worksheet/>`,
      `<worksheet><sheetData>${row}</sheetData></worksheet>text`,
      `<worksheet><sheetData>${row}</sheetData><a b="1></a></worksheet>`,
      `<worksheet><sheetData>${row}</sheetData>< a></a></worksheet>`,
      '',
    ]) {
      expect(refusal(() => readXml(xml)).code, xml).toBe('INVALID_XLSX');
    }
  });

  it('refuses the other files of the workbook when they are cut off', () => {
    const base = buildWorkbook([{ name: 'S', xml: sheet(row) }]);
    const files = unzipSync(base);
    const cut = (name: string): string => new TextDecoder().decode(files[name]).trimEnd().replace(/<\/[^<]*>$/, '');
    for (const name of ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels']) {
      expectInvalid(() => readXlsxWorkbook(withParts(base, { [name]: cut(name) })), 'is never closed', name);
    }
    expectInvalid(() => read(row, { 'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/></cellXfs>' }), 'is never closed');
    expectInvalid(() => read(row, { 'xl/sharedStrings.xml': '<sst><si><t>a</t></si>' }), 'is never closed');
  });

  it('refuses a second table or a second list of merged ranges', () => {
    expectInvalid(() => readXml(sheet(row, `<sheetData>${row}</sheetData>`)), 'more than one <sheetData>');
    const merges = '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>';
    expectInvalid(() => readXml(sheet(row, merges + merges)), 'more than one <mergeCells>');
  });

  it('refuses an entity XML does not know, and a bare ampersand', () => {
    for (const content of ['a&bogus;b', 'a & b', 'a&nbsp;b', '&#xZZ;']) {
      expectInvalid(() => read(`<row r="1"><c t="inlineStr"><is><t>${content}</t></is></c></row>`), 'Invalid XML entity', content);
      expectInvalid(() => read(`<row r="1"><c t="str"><v>${content}</v></c></row>`), 'Invalid XML entity', content);
    }
    expectInvalid(() => read('<row r="&bogus;"><c><v>1</v></c></row>'), 'Invalid XML entity');
    expect(values('<row r="1"><c t="inlineStr"><is><t><![CDATA[a & b &bogus;]]></t></is></c></row>')).toEqual(['a & b &bogus;']);
  });

  it('refuses an attribute that is given twice or has no value, and tags inside a text', () => {
    expectInvalid(() => read('<row r="1"><c r="A1" r="B1"><v>1</v></c></row>'), 'attribute "r"');
    expectInvalid(() => read('<row r="1"><c r s="0"><v>1</v></c></row>'), 'attribute');
    expectInvalid(() => read('<row r="1"><c t="str"><v>a<b/>c</v></c></row>'), 'inside a text');
  });

  it('refuses XML that is nested far deeper than any workbook', () => {
    const deep = '<a>'.repeat(100_000) + '</a>'.repeat(100_000);
    expectInvalid(() => readXml(sheet(row, deep)), 'nested');
  });

  it('takes the forms XML allows', () => {
    const xml = `<?xml version="1.0"?>\n<!-- a > b --><x:worksheet xmlns:x="u" a='>"'><x:sheetData ><x:row r = "1" >`
      + '<x:c r="A1"\n><x:v>1</x:v ></x:c></x:row></x:sheetData\n><größe b="/"/><?pi <a> ?></x:worksheet>\n';
    expect(readXml(xml).rows[0]?.cells[0]?.value).toBe('1');
  });
});

describe('XLSX reader refuses: formats, numbers and dates', () => {
  const escaped = (code: string): string => code.replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const formats = (...codes: string[]): Record<string, string> => ({
    'xl/styles.xml': `<styleSheet><numFmts>${codes.map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escaped(code)}"/>`).join('')}</numFmts>`
      + `<cellXfs>${codes.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join('')}</cellXfs></styleSheet>`,
  });
  const shown = (code: string, ...numbers: number[]): string[] =>
    values(`<row r="1">${numbers.map((n) => `<c s="0"><v>${n}</v></c>`).join('')}</row>`, formats(code));

  it('uses the section of a format that applies to the number', () => {
    expect(shown('yyyy-mm-dd;[Red]0;0', 1, 0, -5)).toEqual(['1900-01-01', '0', '-5']);
    expect(shown('0;0;yyyy-mm-dd', 5, 0)).toEqual(['5', '1899-12-31']);
    expect(shown('yyyy-mm-dd;0', 0, -1)).toEqual(['1899-12-31', '-1']);
    expect(shown('yyyy-mm-dd;', 1, -1)).toEqual(['1900-01-01', '-1']);
  });

  it('uses the conditions of a format', () => {
    expect(shown('[<100]0;yyyy-mm-dd', 99, 100)).toEqual(['99', '1900-04-09']);
    expect(shown('[Red][>=100]yyyy-mm-dd;[<0]0;0.0', 100, -1, 5)).toEqual(['1900-04-09', '-1', '5']);
    expect(shown('[=1]yyyy-mm-dd;0', 1, 2)).toEqual(['1900-01-01', '2']);
    expect(shown('[<>1]yyyy-mm-dd;0', 1, 2)).toEqual(['1', '1900-01-02']);
    expect(shown('[<100]yyyy-mm-dd;[>200]yyyy-mm-dd', 150)).toEqual(['150']);
  });

  it('does not take the section for text as one for numbers, or a sign in a text for a divider', () => {
    expect(shown('[$-409]d\\-mmm\\-yy;@', 1, 0)).toEqual(['1900-01-01', '1899-12-31']);
    expect(shown('yyyy-mm-dd;0;0;"d;"@', 1, 0)).toEqual(['1900-01-01', '0']);
    // One section with a zero is a number. Cut at the `;` in the text, `yy` alone would be a date.
    expect(shown('yy";"0', 1)).toEqual(['1']);
    expect(shown('yy\\;0', 1)).toEqual(['1']);
    expect(shown('0\\"yyyy\\"', 7)).toEqual(['7']);
    expect(shown('yyyy\\"mm\\"', 1)).toEqual(['1900-01-01']);
  });

  it('refuses a cell format the workbook does not have', () => {
    const one = formats('0');
    for (const style of ['8', '1', '-1', 'x', '0.5', '0x0']) {
      expectInvalid(() => read(`<row r="1"><c r="A1" s="${style}"><v>1</v></c></row>`, one), `cell format "${style}"`);
    }
    expectInvalid(() => read('<row r="1"><c r="A1" s="8"><v>1</v></c></row>'), 'cell format "8"');
    // Without a style file, 0 is the standard format.
    expect(values('<row r="1"><c r="A1" s="0"><v>1</v></c></row>')).toEqual(['1']);
  });

  it('refuses a stored date that is none', () => {
    const dated = (value: string): string => `<row r="1"><c r="A1" t="d"><v>${value}</v></c></row>`;
    for (const value of ['never', '2025-02-30', '2025-13-01', '2025-1-1', '45000', '2025-01-01T25:00', '2025-01-01T10:00+99:00', '24:00:01']) {
      expectInvalid(() => read(dated(value)), 'Invalid date', value);
    }
    const valid = ['2025-01-31', '2024-02-29T08:30', '2025-01-01T10:00:00.123Z', '2025-01-01T10:00:00+01:00', '08:30:00', 'T08:30'];
    for (const value of valid) expect(values(dated(value)), value).toEqual([value]);
  });

  it('refuses numbers in a form XML has not', () => {
    for (const value of ['0x10', '1,5', '1 2', '0b1']) {
      expectInvalid(() => read(`<row r="1"><c r="A1"><v>${value}</v></c></row>`), 'Invalid numeric', value);
    }
    expect(values('<row r="1"><c><v>-1.5E+3</v></c><c><v>.5</v></c><c><v>+2.</v></c></row>')).toEqual(['-1.5E+3', '.5', '+2.']);
    expectInvalid(() => read('<row r="0x1"><c><v>1</v></c></row>'), 'row number');
    expectInvalid(() => read('<row r="1"><c t="s"><v>0x0</v></c></row>', { 'xl/sharedStrings.xml': '<sst><si><t>a</t></si></sst>' }), 'shared string');
  });
});

describe('XLSX reader refuses: archives and size', () => {
  const bytes = buildWorkbook([{ name: 'S', xml: sheet('<row r="1"><c r="A1"><v>1</v></c></row>') }]);

  it('refuses an entry whose own header states another checksum or size than the directory', () => {
    for (const [field, value] of [[14, 0x12345678], [18, 1], [22, 1]] as const) {
      const damaged = new Uint8Array(bytes);
      const view = new DataView(damaged.buffer);
      view.setUint32(view.getUint32(view.getUint32(damaged.length - 6, true) + 42, true) + field, value, true);
      expectInvalid(() => readXlsxWorkbook(damaged), 'local header', `field ${field}`);
    }
  });

  it('limits the number of shared strings, which may all be empty', () => {
    const shared = (count: number) => ({ 'xl/sharedStrings.xml': `<sst>${'<si/>'.repeat(count)}</sst>` });
    const rows = '<row r="1"><c r="A1"><v>1</v></c></row>';
    expect(read(rows, shared(3), { maxSharedStrings: 3 }).rows).toHaveLength(1);
    expect(refusal(() => read(rows, shared(4), { maxSharedStrings: 3 })))
      .toMatchObject({ code: 'XLSX_LIMIT_EXCEEDED', details: { limitKind: 'shared-strings', limit: 3 } });
  });
});
