/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  readXlsxWorkbook,
  selectXlsxHeaderRow,
  XlsxReadError,
} from './index.js';
import { buildWorkbook, enc } from './__fixtures__/xlsx-test-workbook.js';

describe('XLSX reader (readXlsxWorkbook / selectXlsxHeaderRow)', () => {
  it('reads cell types, rich text, phonetic <rPh> stripping, dates, formulas, errors, guarded text, numFmt, and indentation', () => {
    const sst =
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">`
      + `<si><t>GlobalId</t></si>`
      + `<si><r><t>Wall </t></r><r><t>A &amp; B</t></r></si>`
      + `<si><t>Concrete</t><rPh sb="0" eb="1"><t>CON</t></rPh></si>`
      + `<si><t>'=HYPERLINK("x")</t></si>`
      + `<si><t>Item</t></si>`
      + `</sst>`;

    const styles =
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<numFmts count="2">`
      + `<numFmt numFmtId="164" formatCode="0.00 &quot;mm&quot;"/>`
      + `<numFmt numFmtId="165" formatCode="yyyy-mm-dd"/>`
      + `</numFmts>`
      + `<cellXfs count="6">`
      + `<xf numFmtId="0"/>`
      + `<xf numFmtId="14"/>`
      + `<xf numFmtId="0" applyAlignment="1"><alignment indent="2"/></xf>`
      + `<xf numFmtId="9"/>`
      + `<xf numFmtId="164" applyAlignment="1"><alignment indent="1"/></xf>`
      + `<xf numFmtId="165"/>`
      + `</cellXfs>`
      + `</styleSheet>`;

    const sheetXml =
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
      + `<row r="1">`
      + `<c r="A1" t="s"><v>0</v></c>`
      + `<c r="B1" t="inlineStr"><is><t>Name</t></is></c>`
      + `<c r="C1" t="s"><v>4</v></c>`
      + `<c r="D1" t="inlineStr"><is><t>Flag</t></is></c>`
      + `<c r="E1" t="inlineStr"><is><t>Ratio</t></is></c>`
      + `<c r="F1" t="inlineStr"><is><t>Len</t></is></c>`
      + `<c r="G1" t="inlineStr"><is><t>Date</t></is></c>`
      + `<c r="H1" t="inlineStr"><is><t>CustomDate</t></is></c>`
      + `<c r="I1" t="inlineStr"><is><t>ZeroFormula</t></is></c>`
      + `<c r="J1" t="inlineStr"><is><t>Uncached</t></is></c>`
      + `<c r="K1" t="inlineStr"><is><t>Err</t></is></c>`
      + `<c r="L1" t="inlineStr"><is><t>Guarded</t></is></c>`
      + `</row>`
      + `<row r="2">`
      + `<c r="A2" t="str"><f>"G"&amp;"1"</f><v>G1</v></c>`
      + `<c r="B2" t="s"><v>1</v></c>`
      + `<c r="C2" t="s" s="2"><v>2</v></c>`
      + `<c r="D2" t="b"><v>0</v></c>`
      + `<c r="E2" s="3"><v>0.25</v></c>`
      + `<c r="F2" s="4"><v>250</v></c>`
      + `<c r="G2" s="1"><v>45658</v></c>`
      + `<c r="H2" s="5"><v>45658.5</v></c>`
      + `<c r="I2"><f>1-1</f><v>0</v></c>`
      + `<c r="J2"><f>SUM(E2:F2)</f></c>`
      + `<c r="K2" t="e"><f>1/0</f><v>#DIV/0!</v></c>`
      + `<c r="L2" t="s"><v>3</v></c>`
      + `</row>`
      + `</sheetData></worksheet>`;

    const bytes = buildWorkbook([{ name: 'Walls', xml: sheetXml }], {
      'xl/sharedStrings.xml': sst,
      'xl/styles.xml': styles,
    });

    const wb = readXlsxWorkbook(bytes);
    expect(wb.sheetName).toBe('Walls');
    expect(wb.sheetState).toBe('visible');
    expect(wb.rows).toHaveLength(2);
    const data = wb.rows[1]!.cells;

    expect(data[0]).toMatchObject({ value: 'G1', kind: 'formula', col: 1, indent: 0 });
    expect(data[1]).toMatchObject({ value: 'Wall A & B', kind: 'richText', col: 2, indent: 0 });
    expect(data[2]).toMatchObject({ value: 'Concrete', kind: 'string', col: 3, indent: 2 });
    expect(data[3]).toMatchObject({ value: 'false', kind: 'boolean', col: 4, indent: 0 });
    expect(data[4]).toMatchObject({ value: '0.25', kind: 'number', rawNumber: 0.25, numFmt: '0%', col: 5 });
    expect(data[5]).toMatchObject({ value: '250', kind: 'number', rawNumber: 250, numFmt: '0.00 "mm"', indent: 1, col: 6 });
    expect(data[6]).toMatchObject({ value: '2025-01-01', kind: 'date', col: 7 });
    expect(data[7]).toMatchObject({ value: '2025-01-01T12:00:00Z', kind: 'date', col: 8 });
    expect(data[8]).toMatchObject({ value: '0', kind: 'formula', rawNumber: 0, col: 9 });
    expect(data[9]).toMatchObject({ value: '', kind: 'formula-uncached', col: 10 });
    expect(data[10]).toMatchObject({ value: '', kind: 'error', error: '#DIV/0!', col: 11 });
    expect(data[11]).toMatchObject({ value: '\'=HYPERLINK("x")', kind: 'string', guardedFormulaText: true, col: 12 });
    expect(wb.warnings).toHaveLength(2);
  });

  it('supports 1904 workbook date system', () => {
    const styles =
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
    const sheetXml = `<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>0</v></c></row></sheetData></worksheet>`;
    const bytes = buildWorkbook([{ name: 'Dates', xml: sheetXml }], { 'xl/styles.xml': styles }, { date1904: true });
    expect(readXlsxWorkbook(bytes).rows[0]?.cells[0]).toMatchObject({ value: '1904-01-01', kind: 'date' });
  });

  it('enumerates hidden/veryHidden sheets, prefers visible default, and selects by name or index', () => {
    const mk = (v: string) => `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${v}</t></is></c></row></sheetData></worksheet>`;
    const bytes = buildWorkbook([
      { name: 'Meta', xml: mk('meta'), state: 'hidden' },
      { name: 'Internal', xml: mk('internal'), state: 'veryHidden' },
      { name: 'Walls', xml: mk('walls'), state: 'visible' },
      { name: 'Doors', xml: mk('doors'), state: 'visible' },
    ]);

    const { sheets } = readXlsxWorkbook(bytes);
    expect(sheets).toEqual([
      { name: 'Meta', index: 0, state: 'hidden' },
      { name: 'Internal', index: 1, state: 'veryHidden' },
      { name: 'Walls', index: 2, state: 'visible' },
      { name: 'Doors', index: 3, state: 'visible' },
    ]);

    const visibleDefault = readXlsxWorkbook(bytes, { visibleOnlyDefault: true });
    expect(visibleDefault.sheetName).toBe('Walls');
    expect(visibleDefault.sheetIndex).toBe(2);
    expect(visibleDefault.sheetState).toBe('visible');

    const byIndex = readXlsxWorkbook(bytes, { sheetIndex: 0 });
    expect(byIndex.sheetName).toBe('Meta');
    expect(byIndex.sheetState).toBe('hidden');
    expect(byIndex.rows[0]?.cells[0]?.value).toBe('meta');

    const byName = readXlsxWorkbook(bytes, { sheet: 'Doors' });
    expect(byName.rows[0]?.cells[0]?.value).toBe('doors');

    try {
      readXlsxWorkbook(bytes, { sheet: 'Windows' });
      expect.unreachable('expected SHEET_NOT_FOUND');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('SHEET_NOT_FOUND');
      expect((err as XlsxReadError).message).toContain('Walls, Doors');
    }

    try {
      readXlsxWorkbook(bytes, { sheetIndex: 9 });
      expect.unreachable('expected SHEET_NOT_FOUND');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('SHEET_NOT_FOUND');
    }
  });

  it('parses merged cells in master-only and repeat-master modes and detects IFClite list-export header row 4', () => {
    const sheetXml =
      `<worksheet><sheetData>`
      + `<row r="1"><c r="A1" t="inlineStr"><is><t>Wall Schedule</t></is></c><c r="B1" t="inlineStr"><is><t>ignored-slave</t></is></c></row>`
      + `<row r="2"><c r="A2" t="inlineStr"><is><t>Exported 2026-12-22 · 2 items</t></is></c></row>`
      + `<row r="4"><c r="A4" t="inlineStr"><is><t>GlobalId</t></is></c><c r="B4" t="inlineStr"><is><t>Name</t></is></c><c r="C4" t="inlineStr"><is><t>Name</t></is></c></row>`
      + `<row r="5"><c r="A5" t="inlineStr"><is><t>G1</t></is></c><c r="B5" t="inlineStr"><is><t>SharedGroup</t></is></c><c r="C5" t="inlineStr"><is><t>V1</t></is></c></row>`
      + `<row r="6"><c r="A6" t="inlineStr"><is><t>G2</t></is></c><c r="C6" t="inlineStr"><is><t>V2</t></is></c></row>`
      + `</sheetData>`
      + `<mergeCells count="3"><mergeCell ref="A1:C1"/><mergeCell ref="A2:C2"/><mergeCell ref="B5:B6"/></mergeCells>`
      + `</worksheet>`;

    const bytes = buildWorkbook([{ name: 'List', xml: sheetXml }]);

    const masterOnly = readXlsxWorkbook(bytes);
    expect(masterOnly.merges).toHaveLength(3);
    expect(masterOnly.rows[0]?.cells.map((c) => c.value)).toEqual(['Wall Schedule']);
    expect(masterOnly.rows[4]?.cells.map((c) => c.value)).toEqual(['G2', '', 'V2']);

    const sel = selectXlsxHeaderRow(masterOnly);
    expect(sel.headerRowNumber).toBe(4);
    expect(sel.listBannerSkipped).toBe(true);
    expect(sel.headers).toEqual(['GlobalId', 'Name', 'Name_2']);
    expect(sel.dataRows).toHaveLength(2);

    const explicit = selectXlsxHeaderRow(masterOnly, { headerRow: 1 });
    expect(explicit.headerRowNumber).toBe(1);
    expect(explicit.listBannerSkipped).toBe(false);

    const repeated = readXlsxWorkbook(bytes, { mergeMode: 'repeat-master' });
    expect(repeated.rows[4]?.cells.map((c) => c.value)).toEqual(['G2', 'SharedGroup', 'V2']);
  });

  it('fills omitted rows inside vertical merges in repeat-master mode within configured limits', () => {
    const omittedXml =
      `<worksheet><sheetData>`
      + `<row r="1"><c r="A1" t="inlineStr"><is><t>Group A</t></is></c></row>`
      + `<row r="3"><c r="B3"><v>10</v></c></row>`
      + `</sheetData>`
      + `<mergeCells count="1"><mergeCell ref="A1:A4"/></mergeCells>`
      + `</worksheet>`;

    const bytes = buildWorkbook([{ name: 'Merged', xml: omittedXml }]);
    const repeated = readXlsxWorkbook(bytes, { mergeMode: 'repeat-master' });
    expect(repeated.rows.map((r) => ({ rowNumber: r.rowNumber, cells: r.cells.map((c) => c.value) }))).toEqual([
      { rowNumber: 1, cells: ['Group A'] },
      { rowNumber: 2, cells: ['Group A'] },
      { rowNumber: 3, cells: ['Group A', '10'] },
      { rowNumber: 4, cells: ['Group A'] },
    ]);

    try {
      readXlsxWorkbook(bytes, { mergeMode: 'repeat-master', limits: { maxRows: 3 } });
      expect.unreachable('expected row limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'rows', limit: 3 });
    }

    try {
      readXlsxWorkbook(bytes, { mergeMode: 'repeat-master', limits: { maxTextChars: 15 } });
      expect.unreachable('expected text limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'text', limit: 15 });
    }

    try {
      readXlsxWorkbook(bytes, { mergeMode: 'repeat-master', limits: { maxCells: 3 } });
      expect.unreachable('expected cell limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'cells', limit: 3 });
    }
  });

  it('handles self-closing tags (<t/>, <rPh/>, <si/>, <v/>, <f/>, <sheetData/>, <cellXfs/>) accurately', () => {
    const sst =
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<si/>`
      + `<si><r><t/></r><r><t>Hello</t></r></si>`
      + `<si><rPh sb="0" eb="1"/><rPh sb="0" eb="1"><t>KANA</t></rPh><t>Kanji</t></si>`
      + `</sst>`;
    const styles = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs/></styleSheet>`;
    const sheetXml =
      `<worksheet><sheetData>`
      + `<row r="1">`
      + `<c r="A1" t="s"><v>1</v></c>`
      + `<c r="B1" t="inlineStr"><is><r><t/></r><r><t>Inline</t></r></is></c>`
      + `<c r="C1" t="s"><v>2</v></c>`
      + `<c r="D1" t="str"><f>""</f><v/></c>`
      + `<c r="E1"><f t="shared" si="0"/><v>42</v></c>`
      + `</row>`
      + `</sheetData></worksheet>`;
    const emptySheetXml = `<worksheet><sheetData/></worksheet>`;

    const bytes = buildWorkbook(
      [
        { name: 'SelfClose', xml: sheetXml },
        { name: 'Blank', xml: emptySheetXml },
      ],
      { 'xl/sharedStrings.xml': sst, 'xl/styles.xml': styles },
    );

    const wb = readXlsxWorkbook(bytes, { sheet: 'SelfClose' });
    const row = wb.rows[0]!.cells;
    expect(row[0]).toMatchObject({ value: 'Hello', kind: 'richText' });
    expect(row[1]).toMatchObject({ value: 'Inline', kind: 'richText' });
    expect(row[2]).toMatchObject({ value: 'Kanji', kind: 'string' });
    expect(row[3]).toMatchObject({ value: '', kind: 'formula' });
    expect(row[4]).toMatchObject({ value: '42', kind: 'formula', rawNumber: 42 });

    const blank = readXlsxWorkbook(bytes, { sheet: 'Blank' });
    expect(blank.rows).toEqual([]);
  });

  it('accepts backslash archive entry names while rejecting normalized traversal and duplicate entries', () => {
    const validBackslash = zipSync(
      {
        'xl\\worksheets\\': new Uint8Array(0),
        'xl\\workbook.xml': enc(
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
          + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          + '<sheets><sheet name="Win" sheetId="1" r:id="rId1"/></sheets></workbook>',
        ),
        'xl\\_rels\\workbook.xml.rels': enc(
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets\\sheet1.xml"/>'
          + '</Relationships>',
        ),
        'xl\\worksheets\\sheet1.xml': enc(
          '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>OK</t></is></c></row></sheetData></worksheet>',
        ),
      },
      { level: 6 },
    );
    const wb = readXlsxWorkbook(validBackslash);
    expect(wb.sheetName).toBe('Win');
    expect(wb.rows[0]?.cells[0]?.value).toBe('OK');

    const traversal = zipSync({
      'xl\\..\\outside.xml': enc('<x/>'),
    });
    expect(() => readXlsxWorkbook(traversal)).toThrow(XlsxReadError);

    const duplicate = zipSync({
      'xl/workbook.xml': enc('<workbook/>'),
      'xl\\workbook.xml': enc('<workbook/>'),
    });
    try {
      readXlsxWorkbook(duplicate);
      expect.unreachable('expected duplicate entry refusal');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('INVALID_XLSX');
      expect((err as XlsxReadError).message).toContain('duplicate entry');
    }
  });

  it('only inflates the selected worksheet and reports limitKind for uncompressed budgets', () => {
    const bigText = 'X'.repeat(50_000);
    const smallXml = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>OK</t></is></c></row></sheetData></worksheet>`;
    const bigXml = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${bigText}</t></is></c></row></sheetData></worksheet>`;
    const bytes = buildWorkbook([
      { name: 'Small', xml: smallXml },
      { name: 'Large', xml: bigXml },
    ]);

    const wb = readXlsxWorkbook(bytes, { sheet: 'Small', limits: { maxInflatedBytes: 10_000 } });
    expect(wb.rows[0]?.cells[0]?.value).toBe('OK');

    try {
      readXlsxWorkbook(bytes, { sheet: 'Large', limits: { maxInflatedBytes: 10_000 } });
      expect.unreachable('expected inflated limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'inflated', limit: 10_000 });
    }

    // Stored (level 0) entries also carry limitKind: 'inflated'.
    const storedBytes = zipSync(
      {
        'xl/workbook.xml': enc('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
        'xl/_rels/workbook.xml.rels': enc('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
        'xl/worksheets/sheet1.xml': enc(bigXml),
      },
      { level: 0 },
    );
    try {
      readXlsxWorkbook(storedBytes, { limits: { maxInflatedBytes: 10_000 } });
      expect.unreachable('expected stored inflated limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'inflated', limit: 10_000 });
    }
  });

  it('handles missing or out-of-order row/cell refs, wrong dimension, and long uninspected attributes', () => {
    const longUnused = 'a'.repeat(50_000);
    const sheetXml =
      `<worksheet>`
      + `<dimension ref="A1:A1"/>`
      + `<sheetData>`
      + `<row r="4"><c r="C4"><v>30</v></c><c r="A4" x="${longUnused}"><v>10</v></c><c><v>20</v></c></row>`
      + `<row><c r="A2" t="inlineStr"><is><t>Row2</t></is></c></row>`
      + `<row r="1"><c><v>1</v></c><c><v>2</v></c></row>`
      + `</sheetData>`
      + `<mergeCells><mergeCell ref="A2:A3"/></mergeCells>`
      + `</worksheet>`;

    const wb = readXlsxWorkbook(buildWorkbook([{ name: 'Unordered', xml: sheetXml }]), { mergeMode: 'repeat-master' });
    expect(wb.rows.map((r) => ({ rowNumber: r.rowNumber, cells: r.cells.map((c) => c.value) }))).toEqual([
      { rowNumber: 1, cells: ['1', '2'] },
      { rowNumber: 2, cells: ['Row2'] },
      { rowNumber: 3, cells: ['Row2'] },
      { rowNumber: 4, cells: ['10', '20', '30'] },
    ]);

    const hugeDimXml =
      `<worksheet><dimension ref="A1:XFD1048576"/>`
      + `<sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`;
    const hugeDimWb = readXlsxWorkbook(buildWorkbook([{ name: 'Dim', xml: hugeDimXml }]));
    expect(hugeDimWb.rows).toHaveLength(1);
    expect(hugeDimWb.rows[0]?.cells[0]?.value).toBe('7');

    // Overly long inspected attribute is refused cleanly.
    const longInspected = 'x'.repeat(20_000);
    const badAttr = buildWorkbook([
      { name: 'BadAttr', xml: `<worksheet><sheetData><row r="1"><c r="${longInspected}"><v>1</v></c></row></sheetData></worksheet>` },
    ]);
    try {
      readXlsxWorkbook(badAttr);
      expect.unreachable('expected attribute length refusal');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'text' });
    }
  });

  it('supports producer quirks: ISO date t="d", quoted > in formatCode, currency formats, rel prefixes, BOM, CDATA, and chartsheet filtering', () => {
    const styles =
      `\uFEFF<?xml version="1.0" encoding="UTF-8"?>`
      + `<x:styleSheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<x:numFmts count="4">`
      + `<x:numFmt numFmtId="164" formatCode="[>100]0.00;[Red]-0.00"/>`
      + `<x:numFmt numFmtId="165" formatCode="0.00 USD"/>`
      + `<x:numFmt numFmtId="166" formatCode="#,##0.00_m"/>`
      + `<x:numFmt numFmtId="167" formatCode="dd.mm.yyyy hh:mm:ss.000"/>`
      + `</x:numFmts>`
      + `<x:cellXfs count="5">`
      + `<x:xf numFmtId="0"/>`
      + `<x:xf numFmtId="164"/>`
      + `<x:xf numFmtId="165"/>`
      + `<x:xf numFmtId="166"/>`
      + `<x:xf numFmtId="167"/>`
      + `</x:cellXfs>`
      + `</x:styleSheet>`;

    const sheetXml =
      `\uFEFF<?xml version="1.0" encoding="UTF-8"?>`
      + `<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>`
      + `<x:row r="1">`
      + `<x:c r="a1" t="d"><x:v>2025-03-14</x:v></x:c>`
      + `<x:c r="B1" s="1"><x:v>150.5</x:v></x:c>`
      + `<x:c r="C1" s="2"><x:v>1200</x:v></x:c>`
      + `<x:c r="D1" s="3"><x:v>45</x:v></x:c>`
      + `<x:c r="E1" s="4"><x:v>45658.5</x:v></x:c>`
      + `<x:c r="F1" t="inlineStr"><x:is><x:t><![CDATA[A < B & C]]></x:t></x:is></x:c>`
      + `</x:row>`
      + `</x:sheetData></x:worksheet>`;

    const bytes = zipSync({
      '_rels/.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/xl/workbook2.xml"/>'
        + '</Relationships>',
      ),
      'xl/workbook2.xml': enc(
        '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        + 'xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + '<x:sheets>'
        + '<x:sheet name="Chart1" sheetId="1" rel:id="rIdChart"/>'
        + '<x:sheet name="Data" sheetId="2" rel:id="rIdSheet"/>'
        + '</x:sheets></x:workbook>',
      ),
      'xl/_rels/workbook2.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="/xl/chartsheets/sheet1.xml"/>'
        + '<Relationship Id="rIdSheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../xl/worksheets/sheet1.xml"/>'
        + '<Relationship Id="rIdStyle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="/xl/customStyles.xml"/>'
        + '</Relationships>',
      ),
      'xl/chartsheets/sheet1.xml': enc('<chartsheet/>'),
      'xl/worksheets/sheet1.xml': enc(sheetXml),
      'xl/customStyles.xml': enc(styles),
    });

    const { sheets } = readXlsxWorkbook(bytes);
    expect(sheets).toEqual([{ name: 'Data', index: 0, state: 'visible' }]);

    const wb = readXlsxWorkbook(bytes);
    const cells = wb.rows[0]!.cells;
    expect(cells[0]).toMatchObject({ value: '2025-03-14', kind: 'date' });
    expect(cells[1]).toMatchObject({ value: '150.5', kind: 'number', rawNumber: 150.5, numFmt: '[>100]0.00;[Red]-0.00' });
    expect(cells[2]).toMatchObject({ value: '1200', kind: 'number', rawNumber: 1200, numFmt: '0.00 USD' });
    expect(cells[3]).toMatchObject({ value: '45', kind: 'number', rawNumber: 45, numFmt: '#,##0.00_m' });
    expect(cells[4]).toMatchObject({ value: '2025-01-01T12:00:00Z', kind: 'date' });
    expect(cells[5]).toMatchObject({ value: 'A < B & C', kind: 'string' });
  });

  it('refuses invalid archives, XML declarations, XML 1.1, unclosed tags, empty workbooks, and exceeded limits', () => {
    expect(() => readXlsxWorkbook(enc('not a zip file'))).toThrow(XlsxReadError);

    const noSheets = buildWorkbook([]);
    try {
      readXlsxWorkbook(noSheets);
      expect.unreachable('expected EMPTY_SHEET');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('EMPTY_SHEET');
      expect((err as XlsxReadError).details).toEqual({ sheets: [] });
    }

    const withDoctype = buildWorkbook([
      { name: 'S', xml: '<!DOCTYPE worksheet><worksheet><sheetData/></worksheet>' },
    ]);
    expect(() => readXlsxWorkbook(withDoctype)).toThrow(/Disallowed XML declaration/);

    const xml11 = buildWorkbook([
      { name: 'S', xml: '<?xml version="1.1"?><worksheet><sheetData/></worksheet>' },
    ]);
    expect(() => readXlsxWorkbook(xml11)).toThrow(/Unsupported XML version/);

    const unclosed = buildWorkbook([
      { name: 'S', xml: '<worksheet><sheetData><row r="1"><c r="A1"><v>1</row></sheetData></worksheet>' },
    ]);
    expect(() => readXlsxWorkbook(unclosed)).toThrow(XlsxReadError);

    const manyMerges = buildWorkbook([
      {
        name: 'S',
        xml: '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>'
          + '<mergeCells><mergeCell ref="A1:Z10"/></mergeCells></worksheet>',
      },
    ]);
    try {
      readXlsxWorkbook(manyMerges, { limits: { maxMergedCells: 10 } });
      expect.unreachable('expected merge cell limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'merged-cells', limit: 10 });
    }

    const tiny = buildWorkbook([
      {
        name: 'S',
        xml: '<worksheet><sheetData>'
          + '<row r="1"><c r="A1" t="inlineStr"><is><t>H1</t></is></c><c r="B1" t="inlineStr"><is><t>H2</t></is></c></row>'
          + '<row r="2"><c r="A2" t="inlineStr"><is><t>V1</t></is></c><c r="B2" t="inlineStr"><is><t>V2</t></is></c></row>'
          + '</sheetData></worksheet>',
      },
    ]);
    try {
      readXlsxWorkbook(tiny, { limits: { maxRows: 1 } });
      expect.unreachable('expected row limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'rows', limit: 1 });
    }

    try {
      selectXlsxHeaderRow(readXlsxWorkbook(tiny), { headerRow: 0 });
      expect.unreachable('expected INVALID_HEADER_ROW');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('INVALID_HEADER_ROW');
    }
  });

  it('reads a 1,500-row worksheet accurately', () => {
    const rowXml: string[] = [
      '<row r="1"><c r="A1" t="inlineStr"><is><t>GlobalId</t></is></c><c r="B1" t="inlineStr"><is><t>Name</t></is></c><c r="C1" t="inlineStr"><is><t>Length</t></is></c></row>',
    ];
    for (let i = 1; i <= 1500; i++) {
      const r = i + 1;
      rowXml.push(
        `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>GID_${i}</t></is></c><c r="B${r}" t="inlineStr"><is><t>Wall-${i}</t></is></c><c r="C${r}"><v>${(i * 0.25).toFixed(2)}</v></c></row>`,
      );
    }
    const bytes = buildWorkbook([{ name: 'Bulk', xml: `<worksheet><sheetData>${rowXml.join('')}</sheetData></worksheet>` }]);
    const wb = readXlsxWorkbook(bytes);
    expect(wb.rows).toHaveLength(1501);
    expect(wb.rows[1]?.cells.map((c) => c.value)).toEqual(['GID_1', 'Wall-1', '0.25']);
    expect(wb.rows[1500]?.cells.map((c) => c.value)).toEqual(['GID_1500', 'Wall-1500', '375.00']);
  });

  it('emits structured limitKind details, preserves cached empty-string formulas, and deduplicates overflow col<N> headers', () => {
    const formulaXml =
      '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>col2</t></is></c></row>'
      + '<row r="2"><c r="A2" t="str"><f>""</f><v></v></c><c r="B2" t="str"><f>A1</f></c></row>'
      + '</sheetData></worksheet>';
    const sheet = readXlsxWorkbook(buildWorkbook([{ name: 'Formulas', xml: formulaXml }]));
    expect(sheet.rows[1]?.cells[0]?.kind).toBe('formula');
    expect(sheet.rows[1]?.cells[0]?.value).toBe('');
    expect(sheet.rows[1]?.cells[1]?.kind).toBe('formula-uncached');

    const sel = selectXlsxHeaderRow(sheet);
    expect(sel.headers).toEqual(['col2', 'col2_2']);

    try {
      readXlsxWorkbook(buildWorkbook([{ name: 'Wide', xml: '<worksheet><sheetData><row r="1"><c r="Z1"><v>1</v></c></row></sheetData></worksheet>' }]), {
        limits: { maxColumns: 5 },
      });
      expect.unreachable('expected column limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(XlsxReadError);
      expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
      expect((err as XlsxReadError).details).toMatchObject({ limitKind: 'columns', limit: 5 });
    }
  });

  it('preserves leading whitespace and decodes XML special entities in inline strings', () => {
    const bytes = buildWorkbook([
      {
        name: 'Text',
        xml: '<worksheet><sheetData>'
          + '<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">  Indented &amp; &quot;Quoted&quot; &lt;A&gt;</t></is></c></row>'
          + '</sheetData></worksheet>',
      },
    ]);
    const wb = readXlsxWorkbook(bytes);
    expect(wb.rows[0]?.cells[0]).toMatchObject({
      value: '  Indented & "Quoted" <A>',
      kind: 'string',
      indent: 0,
    });
  });

  it('enforces maxCompressedBytes, maxCells, and maxColumns limits with XLSX_LIMIT_EXCEEDED', () => {
    const bytes = buildWorkbook([
      {
        name: 'Grid',
        xml: '<worksheet><sheetData>'
          + '<row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1" t="inlineStr"><is><t>B</t></is></c><c r="C1" t="inlineStr"><is><t>C</t></is></c></row>'
          + '<row r="2"><c r="A2"><v>1</v></c><c r="B2"><v>2</v></c><c r="C2"><v>3</v></c></row>'
          + '</sheetData></worksheet>',
      },
    ]);

    for (const [limits, expectedKind] of [
      [{ maxCompressedBytes: 10 }, 'bytes'],
      [{ maxCells: 3 }, 'cells'],
      [{ maxColumns: 2 }, 'columns'],
    ] as const) {
      try {
        readXlsxWorkbook(bytes, { limits });
        expect.unreachable(`expected XLSX_LIMIT_EXCEEDED for ${JSON.stringify(limits)}`);
      } catch (err) {
        expect(err).toBeInstanceOf(XlsxReadError);
        expect((err as XlsxReadError).code).toBe('XLSX_LIMIT_EXCEEDED');
        expect((err as XlsxReadError).details).toMatchObject({ limitKind: expectedKind });
      }
    }
  });

  it('ignores <dxf><numFmt> inside <dxfs> so General cells are not polluted into dates', () => {
    const styles =
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<cellXfs count="1"><xf numFmtId="0"/></cellXfs>`
      + `<dxfs count="1"><dxf><numFmt numFmtId="0" formatCode="yyyy-mm-dd"/></dxf></dxfs>`
      + `</styleSheet>`;
    const sheetXml = `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>42</v></c></row></sheetData></worksheet>`;
    const wb = readXlsxWorkbook(buildWorkbook([{ name: 'S', xml: sheetXml }], { 'xl/styles.xml': styles }));
    expect(wb.rows[0]?.cells[0]).toMatchObject({ value: '42', kind: 'number', rawNumber: 42 });
  });

  it('keeps XML entity decoding separate from OOXML ST_Xstring _xHHHH_ escapes and decodes CDATA escapes', () => {
    const sheetXml =
      `<worksheet><sheetData><row r="1">`
      + `<c r="A1" t="inlineStr"><is><t>&#95;x000A_</t></is></c>`
      + `<c r="B1" t="inlineStr"><is><t>_x005F_x005F_x000A_</t></is></c>`
      + `<c r="C1" t="inlineStr"><is><t><![CDATA[line1_x000A_line2]]></t></is></c>`
      + `<c r="D1" t="inlineStr"><is><t>&#95;x000A;</t></is></c>`
      + `</row></sheetData></worksheet>`;
    const bytes = zipSync({
      'xl/workbook.xml': enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + '<sheets><sheet name="Escapes" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet_x0031_.xml"/>'
        + '</Relationships>',
      ),
      'xl/worksheets/sheet_x0031_.xml': enc(sheetXml),
    });

    const wb = readXlsxWorkbook(bytes);
    const cells = wb.rows[0]!.cells;
    expect(cells[0]?.value).toBe('_x000A_');
    expect(cells[1]?.value).toBe('_x005F\n');
    expect(cells[2]?.value).toBe('line1\nline2');
    expect(cells[3]?.value).toBe('_x000A;');
  });

  it('decodes _xHHHH_ escapes once each from left to right, in every string cell type', () => {
    const cases: Array<[stored: string, expected: string]> = [
      ['_x005F_x0041_x005F_x0042_', '_x0041_x0042_'],
      ['_x005F_x005F_x000A_', '_x005F\n'],
      ['_x005F_x005F_x005F_x0041_', '_x005F_x0041_'],
      ['_x005F_x0041__x005F_x0042_', '_x0041__x0042_'],
      ['_x0041_x0042_', 'Ax0042_'],
      ['_x0041__x0042_', 'AB'],
    ];
    const sst = `<sst>${cases.map(([stored]) => `<si><t>${stored}</t></si>`).join('')}</sst>`;
    const rows = cases.map(([stored], i) =>
      `<row r="${i + 1}">`
      + `<c r="A${i + 1}" t="s"><v>${i}</v></c>`
      + `<c r="B${i + 1}" t="inlineStr"><is><t>${stored}</t></is></c>`
      + `<c r="C${i + 1}" t="str"><v>${stored}</v></c>`
      + `<c r="D${i + 1}" t="inlineStr"><is><t><![CDATA[${stored}]]></t></is></c>`
      + `</row>`).join('');
    const wb = readXlsxWorkbook(buildWorkbook(
      [{ name: 'S', xml: `<worksheet><sheetData>${rows}</sheetData></worksheet>` }],
      { 'xl/sharedStrings.xml': sst },
    ));
    expect(wb.rows.map((r) => r.cells.map((c) => c.value)))
      .toEqual(cases.map(([, expected]) => [expected, expected, expected, expected]));
    expect(wb.warnings).toEqual([]);
  });

  it('keeps _xHHHH_ text that names no character, and warns only for the cells that use it', () => {
    const sst = '<sst><si><t>cable_xDEAD_beef</t></si><si><t>a_x0000_b</t></si><si><t>plain</t></si></sst>';
    const bytes = buildWorkbook([
      {
        name: 'Used',
        xml: '<worksheet><sheetData>'
          + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
          + '<row r="2"><c r="A2" t="inlineStr"><is><t>_xD800_</t></is></c><c r="B2" t="str"><f>A1</f><v>_x0000_</v></c>'
          + '<c r="C2" t="inlineStr"><is><t><![CDATA[_xDFFF_]]></t></is></c></row>'
          + '</sheetData></worksheet>',
      },
      { name: 'Unused', xml: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>' },
    ], { 'xl/sharedStrings.xml': sst });

    const used = readXlsxWorkbook(bytes, { sheet: 'Used' });
    expect(used.rows.map((r) => r.cells.map((c) => c.value))).toEqual([
      ['cable_xDEAD_beef', 'a_x0000_b', 'plain'],
      ['_xD800_', '_x0000_', '_xDFFF_'],
    ]);
    expect(used.warnings).toEqual([
      'Row 1, column 1: "_xDEAD_" is not a valid character escape and was kept as text',
      'Row 1, column 2: "_x0000_" is not a valid character escape and was kept as text',
      'Row 2, column 1: "_xD800_" is not a valid character escape and was kept as text',
      'Row 2, column 2: "_x0000_" is not a valid character escape and was kept as text',
      'Row 2, column 3: "_xDFFF_" is not a valid character escape and was kept as text',
    ]);

    const unused = readXlsxWorkbook(bytes, { sheet: 'Unused' });
    expect(unused.rows[0]?.cells[0]?.value).toBe('plain');
    expect(unused.warnings).toEqual([]);
  });

  it('keeps fractions of a second in times, elapsed times, and dates', () => {
    const styles = '<styleSheet><cellXfs count="3"><xf numFmtId="47"/><xf numFmtId="46"/><xf numFmtId="22"/></cellXfs></styleSheet>';
    const quarterSecond = 0.25 / 86_400;
    const values: Array<[style: number, serial: number, expected: string]> = [
      [0, 0.5 + quarterSecond, '12:00:00.250'],
      [1, 1.5 + quarterSecond, '36:00:00.250'],
      [1, -(0.5 + quarterSecond), '-12:00:00.250'],
      [2, 45_000.5 + quarterSecond, '2023-03-15T12:00:00.250Z'],
      [0, 1 - 1e-10, '00:00:00'],
    ];
    const cells = values.map(([style, serial]) => `<c s="${style}"><v>${serial}</v></c>`).join('');
    const wb = readXlsxWorkbook(buildWorkbook(
      [{ name: 'S', xml: `<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>` }],
      { 'xl/styles.xml': styles },
    ));
    expect(wb.rows[0]?.cells.map((c) => c.value)).toEqual(values.map(([, , expected]) => expected));
  });

  it('formats time-only styles without bogus epoch dates, handles 1900 serial 60 vs 60.5 monotonically, and rejects General/@ non-date formats', () => {
    const styles =
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<numFmts count="2">`
      + `<numFmt numFmtId="164" formatCode="General\\ m"/>`
      + `<numFmt numFmtId="165" formatCode="@ m"/>`
      + `</numFmts>`
      + `<cellXfs count="7">`
      + `<xf numFmtId="0"/>`
      + `<xf numFmtId="20"/>`
      + `<xf numFmtId="21"/>`
      + `<xf numFmtId="46"/>`
      + `<xf numFmtId="14"/>`
      + `<xf numFmtId="164"/>`
      + `<xf numFmtId="165"/>`
      + `</cellXfs>`
      + `</styleSheet>`;
    const sheetXml =
      `<worksheet><sheetData><row r="1">`
      + `<c r="A1" s="1"><v>0.5</v></c>`
      + `<c r="B1" s="1"><v>0</v></c>`
      + `<c r="C1" s="3"><v>1.5</v></c>`
      + `<c r="D1" s="4"><v>60</v></c>`
      + `<c r="E1" s="4"><v>60.5</v></c>`
      + `<c r="F1" s="5"><v>42</v></c>`
      + `<c r="G1" s="6"><v>42</v></c>`
      + `</row></sheetData></worksheet>`;

    const wb = readXlsxWorkbook(buildWorkbook([{ name: 'Times', xml: sheetXml }], { 'xl/styles.xml': styles }));
    const cells = wb.rows[0]!.cells;
    expect(cells[0]).toMatchObject({ value: '12:00:00', kind: 'date' });
    expect(cells[1]).toMatchObject({ value: '00:00:00', kind: 'date' });
    expect(cells[2]).toMatchObject({ value: '36:00:00', kind: 'date' });
    expect(cells[3]).toMatchObject({ value: '1900-03-01', kind: 'date' });
    expect(cells[4]).toMatchObject({ value: '1900-03-01T12:00:00Z', kind: 'date' });
    expect(wb.warnings).toEqual([4, 5].map((col) =>
      `Row 1, column ${col}: 29 February 1900 does not exist and was read as 1 March 1900`));
    expect(cells[5]).toMatchObject({ value: '42', kind: 'number', rawNumber: 42 });
    expect(cells[6]).toMatchObject({ value: '42', kind: 'number', rawNumber: 42 });

    // Time-only in 1904 mode also avoids fabricating a 1904-01-01 calendar date.
    const wb1904 = readXlsxWorkbook(
      buildWorkbook(
        [{ name: 'T1904', xml: '<worksheet><sheetData><row r="1"><c r="A1" s="2"><v>0.5</v></c></row></sheetData></worksheet>' }],
        { 'xl/styles.xml': styles },
        { date1904: true },
      ),
    );
    expect(wb1904.rows[0]?.cells[0]).toMatchObject({ value: '12:00:00', kind: 'date' });
  });

  it('classifies uncached formulas with <v/> consistently as formula-uncached with numFmt and warnings', () => {
    const styles =
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="2"/></cellXfs></styleSheet>`;
    const sheetXml =
      `<worksheet><sheetData><row r="1">`
      + `<c r="A1" s="1"><f>SUM(B1:B5)</f><v/></c>`
      + `<c r="B1" t="s" s="1"><f>A2</f><v/></c>`
      + `<c r="C1" t="str"><f>A2</f></c>`
      + `<c r="D1" t="b"><f>A2</f></c>`
      + `<c r="E1" t="d"><f>A2</f></c>`
      + `</row></sheetData></worksheet>`;
    const wb = readXlsxWorkbook(buildWorkbook([{ name: 'F', xml: sheetXml }], { 'xl/styles.xml': styles }));
    const cells = wb.rows[0]!.cells;
    expect(cells[0]).toMatchObject({ value: '', kind: 'formula-uncached', numFmt: '0.00' });
    expect(cells[1]).toMatchObject({ value: '', kind: 'formula-uncached', numFmt: '0.00' });
    expect(cells[2]).toMatchObject({ value: '', kind: 'formula-uncached' });
    expect(cells[3]).toMatchObject({ value: '', kind: 'formula-uncached' });
    expect(cells[4]).toMatchObject({ value: '', kind: 'formula-uncached' });
    expect(wb.warnings).toHaveLength(5);
  });

  it('detects IFClite list-export banner row 4 even when read under mergeMode repeat-master', () => {
    const sheetXml =
      `<worksheet><sheetData>`
      + `<row r="1"><c r="A1" t="inlineStr"><is><t>Wall Schedule</t></is></c></row>`
      + `<row r="2"><c r="A2" t="inlineStr"><is><t>Exported 2026-12-22 · 1 item</t></is></c></row>`
      + `<row r="4"><c r="A4" t="inlineStr"><is><t>GlobalId</t></is></c><c r="B4" t="inlineStr"><is><t>Name</t></is></c><c r="C4" t="inlineStr"><is><t>Type</t></is></c><c r="D4" t="inlineStr"><is><t>Length</t></is></c></row>`
      + `<row r="5"><c r="A5" t="inlineStr"><is><t>G1</t></is></c><c r="B5" t="inlineStr"><is><t>Wall-1</t></is></c><c r="C5" t="inlineStr"><is><t>IfcWall</t></is></c><c r="D5"><v>5</v></c></row>`
      + `</sheetData>`
      + `<mergeCells count="2"><mergeCell ref="A1:D1"/><mergeCell ref="A2:D2"/></mergeCells>`
      + `</worksheet>`;
    const sheet = readXlsxWorkbook(buildWorkbook([{ name: 'List', xml: sheetXml }]), { mergeMode: 'repeat-master' });
    const sel = selectXlsxHeaderRow(sheet);
    expect(sel.headerRowNumber).toBe(4);
    expect(sel.listBannerSkipped).toBe(true);
    expect(sel.headers).toEqual(['GlobalId', 'Name', 'Type', 'Length']);
    expect(sel.dataRows).toHaveLength(1);
  });

  it('rejects 0-byte deflate streams, mismatched ZIP sizes/CRC-32, and case-duplicate OPC entries', () => {
    // 1. Case-duplicate OPC entries (xl/workbook.xml vs xl/Workbook.xml).
    const caseDup = zipSync({
      'xl/workbook.xml': enc('<workbook/>'),
      'xl/Workbook.xml': enc('<workbook/>'),
    });
    expect(() => readXlsxWorkbook(caseDup)).toThrow(/duplicate entry/);

    // 2. Bit-flipped payload fails CRC-32 verification.
    const validStored = zipSync(
      {
        'xl/workbook.xml': enc(
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          + '<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
        ),
        'xl/_rels/workbook.xml.rels': enc(
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
          + '</Relationships>',
        ),
        'xl/worksheets/sheet1.xml': enc('<worksheet><sheetData><row r="1"><c r="A1"><v>12345</v></c></row></sheetData></worksheet>'),
      },
      { level: 0 },
    );
    const flipped = new Uint8Array(validStored);
    const marker = enc('12345');
    for (let i = 0; i <= flipped.length - marker.length; i++) {
      if (marker.every((b, k) => flipped[i + k] === b)) {
        flipped[i] = flipped[i]! ^ 0x01;
        break;
      }
    }
    expect(() => readXlsxWorkbook(flipped)).toThrow(/CRC-32/);

    // 3. Stored entry with mismatched uncompressedSize in central directory.
    const badSize = new Uint8Array(validStored);
    const cdOffset = new DataView(badSize.buffer).getUint32(badSize.length - 6, true);
    new DataView(badSize.buffer).setUint32(cdOffset + 24, 999, true);
    expect(() => readXlsxWorkbook(badSize)).toThrow(/mismatched sizes/);

    // 4. 0-byte DEFLATE stream (method = 8, compressedSize = 0) on xl/workbook.xml.
    const emptyDeflate = zipSync(
      {
        'xl/workbook.xml': new Uint8Array(0),
        'xl/_rels/workbook.xml.rels': enc('<Relationships/>'),
      },
      { level: 0 },
    );
    const patchedDeflate = new Uint8Array(emptyDeflate);
    const dv = new DataView(patchedDeflate.buffer);
    const emptyCd = dv.getUint32(patchedDeflate.length - 6, true);
    dv.setUint16(8, 8, true); // local header method = 8 for first entry (xl/workbook.xml)
    dv.setUint16(emptyCd + 10, 8, true); // central dir method = 8
    expect(() => readXlsxWorkbook(patchedDeflate)).toThrow(/empty compressed stream/);
  });

  it('rejects malformed cell payloads, non-XML worksheets, illegal XML code points, and invalid UTF-8 bytes', () => {
    const badNum = buildWorkbook([{ name: 'S', xml: '<worksheet><sheetData><row r="1"><c r="A1" t="n"><v>abc</v></c></row></sheetData></worksheet>' }]);
    expect(() => readXlsxWorkbook(badNum)).toThrow(/Invalid numeric cell value/);

    const badType = buildWorkbook([{ name: 'S', xml: '<worksheet><sheetData><row r="1"><c r="A1" t="bogus"><v>abc</v></c></row></sheetData></worksheet>' }]);
    expect(() => readXlsxWorkbook(badType)).toThrow(/Unsupported cell type/);

    const badBool = buildWorkbook([{ name: 'S', xml: '<worksheet><sheetData><row r="1"><c r="A1" t="b"><v>2</v></c></row></sheetData></worksheet>' }]);
    expect(() => readXlsxWorkbook(badBool)).toThrow(/Invalid boolean cell value/);

    const nonXmlSheet = buildWorkbook([{ name: 'S', xml: 'not xml' }]);
    expect(() => readXlsxWorkbook(nonXmlSheet)).toThrow(/text outside the root element/);
    expect(() => readXlsxWorkbook(buildWorkbook([{ name: 'S', xml: '<worksheet/>' }]))).toThrow(/<sheetData>/);

    for (const badText of ['&#0;', '&#xD800;']) {
      const badChar = buildWorkbook([
        { name: 'S', xml: `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${badText}</t></is></c></row></sheetData></worksheet>` },
      ]);
      expect(() => readXlsxWorkbook(badChar)).toThrow(/Disallowed XML character reference/);
    }

    const badUtf8 = zipSync({
      'xl/workbook.xml': enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + '<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        + '</Relationships>',
      ),
      'xl/worksheets/sheet1.xml': new Uint8Array([0xff, 0xfe, 0x3c, 0x77]),
    });
    expect(() => readXlsxWorkbook(badUtf8)).toThrow(/invalid UTF-8/);
  });
});
