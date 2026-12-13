/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reading `.xlsx` and `.csv` requirement sheets safely: bombs, cell values, delimiters and the size cap. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { zipSync } from 'fflate';
import { importStudioFile } from './import';
import { cellValueText, xlsxTable } from './xlsx-table';

async function bytesOf(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const buf = await wb.xlsx.writeBuffer();
  return buf instanceof ArrayBuffer ? buf : new Uint8Array(buf).buffer;
}

describe('xlsx and csv sheets opened safely (#13369 PR2)', () => {
  it('refuses an xlsx that unpacks past the limit before exceljs reads it', async () => {
    const bomb = zipSync({ '[Content_Types].xml': new Uint8Array(1), 'xl/junk.xml': new Uint8Array(40 * 1024 * 1024) });
    assert.ok(bomb.length < 1024 * 1024);
    await assert.rejects(xlsxTable(bomb.slice().buffer, 'bomb'), /unpacks to more than 32 MB/);
    const opened = await importStudioFile(new File([bomb.slice()], 'bomb.xlsx'));
    assert.equal(opened.ok, false);
  });

  it('keeps a row only as wide as its last cell, and refuses a sheet past the cell limit', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Requirements');
    ws.addRow(['Entity', 'Property']);
    for (let i = 0; i < 4000; i++) ws.addRow(['IfcWall', 'Pset_WallCommon.FireRating']);
    ws.getCell('XFD1').value = 'x';
    const table = await xlsxTable(await bytesOf(wb), 'wide');
    assert.equal(table.rows.length, 4000);
    assert.equal(Math.max(...table.rows.map((r) => r.length)), 2);
    const dense = new ExcelJS.Workbook();
    const sheet = dense.addWorksheet('Requirements');
    for (let r = 1; r <= 200; r++) sheet.getCell(r, 16384).value = 'x';
    await assert.rejects(xlsxTable(await bytesOf(dense), 'dense'), /more than 2,000,000 cells/);
  });

  it('reads formula results, errors, rich text, hyperlinks and dates from the cell value', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Requirements');
    ws.addRow(['Entity', 'Attribute', 'Value']);
    ws.addRow(['IfcWall', 'Error', { formula: '1/0', result: { error: '#DIV/0!' } }]);
    ws.addRow(['IfcWall', 'Rich', { richText: [{ text: 'EI' }, { text: '30' }] }]);
    ws.addRow(['IfcWall', 'Link', { text: 'Pset', hyperlink: 'https://example.org' }]);
    ws.addRow(['IfcWall', 'Date', new Date(Number.NaN)]);
    const table = await xlsxTable(await bytesOf(wb), 'values');
    assert.deepEqual(table.rows.map((r) => r[2] ?? ''), ['', 'EI30', 'Pset', '']);
    // exceljs writes no falsy formula result, so these are read from the value Excel's file gives.
    assert.equal(cellValueText({ formula: '1-1', result: 0 }), '0');
    assert.equal(cellValueText({ formula: '1=2', result: false }), 'false');
    assert.equal(cellValueText({ sharedFormula: 'B2', result: 'EI60' }), 'EI60');
    assert.equal(cellValueText({ text: { richText: [{ text: 'a' }, { text: 'b' }] }, hyperlink: 'https://x' }), 'ab');
    assert.equal(cellValueText(null), '');
  });

  it('scores CSV delimiters by the header they find, so a legend comma cannot decide it', async () => {
    const opened = await importStudioFile(new File(['Legend, Entity, x\nEntity;PropertySet;Property\nIfcWall;Pset_WallCommon;FireRating\n'], 'legend.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.deepEqual(opened.doc.ids.specifications[0].requirements.map((r) => r.facet.type), ['property']);
  });

  it('refuses a csv or xlsx over 1 MB before reading it', async () => {
    for (const name of ['big.csv', 'big.xlsx']) {
      const file = new File(['x'], name);
      Object.defineProperty(file, 'size', { value: 2 << 20 });
      Object.defineProperty(file, 'arrayBuffer', { value: () => assert.fail('read') });
      assert.deepEqual(await importStudioFile(file), { ok: false, error: 'input: larger than 1 MB; an import reads at most that' });
    }
  });
});
