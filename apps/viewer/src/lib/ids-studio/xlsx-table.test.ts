/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reading `.xlsx` and `.csv` requirement sheets safely: bombs, cell values, delimiters and the size cap. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { unzipSync, Zip, ZipDeflate, zipSync } from 'fflate';
import { importStudioFile } from './import';
import { boundedXlsx, cellValueText, xlsxTable } from './xlsx-table';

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

  it('counts what the central directory names, so a zeroed local header hides nothing', async () => {
    const zip = zipSync({ '[Content_Types].xml': new Uint8Array(1), 'xl/worksheets/sheet1.xml': new Uint8Array(40 * 1024 * 1024) });
    // The second local header: zero its compressed and uncompressed sizes, as a forged file would.
    let lfh = -1;
    for (let at = 4, seen = 0; at < zip.length - 4; at++) {
      if (zip[at] === 0x50 && zip[at + 1] === 0x4b && zip[at + 2] === 3 && zip[at + 3] === 4 && ++seen === 1) { lfh = at; break; }
    }
    assert.ok(lfh > 0);
    zip.fill(0, lfh + 18, lfh + 26);
    zip[lfh + 6] &= ~8;
    await assert.rejects(xlsxTable(zip.slice().buffer, 'forged'), /unpacks to more than 32 MB/);
  });

  it('stops inflating at the limit instead of inflating the whole part first', async () => {
    // 200 MB of zeros, deflated a megabyte at a time so building it allocates little.
    const out: Uint8Array[] = [];
    const zip = new Zip((error, chunk) => { if (error) throw error; out.push(chunk); });
    const part = new ZipDeflate('xl/worksheets/sheet1.xml');
    zip.add(part);
    const mb = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 200; i++) part.push(mb);
    part.push(new Uint8Array(0), true);
    zip.end();
    const bomb = new Uint8Array(out.reduce((n, c) => n + c.length, 0));
    out.reduce((n, c) => (bomb.set(c, n), n + c.length), 0);
    const before = process.memoryUsage().rss;
    await assert.rejects(xlsxTable(bomb.buffer, 'bomb'), /unpacks to more than 32 MB/);
    const grown = process.memoryUsage().rss - before;
    assert.ok(grown < 120 * 1024 * 1024, `grew ${Math.round(grown / 1048576)} MB`);
  });

  it('refuses a part named __proto__, and reports a broken deflate stream as a broken zip', async () => {
    // fflate cannot name a part `__proto__`: write `PROTO_XXX` and rename it in the local header and directory.
    const named = zipSync({ PROTO_XXX: new Uint8Array(200_000), 'a.xml': new Uint8Array(1) }, { level: 0 });
    const text = new TextDecoder('latin1').decode(named);
    for (let at = text.indexOf('PROTO_XXX'); at >= 0; at = text.indexOf('PROTO_XXX', at + 1)) named.set(new TextEncoder().encode('__proto__'), at);
    await assert.rejects(boundedXlsx(named), /not a zip it can read/);
    const zip = zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(4096).fill(65) });
    zip[30 + 'xl/worksheets/sheet1.xml'.length] = 0b111; // the first deflate block: final, of the reserved type
    await assert.rejects(boundedXlsx(zip), /not a zip it can read/);
    // A deflated part of no bytes is an empty part, as JSZip reads it.
    const empty = zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(4096).fill(65) });
    const cd = new TextDecoder('latin1').decode(empty).lastIndexOf('PK\x01\x02');
    empty.fill(0, cd + 20, cd + 24);
    assert.deepEqual(unzipSync(await boundedXlsx(empty)), { 'xl/worksheets/sheet1.xml': new Uint8Array(0) });
  });

  it('refuses more than 1000 parts', async () => {
    const parts = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}.xml`, new Uint8Array(1)]));
    await assert.rejects(xlsxTable(zipSync(parts).slice().buffer, 'parts'), /more than 1000 parts/);
  });

  it('refuses a worksheet whose shared strings fill it past the text limit', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Requirements');
    ws.addRow(['Entity', 'Attribute', 'Value']);
    const long = 'x'.repeat(500 * 1024);
    for (let i = 0; i < 20; i++) ws.addRow(['IfcWall', 'Description', long]);
    const bytes = await bytesOf(wb);
    assert.ok(bytes.byteLength < 64 * 1024);
    await assert.rejects(xlsxTable(bytes, 'strings'), /more than 8,000,000 characters/);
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
    // A year past 9999 takes more than ten characters.
    assert.equal(cellValueText(new Date(Date.UTC(10000, 0, 1))), '+010000-01-01');
  });

  it('scores CSV delimiters by the header they find, so a legend comma cannot decide it', async () => {
    const opened = await importStudioFile(new File(['Legend, Entity, x\nEntity;PropertySet;Property\nIfcWall;Pset_WallCommon;FireRating\n'], 'legend.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.deepEqual(opened.doc.ids.specifications[0].requirements.map((r) => r.facet.type), ['property']);
  });

  it('breaks a delimiter tie by the higher header row, before list order', async () => {
    // `,` finds a two-column header on line 2 and `;` one on line 1: `;`, listed later, wins.
    const opened = await importStudioFile(new File(['Entity;Property\nIfcWall;Pset_X.A,Entity,Property\n'], 'tie.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.deepEqual(opened.doc.ids.specifications.map((s) => s.requirements.map((r) => r.facet.type)), [['property']]);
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
