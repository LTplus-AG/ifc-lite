/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reading `.xlsx` and `.csv` requirement sheets safely: bombs, cell values, delimiters and the size cap. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { deflateSync, Inflate, unzipSync, Zip, ZipDeflate, zipSync, type Zippable } from 'fflate';
import { importStudioFile } from './import';
import { boundedXlsx, cellValueText, inflateBounded, MAX_XLSX_CELLS, MAX_XLSX_FORMATS, MAX_XLSX_MERGED_CELLS, xlsxTable } from './xlsx-table';

/** The smallest part the bound keeps and reads back: an empty relationships list. */
const REL = new TextEncoder().encode('<Relationships/>');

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

  it('refuses a part whose local header names it otherwise than the directory, as JSZip reads the local name', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Requirements').addRow(['Entity']);
    wb.addWorksheet('Other').addRow(['x']);
    const parts = unzipSync(new Uint8Array(await bytesOf(wb)));
    // A second copy of sheet2 under a name of sheet1's length, so either header can be renamed to the other.
    const zip = zipSync({ ...parts, 'xl/worksheets/junk01.xml': parts['xl/worksheets/sheet2.xml'] });
    const latin = new TextDecoder('latin1').decode(zip);
    const name = 'xl/worksheets/sheet1.xml';
    const junk = 'xl/worksheets/junk01.xml';
    assert.equal(name.length, junk.length);
    // The first copy of a name is in its local header, the last in the directory.
    const cases = [
      ['cd sheet1, lfh junk', latin.indexOf(name), junk],
      ['cd junk, lfh sheet1', latin.indexOf(junk), name],
      ['junk part: cd sheet1, lfh junk', latin.lastIndexOf(junk), name],
    ] as const;
    for (const [label, at, text] of cases) {
      const forged = zip.slice();
      forged.set(new TextEncoder().encode(text), at);
      await assert.rejects(xlsxTable(forged.buffer, label), /not a zip it can read/, label);
    }
    // A local name of another length is refused too (stored, so the shifted data still reads as some part).
    const stored = zipSync(parts, { level: 0 });
    const short = stored.slice();
    // The part's own local header (signature, 26 bytes, then its name), not the name quoted in another part's text.
    const plain = new TextDecoder('latin1').decode(stored);
    let lfh = -1;
    for (let at = plain.indexOf(name); at >= 0 && lfh < 0; at = plain.indexOf(name, at + 1)) if (plain.startsWith('PK\x03\x04', at - 30)) lfh = at - 30;
    assert.ok(lfh >= 0);
    short[lfh + 26] -= 1;
    await assert.rejects(boundedXlsx(short), /not a zip it can read/);
    assert.equal((await xlsxTable(zip.slice().buffer, 'same')).headers[0], 'Entity');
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

  it('drops a part named __proto__, and reports a broken deflate stream as a broken zip', async () => {
    // fflate cannot name a part `__proto__`: write `PROTO_XXX` and rename it in the local header and directory.
    const named = zipSync({ PROTO_XXX: new Uint8Array(200_000), '_rels/.rels': REL }, { level: 0 });
    const text = new TextDecoder('latin1').decode(named);
    for (let at = text.indexOf('PROTO_XXX'); at >= 0; at = text.indexOf('PROTO_XXX', at + 1)) named.set(new TextEncoder().encode('__proto__'), at);
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(named))), ['_rels/.rels']);
    const zip = zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(4096).fill(65) });
    zip[30 + 'xl/worksheets/sheet1.xml'.length] = 0b111; // the first deflate block: final, of the reserved type
    await assert.rejects(boundedXlsx(zip), /not a zip it can read/);
    // A deflated part of no bytes is an empty part, as JSZip reads it.
    assert.deepEqual(inflateBounded(Inflate, new Uint8Array(0), 100), new Uint8Array(0));
    const empty = zipSync({ 'xl/sharedStrings.xml': new Uint8Array(4096).fill(65) });
    const cd = new TextDecoder('latin1').decode(empty).lastIndexOf('PK\x01\x02');
    empty.fill(0, cd + 20, cd + 24);
    assert.deepEqual({ ...unzipSync(await boundedXlsx(empty)) }, { 'xl/sharedStrings.xml': new Uint8Array(0) });
  });

  it('feeds the inflater no slice past the budget', () => {
    let pushes = 0;
    class Counted extends Inflate {
      override push(chunk: Uint8Array, final?: boolean): void { pushes++; super.push(chunk, final); }
    }
    // Zeros: several slices, the first already past the budget.
    const data = deflateSync(new Uint8Array(16 * 1024 * 1024));
    assert.ok(data.length > 3 * 4096);
    assert.throws(() => inflateBounded(Counted, data, 1000), /unpacks to more than/);
    assert.equal(pushes, 1);
  });

  it('reads the directory only as the zip lays it out: end record, record bounds, zip64 and encryption', async () => {
    const zip = (): Uint8Array => zipSync({ '_rels/.rels': REL }, { level: 0 });
    const eocd = (z: Uint8Array): number => new TextDecoder('latin1').decode(z).lastIndexOf('PK\x05\x06');
    const cd = (z: Uint8Array): number => new TextDecoder('latin1').decode(z).lastIndexOf('PK\x01\x02');
    const set16 = (z: Uint8Array, at: number, v: number): void => { z[at] = v & 0xff; z[at + 1] = v >> 8; };
    // A comment holding the end signature itself: the real record is the one whose comment ends the file.
    const plain = zip();
    const commented = new Uint8Array(plain.length + 22);
    commented.set(plain);
    commented.set([0x50, 0x4b, 5, 6], plain.length);
    commented[plain.length + 20] = 9; // its own comment length, which does not reach the end
    set16(commented, eocd(plain) + 20, 22);
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(commented))), ['_rels/.rels']);
    const forged: Array<(z: Uint8Array) => void> = [
      (z) => set16(z, cd(z) + 28, 200), // a name running into the end record
      (z) => z.fill(0xff, eocd(z) + 12, eocd(z) + 16), // a zip64 directory size
      (z) => set16(z, eocd(z) + 10, 0xffff), // a zip64 entry count
      (z) => { z[cd(z) + 8] |= 1; }, // encrypted, by the directory
      (z) => { z[6] |= 1; }, // encrypted, by the local header
    ];
    // An end record counting fewer records than its directory holds.
    const two = (): Uint8Array => zipSync({ '_rels/.rels': REL, 'xl/_rels/workbook.xml.rels': REL });
    const fewer = two();
    set16(fewer, eocd(fewer) + 10, 1);
    await assert.rejects(boundedXlsx(fewer), /not a zip it can read/);
    // A record with a zip64 mark after the real one is passed over, as any other signature there.
    const plain2 = zip();
    const record = plain2.slice(eocd(plain2), eocd(plain2) + 22);
    record.fill(0xff, 16, 20);
    const shadowed = new Uint8Array(plain2.length + 22);
    shadowed.set(plain2);
    shadowed.set(record, plain2.length);
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(shadowed))), ['_rels/.rels']);
    // Disk numbers are not read but for all ones, the zip64 mark, which no record read may carry.
    const disk = two();
    for (const field of [4, 6, 8]) set16(disk, eocd(disk) + field, 3);
    assert.equal(Object.keys(unzipSync(await boundedXlsx(disk))).length, 2);
    for (const field of [4, 6, 8]) {
      const marked = two();
      set16(marked, eocd(marked) + field, 0xffff);
      await assert.rejects(boundedXlsx(marked), /not a zip it can read/, `field ${field}`);
    }
    for (const forge of forged) {
      const z = zip();
      forge(z);
      await assert.rejects(boundedXlsx(z), /not a zip it can read/, forge.toString());
    }
  });

  it('gives exceljs only cells and merges: ranges it would expand on load are dropped or bounded', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Requirements');
    ws.addRow(['Entity', 'Property']);
    ws.addRow(['IfcWall', 'Pset_WallCommon.FireRating']);
    ws.mergeCells('C1:D1');
    ws.getCell('B2').dataValidation = { type: 'list', allowBlank: true, formulae: ['"a,b"'] };
    wb.definedNames.add('Requirements!$A$1:$B$2', 'Area');
    const parts = unzipSync(new Uint8Array(await bytesOf(wb)));
    const xml = (name: string): string => new TextDecoder().decode(parts[name]);
    const edit = (name: string, from: string | RegExp, to: string): void => {
      assert.match(xml(name), from instanceof RegExp ? from : new RegExp(from.replace(/[$[\]]/g, '\\$&')));
      parts[name] = new TextEncoder().encode(xml(name).replace(from, to));
    };
    // Each of these, left in, makes exceljs build one object per cell of a sheet-wide range.
    edit('xl/worksheets/sheet1.xml', /sqref="B2"/, 'sqref="A1:XFD1048576"');
    edit('xl/worksheets/sheet1.xml', '<sheetData', '<cols><col min="1" max="100000000" width="9" customWidth="1"/></cols><sheetData');
    edit('xl/workbook.xml', 'Requirements!$A$1:$B$2', 'Requirements!$A$1:$XFD$1048576');
    // exceljs matches part names anywhere in the path: a copy under another folder is dropped, not read.
    parts['junk/xl/worksheets/sheet1.xml'] = parts['xl/worksheets/sheet1.xml'];
    const bounded = unzipSync(await boundedXlsx(zipSync(parts)));
    assert.deepEqual(Object.keys(bounded).sort(), ['_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    const sheet = new TextDecoder().decode(bounded['xl/worksheets/sheet1.xml']);
    assert.ok(!/dataValidation|<cols/.test(sheet) && sheet.includes('ref="C1:D1"'));
    assert.ok(!new TextDecoder().decode(bounded['xl/workbook.xml']).includes('definedName'));
    const table = await xlsxTable(zipSync(parts).slice().buffer, 'expanded');
    assert.deepEqual([table.headers.slice(0, 2), table.rows[0].slice(0, 2)], [['Entity', 'Property'], ['IfcWall', 'Pset_WallCommon.FireRating']]);
    // A merge covering the sheet, or more merges than exceljs checks quickly, is refused.
    edit('xl/worksheets/sheet1.xml', 'ref="C1:D1"', 'ref="A1:XFD500"');
    assert.ok(16384 * 500 > MAX_XLSX_MERGED_CELLS);
    await assert.rejects(xlsxTable(zipSync(parts).slice().buffer, 'merged'), /merges more than 200,000 cells/);
    const many = Array.from({ length: 2001 }, (_, i) => `<mergeCell ref="E${i + 1}:F${i + 1}"/>`).join('');
    edit('xl/worksheets/sheet1.xml', /<mergeCells count="1">/, `<mergeCells count="2002">${many}`);
    edit('xl/worksheets/sheet1.xml', 'ref="A1:XFD500"', 'ref="C1:D1"');
    await assert.rejects(xlsxTable(zipSync(parts).slice().buffer, 'merges'), /more than 2,000 merged ranges/);
  });

  it('rebuilds sheets and the workbook from parsed parts: no comment or stray tag hides markup, no reference escapes the count', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Requirements').addRow(['Entity', 'Property']);
    wb.addWorksheet('Other').addRow(['x']);
    const base = unzipSync(new Uint8Array(await bytesOf(wb)));
    const text = (b: Uint8Array): string => new TextDecoder().decode(b);
    const withPart = (name: string, edit: (xml: string) => string): Uint8Array => {
      const parts = { ...base, [name]: new TextEncoder().encode(edit(text(base[name]))) };
      assert.notEqual(text(parts[name]), text(base[name]));
      return zipSync(parts);
    };
    const sheet = 'xl/worksheets/sheet1.xml';
    const merge = (refs: string[]) => (xml: string) => xml.replace('</sheetData>', `</sheetData><mergeCells count="${refs.length}">${refs.map((r) => `<mergeCell ref="${r}"/>`).join('')}</mergeCells>`);
    // Comments, instructions, a decoy merge list and stray tags in the cells carry nothing through.
    const tricked = unzipSync(await boundedXlsx(withPart(sheet, (x) => x
      .replace('<worksheet', '<!--<workbook>--><?x <workbook>?><worksheet')
      .replace('<sheetData>', '<mergeCells count="0"/><sheetData><x/><cols><col min="1" max="100000000"/></cols><mergeCells count="1"><mergeCell ref="A1:B2"/></mergeCells>'))));
    const cut = text(tricked[sheet]);
    assert.ok(cut.startsWith('<worksheet') && cut.includes('<sheetData>'), cut.slice(0, 200));
    assert.ok(!/<!--|<\?|<x>|<cols|<col |A1:B2/.test(cut), cut);
    // References exceljs reads as huge ranges but that are not plainly cells are refused, not counted as none.
    for (const ref of ['A1:XFD1048576$', 'A1:A99999999', 'a1:b2', 'A1:B2:C3', '']) {
      await assert.rejects(boundedXlsx(withPart(sheet, merge([ref]))), /which is not a cell range/, ref);
    }
    // An entity is read as exceljs reads it: `&#65;1` is A1.
    await assert.rejects(boundedXlsx(withPart(sheet, merge(['&#65;1:XFD1048576']))), /merges more than 200,000 cells/);
    // A sheet the table does not read is not read at all: its merges neither count nor reach exceljs.
    const many = Array.from({ length: 2001 }, (_, i) => `A${i + 1}:B${i + 1}`);
    const other = unzipSync(await boundedXlsx(withPart('xl/worksheets/sheet2.xml', merge(many))));
    assert.ok(!('xl/worksheets/sheet2.xml' in other));
    await assert.rejects(boundedXlsx(withPart(sheet, merge(many))), /more than 2,000 merged ranges/);
    // Every defined-names block goes, and a merge reference is written back plainly.
    const named = withPart('xl/workbook.xml', (x) => x.replace('<sheets>', '<definedNames><definedName name="A">Requirements!$A$1:$XFD$1048576</definedName></definedNames><sheets>').replace('</sheets>', '</sheets><definedNames><definedName name="B">Other!$A:$XFD</definedName></definedNames>'));
    assert.ok(!text(unzipSync(await boundedXlsx(named))['xl/workbook.xml']).includes('definedName'));
    const spaced = unzipSync(await boundedXlsx(withPart(sheet, (x) => merge(["A1:B1"])(x).replace('</sheetData>', '</sheetData >').replace("ref=\"A1:B1\"", "ref='A1:B1'"))));
    assert.match(text(spaced[sheet]), /<\/sheetData><mergeCells><mergeCell ref="A1:B1"\/><\/mergeCells><\/worksheet>$/);
    assert.equal((await xlsxTable(zipSync(base).slice().buffer, 'two sheets')).headers[0], 'Entity');
  });

  it('bounds the numbers and counts exceljs sizes its arrays by: rows, cells, sheets, formats, strings, relationships', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Requirements');
    ws.addRow(['Entity', 'Property']);
    ws.mergeCells('C1:D1');
    wb.addWorksheet('Other').addRow(['x']);
    const base = unzipSync(new Uint8Array(await bytesOf(wb)));
    const text = (b: Uint8Array): string => new TextDecoder().decode(b);
    const sheet = 'xl/worksheets/sheet1.xml';
    const edited = (name: string, edit: (xml: string) => string): Uint8Array => {
      const xml = edit(text(base[name]));
      assert.notEqual(xml, text(base[name]), name);
      return zipSync({ ...base, [name]: new TextEncoder().encode(xml) });
    };
    // A row or cell number past the grid would make exceljs index an array two billion long.
    for (const edit of [
      (x: string) => x.replace('<row r="1"', '<row r="2000000000"'),
      (x: string) => x.replace('<row r="1"', '<row r="0"'),
      (x: string) => x.replace('r="A1"', 'r="A2000000000"'),
      (x: string) => x.replace('r="A1"', 'r="XFE1"'),
    ]) {
      await assert.rejects(boundedXlsx(edited(sheet, edit)), /which is not a cell in the sheet/, edit.toString());
    }
    // Only the first sheet listed is kept, numbered 1 however high its own number.
    const book = edited('xl/workbook.xml', (x) => x.replace('sheetId="1"', 'sheetId="2000000000"').replace('sheetId="2"', 'sheetId="7"'));
    const renumbered = unzipSync(await boundedXlsx(book));
    assert.deepEqual([...text(renumbered['xl/workbook.xml']).matchAll(/sheetId="(\d+)"/g)].map((m) => m[1]), ['1']);
    assert.deepEqual(Object.keys(renumbered).filter((n) => n.startsWith('xl/worksheets/')), [sheet]);
    assert.equal((await xlsxTable(book.slice().buffer, 'renumbered')).headers[0], 'Entity');
    // The first sheet is found as exceljs finds it, through its relationship: here it is sheet2.xml.
    const swapped = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/worksheets\/sheet1\.xml/, 'TMP').replace(/worksheets\/sheet2\.xml/, '/xl/worksheets/sheet1.xml').replace('TMP', 'worksheets/sheet2.xml'));
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(swapped))).filter((n) => n.startsWith('xl/worksheets/')), ['xl/worksheets/sheet2.xml']);
    assert.equal((await xlsxTable(swapped.slice().buffer, 'swapped')).headers[0], 'x');
    // A target may start with `/xl/`, and of two relationships with one id exceljs takes the last.
    const rid = /<sheet [^>]*r:id="([^"]*)"/.exec(text(base['xl/workbook.xml']))?.[1] ?? '';
    const rooted = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, 'Target="/xl/worksheets/sheet2.xml"'));
    assert.equal((await xlsxTable(rooted.slice().buffer, 'rooted')).headers[0], 'x');
    // Spaces and `/xl/` in any mix are stripped, millions of them without overflowing the stack.
    const mixed = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, 'Target=" \t/xl/ /xl/worksheets/sheet2.xml"'));
    assert.equal((await xlsxTable(mixed.slice().buffer, 'mixed')).headers[0], 'x');
    const deep = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, `Target="${' '.repeat(4_000_000)}${'/xl/'.repeat(1_000_000)}worksheets/sheet2.xml"`));
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(deep))).filter((n) => n.startsWith('xl/worksheets/')), ['xl/worksheets/sheet2.xml']);
    // exceljs strips them with its own regex, which may overflow: then the file is refused, never thrown out raw.
    const deepRead = await xlsxTable(deep.slice().buffer, 'deep').then((t) => t.headers[0], (e: Error) => e.message);
    assert.ok(deepRead === 'x' || /not a workbook it can read/.test(String(deepRead)), String(deepRead).slice(0, 80));
    const twice = edited('xl/_rels/workbook.xml.rels', (x) => x.replace('</Relationships>', `<Relationship Id="${rid}" Type="t" Target="worksheets/sheet2.xml"/></Relationships>`));
    assert.equal((await xlsxTable(twice.slice().buffer, 'twice')).headers[0], 'x');
    // A part the table never reads may be named twice: it is not read either way.
    assert.equal((await xlsxTable(zipSync({ ...base, '/docProps/app.xml': base['docProps/app.xml'] }).slice().buffer, 'docProps')).headers[0], 'Entity');
    // A first sheet whose relationship names no worksheet the zip holds (a chart sheet, a missing part) is passed
    // over, as exceljs passes it over: the next sheet is the one read.
    const lost = edited('xl/workbook.xml', (x) => x.replace(/r:id="[^"]*"/, 'r:id="rId99"'));
    assert.equal((await xlsxTable(lost.slice().buffer, 'lost')).headers[0], 'x');
    const chart = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, 'Target="chartsheets/sheet1.xml"'));
    assert.equal((await xlsxTable(chart.slice().buffer, 'chart')).headers[0], 'x');
    for (const target of ['worksheets/sheet9.xml', 'styles.xml']) {
      const other = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, `Target="${target}"`));
      assert.equal((await xlsxTable(other.slice().buffer, target)).headers[0], 'x', target);
    }
    assert.equal(text(unzipSync(await boundedXlsx(chart))['xl/workbook.xml']).match(/<sheet /g)?.length, 1);
    // One in a part the zip holds, that exceljs reads and the table does not, is refused, not passed over; with no
    // such part, exceljs passes it over too.
    const odd = edited('xl/_rels/workbook.xml.rels', (x) => x.replace(/Target="worksheets\/sheet1\.xml"/, 'Target="worksheets/sheet1.xml.bak"'));
    const oddParts = unzipSync(odd);
    assert.equal((await xlsxTable(odd.slice().buffer, 'odd')).headers[0], 'x');
    const held = zipSync({ ...oddParts, 'xl/worksheets/sheet1.xml.bak': oddParts['xl/worksheets/sheet1.xml'] });
    await assert.rejects(xlsxTable(held.slice().buffer, 'held'), /its first sheet is in a part the table does not read/);
    // exceljs makes the same choice on the files as given.
    const first = async (bytes: Uint8Array) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(bytes.slice().buffer);
      return String(wb.worksheets[0].getCell('A1').value);
    };
    assert.equal(await first(odd), 'x');
    assert.notEqual(await first(held), 'x');
    // A directory exceljs does not read, so the sheet is passed over; a name JSZip would rewrite is refused.
    const asDir = zipSync({ ...oddParts, 'xl/worksheets/sheet1.xml.bak': [oddParts['xl/worksheets/sheet1.xml'], { attrs: 0x10 }] });
    assert.equal((await xlsxTable(asDir.slice().buffer, 'dir')).headers[0], 'x');
    assert.equal(await first(asDir), 'x');
    const slashDir = zipSync({ ...oddParts, 'xl/worksheets/sheet1.xml.bak/': new Uint8Array(0), 'xl/./': new Uint8Array(0) });
    assert.equal((await xlsxTable(slashDir.slice().buffer, 'slash')).headers[0], 'x');
    // A Unix directory mode on a file: JSZip fails to load it, and so is it refused.
    const unixDir = zipSync({ ...oddParts, 'xl/worksheets/sheet1.xml.bak': [new Uint8Array(1), { os: 3, attrs: 0x41ed0000 }] });
    await assert.rejects(xlsxTable(unixDir.slice().buffer, 'unix'), /not a zip it can read/);
    await assert.rejects(first(unixDir));
    // A name that is not UTF-8 (a lone 0xC0, which JSZip in a browser may read as ASCII) is refused.
    const bad = zipSync({ ...oddParts, 'xl/q.xml': new Uint8Array(1) });
    const named = new TextDecoder('latin1').decode(bad);
    for (const at of [named.indexOf('xl/q.xml'), named.lastIndexOf('xl/q.xml')]) bad[at + 3] = 0xc0;
    await assert.rejects(xlsxTable(bad.slice().buffer, 'bad'), /names an entry in bytes that are not UTF-8/);
    // A BOM before a name is part of it, for JSZip as for the table: that copy of the relationships is not read.
    const bom = zipSync({ ...oddParts, '\ufeffxl/_rels/workbook.xml.rels': unzipSync(held)['xl/_rels/workbook.xml.rels'] });
    assert.equal((await xlsxTable(bom.slice().buffer, 'bom')).headers[0], await first(bom));
    const renames: Zippable[] = [
      { 'xl/worksheets/./sheet9.xml': new Uint8Array(1) },
      { 'xl//y.xml': new Uint8Array(1) },
      { 'xl/x.xml': [new Uint8Array(1), { extra: { 0x7075: new Uint8Array(5) } }] },
      // A Unicode path on what reads as a directory: JSZip may make a file of it.
      { 'z/': [new Uint8Array(0), { extra: { 0x7075: new Uint8Array(5) } }] },
      // Two names for one part: JSZip reads them as one, the later winning.
      { 'xl/./workbook.xml': oddParts['xl/workbook.xml'] },
    ];
    for (const renamed of renames) {
      const bytes = zipSync({ ...oddParts, ...renamed });
      await assert.rejects(xlsxTable(bytes.slice().buffer, 'renamed'), /names an? (part|entry) .* in a way it does not read/);
    }
    // Five hundred sheets each with a cell in column XFD: exceljs would make 16,384 columns for every one.
    const wide = new ExcelJS.Workbook();
    for (let i = 0; i < 500; i++) wide.addWorksheet(`S${i}`).getCell('XFD1').value = 1;
    const one = unzipSync(await boundedXlsx(new Uint8Array(await bytesOf(wide))));
    assert.deepEqual(Object.keys(one).filter((n) => n.startsWith('xl/worksheets/')), ['xl/worksheets/sheet1.xml']);
    // The root keeps its namespace declarations, but no element may give more than 100 attributes.
    const spaces = Array.from({ length: 101 }, (_, i) => ` xmlns:n${i}="urn:n${i}"`).join('');
    await assert.rejects(boundedXlsx(edited(sheet, (x) => x.replace('<worksheet ', `<worksheet${spaces} `))), /gives one element more than 100 attributes/);
    await assert.rejects(boundedXlsx(edited(sheet, (x) => x.replace('<row r="1"', `<row r="1"${spaces.replace(/xmlns:/g, 'a')}`))), /gives one element more than 100 attributes/);
    // A prefixed copy of an attribute exceljs reads is not that attribute.
    const prefixed = unzipSync(await boundedXlsx(edited(sheet, (x) => x.replace('ref="C1:D1"', 'ref="C1:D1" x:ref="A1:XFD1048576" xmlns:x="urn:x"'))));
    assert.ok(!text(prefixed[sheet]).includes('XFD'), text(prefixed[sheet]));
    // Styles keep only number formats; formats, strings and relationships are counted.
    const styles = text(unzipSync(await boundedXlsx(zipSync(base)))['xl/styles.xml']);
    assert.ok(!/<fonts|<fills|<borders|fontId/.test(styles) && styles.includes('<cellXfs>'), styles);
    await assert.rejects(boundedXlsx(edited('xl/styles.xml', (x) => x.replace(/<cellXfs count="\d+">/, `<cellXfs>${'<xf/>'.repeat(MAX_XLSX_FORMATS + 1)}`))), /more than 65,490 <xf> elements/);
    // Every element kept is counted, and all of them together: exceljs keeps several objects for each.
    const rows = (n: number) => (x: string) => x.replace('<sheetData>', `<sheetData>${'<row/>'.repeat(n)}`);
    const over = [
      [edited(sheet, rows(400_001)), /more than 400,000 elements the table reads/],
      [edited(sheet, (x) => x.replace('<sheetData>', `<sheetData><row>${'<c/>'.repeat(MAX_XLSX_CELLS + 1)}</row>`)), /more than 250,000 <c> elements/],
      [edited(sheet, (x) => x.replace('<sheetData>', `<sheetData>${`<row>${'<c s="1"/>'.repeat(16_384)}</row>`.repeat(16)}`)), /more than 250,000 <c> elements/],
      [edited(sheet, (x) => x.replace('<sheetData>', `<sheetData><row><c t="inlineStr"><is>${'<r/>'.repeat(400_001)}</is></c></row>`)), /more than 400,000 elements the table reads/],
      [edited('xl/sharedStrings.xml', (x) => x.replace(/<si>/, `<si>${'<r/>'.repeat(400_001)}</si><si>`)), /more than 400,000 elements the table reads/],
      [edited('xl/styles.xml', (x) => x.replace('<cellXfs', `<numFmts>${'<numFmt/>'.repeat(MAX_XLSX_FORMATS + 1)}</numFmts><cellXfs`)), /more than 65,490 <numFmt> elements/],
      // Rows and cells each under their limit, and merged cells under theirs, still count together.
      [edited(sheet, (x) => x.replace('<sheetData>', `<sheetData>${'<row/>'.repeat(200_000)}<row r="300000">${'<c/>'.repeat(200_000)}</row>`)), /more than 400,000 elements the table reads/],
      [edited(sheet, (x) => rows(260_000)(x).replace('ref="C1:D1"', 'ref="A300000:A450000"')), /more than 400,000 elements the table reads/],
      // A `>` is written back as `&gt;`: the rebuilt parts are held to the same 32 MB as the zip.
      [edited('xl/sharedStrings.xml', (x) => x.replace(/<si>/, `<si><t>${'>'.repeat(9_000_000)}</t></si><si>`)), /unpacks to more than 32 MB/],
    ] as const;
    for (const [i, [book, refusal]] of over.entries()) await assert.rejects(boundedXlsx(book), refusal, `case ${i}`);
    // Long text and attributes are written back whole, even with a surrogate pair across the 64 KB pieces they are
    // escaped in. That pieces keep memory down is not tested here: under a 256 MB heap a 30 MB formatCode of `>` is
    // refused at about 314 MB RSS, where escaping it whole runs out of memory.
    const long = `${'a'.repeat(65_535)}\u{1F600}${'&'.repeat(70_000)}`;
    const whole = text(unzipSync(await boundedXlsx(edited('xl/sharedStrings.xml', (x) => x.replace(/<si>/, `<si><t>${long.replace(/&/g, '&amp;')}</t></si><si>`))))['xl/sharedStrings.xml']);
    assert.ok(whole.includes(`<t>${long.replace(/&/g, '&amp;')}</t>`));
    const code = text(unzipSync(await boundedXlsx(edited('xl/styles.xml', (x) => x.replace('<cellXfs', `<numFmts><numFmt numFmtId="164" formatCode="${long.replace(/&/g, '&amp;')}"/></numFmts><cellXfs`))))['xl/styles.xml']);
    assert.ok(code.includes(`formatCode="${long.replace(/&/g, '&amp;')}"/>`));
    // A part named twice is refused: both copies would be counted and one read.
    await assert.rejects(boundedXlsx(zipSync({ ...base, '/xl/workbook.xml': base['xl/workbook.xml'] })), /^Error: the xlsx file holds "xl\/workbook\.xml" twice$/);
    // An empty element is written empty: `<row/>`, not `<row></row>`.
    assert.ok(text(unzipSync(await boundedXlsx(edited(sheet, rows(3))))[sheet]).includes('<sheetData><row/><row/><row/>'));
    // exceljs decides what to make of a kept part left empty or without its closing root tag: it reads some and
    // fails on others, which is refused plainly. A part of the wrong root is refused.
    const outcome = (book: Uint8Array): Promise<string> =>
      xlsxTable(book.slice().buffer, 'odd').then((t) => `read ${t.headers[0] ?? ''}`, (e: Error) => e.message);
    const outcomes: Record<string, string> = {};
    const kept = Object.keys(unzipSync(await boundedXlsx(zipSync(base))));
    for (const name of kept) {
      const cut = text(base[name]).slice(0, text(base[name]).lastIndexOf('</'));
      outcomes[`${name} empty`] = await outcome(zipSync({ ...base, [name]: new Uint8Array(0) }));
      outcomes[`${name} cut`] = await outcome(zipSync({ ...base, [name]: new TextEncoder().encode(cut) }));
      outcomes[`${name} wrong root`] = await outcome(zipSync({ ...base, [name]: new TextEncoder().encode('<?xml version="1.0"?><foo/>') }));
    }
    outcomes['numFmt without formatCode'] = await outcome(edited('xl/styles.xml', (x) => x.replace('<cellXfs', '<numFmts><numFmt numFmtId="164"/></numFmts><cellXfs')));
    const read = ['_rels/.rels empty', '_rels/.rels cut', 'xl/_rels/workbook.xml.rels cut', 'xl/sharedStrings.xml cut', 'xl/styles.xml empty', 'xl/styles.xml cut'];
    for (const [k, v] of Object.entries(outcomes)) {
      const expected = read.includes(k) ? 'read Entity' : k === 'xl/_rels/workbook.xml.rels empty' ? 'the workbook has no worksheet' : 'the xlsx file is not a workbook it can read';
      assert.equal(v, expected, k);
    }
    assert.deepEqual([...kept].sort(), ['_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    // Broken XML is a workbook it cannot read; an error exceljs names keeps its words.
    const sheet1 = 'xl/worksheets/sheet1.xml';
    assert.equal(await outcome(edited(sheet1, (x) => x.replace('</row>', '</sheetData>'))), 'the xlsx file is not a workbook it can read');
    assert.equal(await outcome(edited(sheet1, (x) => x.replace('<mergeCell ref="C1:D1"/>', '<mergeCell ref="C1:D1"/><mergeCell ref="D1:E1"/>'))), 'the xlsx file is not a workbook it can read: Cannot merge already merged cells');
    await assert.rejects(boundedXlsx(edited('xl/sharedStrings.xml', (x) => x.replace(/<si>/, `${'<si/>'.repeat(400_001)}<si>`))), /more than 400,000 elements the table reads/);
    await assert.rejects(boundedXlsx(edited('xl/_rels/workbook.xml.rels', (x) => x.replace('</Relationships>', `${'<Relationship/>'.repeat(1001)}</Relationships>`))), /more than 1,000 <Relationship> elements/);
  });

  it('reads a zip with bytes after its end record, or zip64 records before it', async () => {
    const zip = zipSync({ '_rels/.rels': REL });
    const padded = new Uint8Array(zip.length + 5);
    padded.set(zip);
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(padded))), ['_rels/.rels']);
    // 76 bytes of zip64 end record and locator between the directory and the end record.
    const end = new TextDecoder('latin1').decode(zip).lastIndexOf('PK\x05\x06');
    const zip64 = new Uint8Array(zip.length + 76);
    zip64.set(zip.subarray(0, end));
    zip64.set([0x50, 0x4b, 6, 6], end);
    zip64.set([0x50, 0x4b, 6, 7], end + 56);
    zip64.set([end & 0xff, (end >> 8) & 0xff, (end >> 16) & 0xff, end >>> 24], end + 64); // the locator points at the record
    zip64[end + 72] = 1; // of one disk
    zip64.set(zip.subarray(end), end + 76);
    assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(zip64))), ['_rels/.rels']);
    // A locator's disk fields are read as JSZip reads them: any start disk, at most one disk.
    for (const [at, byte] of [[end + 60, 1], [end + 72, 0]]) {
      const loose = zip64.slice();
      loose[at] = byte;
      assert.deepEqual(Object.keys(unzipSync(await boundedXlsx(loose))), ['_rels/.rels']);
    }
    // Any other gap is not a directory the record names: no record, no locator, or a locator pointing elsewhere.
    for (const [from, to, byte] of [[end, end + 4, 0], [end + 56, end + 60, 0], [end + 64, end + 68, 0], [end + 68, end + 69, 1], [end + 72, end + 73, 2], [end, end + 76, 0]]) {
      const gap = zip64.slice();
      gap.fill(byte, from, to);
      await assert.rejects(boundedXlsx(gap), /not a zip it can read/, `${from - end}..${to - end}`);
    }
  });

  it('reads back the text it writes: line breaks in attributes, a CR in text; no CDATA, no XML 1.1', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Requirements').addRow(['Entity']);
    const base = unzipSync(new Uint8Array(await bytesOf(wb)));
    const text = (b: Uint8Array): string => new TextDecoder().decode(b);
    const sheet = 'xl/worksheets/sheet1.xml';
    const edited = (xml: string) => zipSync({ ...base, [sheet]: new TextEncoder().encode(xml) });
    const cell = '<c r="B1" t="str"><v>a&#13;b</v></c><c r="C1" t="str"><v><![CDATA[hidden]]></v></c>';
    const xml = text(base[sheet]).replace('</row>', `${cell}</row>`);
    assert.notEqual(xml, text(base[sheet]));
    const cut = text(unzipSync(await boundedXlsx(edited(xml)))[sheet]);
    assert.ok(cut.includes('<v>a&#13;b</v>') && !cut.includes('hidden'), cut);
    const named = text(base['xl/workbook.xml']).replace(/name="Requirements"/, 'name="Re&#10;q&#9;s"');
    const book = text(unzipSync(await boundedXlsx(zipSync({ ...base, 'xl/workbook.xml': new TextEncoder().encode(named) })))['xl/workbook.xml']);
    assert.ok(book.includes('name="Re&#10;q&#9;s"'), book);
    await assert.rejects(boundedXlsx(edited(`<?xml version="1.1"?>${text(base[sheet]).replace(/^<\?xml[^>]*\?>/, '')}`)), /an XML version other than 1\.0/);
  });

  it('stops reading a row once its text passes the limit, not after the row', async () => {
    let read = 0;
    const long = 'x'.repeat(200_000);
    // A fake exceljs: one row of 2,500 cells, each the same 200,000-character rich text.
    const row = {
      number: 1,
      eachCell: (_: unknown, cb: (cell: { value: unknown }, c: number) => void) => {
        for (let c = 1; c <= 2500; c++) {
          read++;
          cb({ value: { richText: [{ text: long }] } }, c);
        }
      },
    };
    class Workbook {
      xlsx = { load: async () => {} };
      worksheets = [{ eachRow: (_: unknown, cb: (r: typeof row) => void) => cb(row) }];
    }
    const fake = { default: { Workbook } };
    const zip = zipSync({ '_rels/.rels': REL });
    await assert.rejects(xlsxTable(zip.slice().buffer, 'rich', Promise.resolve(fake) as never), /more than 8,000,000 characters of text \(row 1\)/);
    assert.equal(read, 41);
  });

  it('names the step that failed when exceljs fails for any reason', async () => {
    const zip = zipSync({ '_rels/.rels': REL });
    for (const [thrown, message] of [
      [new RangeError('offset is out of bounds'), 'the xlsx file is not a workbook it can read: offset is out of bounds'],
      [new TypeError("Cannot read properties of undefined (reading 'sheets')"), 'the xlsx file is not a workbook it can read'],
      [new Error(''), 'the xlsx file is not a workbook it can read'],
      ['invalid signature', 'the xlsx file is not a workbook it can read: invalid signature'],
      [Object.assign(new Error(), { message: Object.create(null) }), 'the xlsx file is not a workbook it can read'],
      [Object.assign(new Error(), { message: 42 }), 'the xlsx file is not a workbook it can read'],
      [new Error(`Invalid Address: ${'A'.repeat(1000)}`), `the xlsx file is not a workbook it can read: Invalid Address: ${'A'.repeat(183)}`],
    ] as const) {
      class Workbook {
        xlsx = { load: async () => { throw thrown; } };
      }
      await assert.rejects(xlsxTable(zip.slice().buffer, 'odd', Promise.resolve({ default: { Workbook } }) as never), (e: Error) => e.message === message && e.cause === thrown);
    }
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

  it('reads one shared rich text once, however many cells or merged cells show it', { timeout: 30_000 }, async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Requirements').getCell('A1').value = 'x';
    const base = unzipSync(new Uint8Array(await bytesOf(wb)));
    const enc = (xml: string) => new TextEncoder().encode(xml);
    const sheetXml = new TextDecoder().decode(base['xl/worksheets/sheet1.xml']);
    // One string of 100,000 empty runs: no text to count, but every cell showing it used to read every run.
    const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si>${'<r><t></t></r>'.repeat(100_000)}</si></sst>`;
    const withData = (data: string, after = '') =>
      zipSync({ ...base, 'xl/sharedStrings.xml': enc(sst), 'xl/worksheets/sheet1.xml': enc(sheetXml.replace(/<sheetData>[\s\S]*<\/sheetData>/, `<sheetData>${data}</sheetData>${after}`)) });
    const col = (i: number) => String.fromCharCode(65 + i);
    const cells = Array.from({ length: 15_000 }, (_, r) => `<row r="${r + 1}">${[0, 1, 2, 3].map((c) => `<c r="${col(c)}${r + 1}" t="s"><v>0</v></c>`).join('')}</row>`).join('');
    const merged = withData('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', '<mergeCells count="1"><mergeCell ref="A1:XFD12"/></mergeCells>');
    for (const [label, bytes] of [['60,000 cells', withData(cells)], ['196,608 merged cells', merged]] as const) {
      assert.ok(bytes.length < 1024 * 1024, label);
      const started = performance.now();
      const table = await xlsxTable(bytes.slice().buffer, label);
      // Empty runs are no text: the sheet reads as empty, and fast.
      assert.deepEqual(table.headers, [], label);
      assert.ok(performance.now() - started < 10_000, `${label}: ${Math.round(performance.now() - started)} ms`);
    }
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
    await assert.rejects(xlsxTable(await bytesOf(dense), 'dense'), /more than 250,000 cells/);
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
    // Text read from an object is kept by the object and by its runs, whichever exceljs shares between cells.
    let reads = 0;
    const runs = [{ get text() { reads += 1; return 'a'; } }];
    const seen = new WeakMap<object, string>();
    for (let i = 0; i < 3; i++) assert.equal(cellValueText({ richText: runs }, seen), 'a');
    assert.equal(reads, 1);
    const fresh = { get richText() { return [...runs]; } };
    for (let i = 0; i < 3; i++) assert.equal(cellValueText(fresh, seen), 'a');
    assert.equal(reads, 2);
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
