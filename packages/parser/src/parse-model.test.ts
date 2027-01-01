/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { parseAuto, parseModel, IfcInputError, IfcParser, scanIfcEntities } from './index.js';

const sample = new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);
const bytes = () => new Uint8Array(readFileSync(sample));
const text = (value: string) => new TextEncoder().encode(value);

describe('developer loading contract (DX1)', () => {
  it('loads an exact pooled Buffer view and reports record coverage', async () => {
    const input = bytes();
    const pooled = new Uint8Array(input.length + 64).fill(65);
    pooled.set(input, 32);
    const { store, report } = await parseModel(pooled.subarray(32, 32 + input.length), { disableWorkerScan: true });
    expect(store.schemaVersion).toBe('IFC4');
    expect(store.entityIndex.byType.get('IFCWALL')?.length).toBeGreaterThan(0);
    expect(report).toMatchObject({ completeness: 'complete', oversizedIdCount: 0, malformedRecordDetected: false });
    expect(report.scannedRecords).toBe(store.entityIndex.byId.size);
    expect(report.diagnostics).toEqual([]);
  });

  it.each([
    ['', 'EMPTY_INPUT'],
    ['plain text', 'INVALID_STEP'],
    ['ISO-10303-21;\nHEADER;', 'TRUNCATED_STEP'],
    ["ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;", 'MISSING_DATA'],
  ])('rejects invalid input with a stable code (%s)', async (input, code) => {
    await expect(parseModel(text(input))).rejects.toMatchObject({ name: 'IfcInputError', code });
    await expect(parseModel(text(input))).rejects.toBeInstanceOf(IfcInputError);
  });

  it('loads shared source bytes when the runtime rejects SAB text decoding (PR #7632)', () => {
    // A fresh realm installs the browser decoder policy before the shared
    // decoder is initialized. Execute the built consumer API, not a mock parser.
    const script = `
      const NativeDecoder = globalThis.TextDecoder;
      globalThis.TextDecoder = class extends NativeDecoder {
        decode(input, options) {
          if (input instanceof SharedArrayBuffer ||
              (ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer)) {
            throw new TypeError('SharedArrayBuffer decoding is forbidden');
          }
          return super.decode(input, options);
        }
      };
      const { readFileSync } = await import('node:fs');
      const { parseModel } = await import(${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)});
      const input = readFileSync(new URL(${JSON.stringify(sample.href)}));
      const shared = new Uint8Array(new SharedArrayBuffer(input.length));
      shared.set(input);
      const { store, report } = await parseModel(shared, { disableWorkerScan: true });
      if (report.completeness !== 'complete' || !store.entityIndex.byType.get('IFCWALL')?.length) {
        throw new Error('Shared model did not load completely');
      }
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(result.stderr, result.stdout).not.toContain('TypeError');
    expect(result.status, result.stderr).toBe(0);
  });

  it('unwraps a real IFCZIP archive through the validated path', async () => {
    const zipped = zipSync({ 'model.ifc': bytes() });
    const { store, report } = await parseModel(zipped, { disableWorkerScan: true });
    expect(store.entityIndex.byType.get('IFCWALL')?.length).toBeGreaterThan(0);
    expect(report.completeness).toBe('complete');
  });

  it('distinguishes an archive with no IFC member from a bad STEP envelope', async () => {
    await expect(parseModel(zipSync({ 'readme.txt': text('no model') })))
      .rejects.toMatchObject({ code: 'INVALID_ARCHIVE' });
  });

  it('reports malformed records without pretending to count every lost record', async () => {
    const input = new TextDecoder().decode(bytes()).replace('END-ISO-10303-21;',
      "#99999=IFCWALL('balanced')\nENDSEC;\nEND-ISO-10303-21;");
    const { report } = await parseModel(text(input), { disableWorkerScan: true });
    expect(report.completeness).toBe('incomplete');
    expect(report.malformedRecordDetected).toBe(true);
    // @source-text-assertion-ok diagnostic codes are parser runtime output from IFC bytes, not source text
    expect(report.diagnostics.map(d => d.code)).toContain('MALFORMED_RECORD');
  });

  it.each([
    '/* END-ISO-10303-21; */',
    "'END-ISO-10303-21;'",
    '/* END-ISO-10303-21;/* */',
    '/* END-ISO-10303-21;',
    '#999=END-ISO-10303-21;',
    "'END-ISO-10303-21;",
  ])('rejects a footer marker hidden in lexical text (PR #7632)', async replacement => {
    const input = new TextDecoder().decode(bytes()).replace('END-ISO-10303-21;', replacement);
    await expect(parseModel(text(input))).rejects.toMatchObject({ code: 'TRUNCATED_STEP' });
  });

  it('allows a real terminator followed by a STEP comment (PR #7632)', async () => {
    const input = new Uint8Array([...bytes(), ...text('\n/* trailing comment */\n')]);
    expect((await parseModel(input, { disableWorkerScan: true })).report.completeness).toBe('complete');
  });

  it('validates lexical context beyond a bounded suffix (PR #7632)', async () => {
    const input = new Uint8Array([...bytes(), ...text('/* ' + 'x'.repeat(70 * 1024) + ' END-ISO-10303-21; */')]);
    expect((await parseModel(input, { disableWorkerScan: true })).report.completeness).toBe('complete');
  });

  it('does not mistake DATA in a header comment or quoted field for a section (PR #7632)', async () => {
    const input = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('\nDATA;'),'2;1');\n/*\nDATA;\n*/\nENDSEC;\nEND-ISO-10303-21;";
    await expect(parseModel(text(input))).rejects.toMatchObject({ code: 'MISSING_DATA' });
  });

  it('requires DATA after the HEADER section ends (PR #7632)', async () => {
    await expect(parseModel(text('ISO-10303-21;\nHEADER;\nDATA;\nENDSEC;\nEND-ISO-10303-21;')))
      .rejects.toMatchObject({ code: 'MISSING_DATA' });
  });

  const withData = (data: string) => text(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;`);
  it.each(['#1=garbage;', 'not a record', "'a stray string';", 'DATA;', 'HEADER;'])('refuses a DATA section with no readable record: %s (#12226 follow-up)', async data => {
    await expect(parseModel(withData(data), { disableWorkerScan: true })).rejects.toMatchObject({ code: 'MISSING_DATA' });
  });

  // parseAuto's STEP branch parses tolerantly too; it applies the same refusal (#12230 review).
  it('parseAuto refuses a STEP DATA section with no readable record, and keeps an empty one', async () => {
    const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await expect(parseAuto(buffer(withData('#1=garbage;')), { disableWorkerScan: true })).rejects.toMatchObject({ name: 'IfcInputError', code: 'MISSING_DATA' });
    expect((await parseAuto(buffer(withData('')), { disableWorkerScan: true })).format).toBe('ifc');
    // An unterminated quote swallows the terminator: truncated, as parseModel reports it (local CodeRabbit review).
    await expect(parseAuto(buffer(withData("'never closed")), { disableWorkerScan: true })).rejects.toMatchObject({ code: 'TRUNCATED_STEP' });
    // parseAuto has no footer check of its own: a file cut off inside DATA is truncated, not empty (#12230 review).
    const cut = text("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/* cut off");
    await expect(parseAuto(buffer(cut), { disableWorkerScan: true })).rejects.toMatchObject({ code: 'TRUNCATED_STEP' });
    // Nor does it check for a DATA section: a complete file without one has no entities to show (#12230 review).
    const noData = text("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n");
    await expect(parseAuto(buffer(noData), { disableWorkerScan: true })).rejects.toMatchObject({ code: 'MISSING_DATA', message: /no DATA section/ });
  });

  it('keeps an empty DATA section (comments and whitespace only) as an empty model (#12226 follow-up)', async () => {
    const { store } = await parseModel(withData('  /* #1=IFCWALL(); */  '), { disableWorkerScan: true });
    expect(store.entityCount).toBe(0);
  });

  it.each([
    [text(''), /empty/i],
    [text('not a model'), /STEP/],
    [Uint8Array.of(80, 75, 3, 4), /ZIP/],
    [withData('#1=garbage;'), /no record/],
  ] as const)('explains an empty recovery result once (#16104) case %#', async (input, reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const parser = new IfcParser();
      const bytes = Uint8Array.from(input).buffer;
      for (const parse of [() => parser.parseColumnar(bytes), () => parser.parse(bytes)]) {
        expect((await parse()).entityCount).toBe(0);
        expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(reason)]);
        expect(String(warn.mock.calls[0])).toContain('parseModel');
        warn.mockClear();
      }
      await expect(parseModel(input)).rejects.toBeInstanceOf(IfcInputError);
      await expect(parseAuto(bytes)).rejects.toThrow();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([250, 300])('keeps empty DATA quiet after %i leading spaces (#16104)', async spaces => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const input = text(' '.repeat(spaces) + new TextDecoder().decode(withData('')));
      expect((await new IfcParser().parseColumnar(input.buffer)).entityCount).toBe(0);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps empty DATA silent during recovery and after IFCZIP unwrapping (#16104)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const input = withData(' /* #1=IFCWALL(); */ ');
      expect((await new IfcParser().parseColumnar(input.buffer)).entityCount).toBe(0);
      const archive = zipSync({ 'empty.ifc': input });
      expect((await parseModel(archive)).store.entityCount).toBe(0);
      expect((await parseAuto(Uint8Array.from(archive).buffer)).format).toBe('ifc');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('retains tolerant low-level parsing', async () => {
    const store = await new IfcParser().parseColumnar(text('plain text').buffer);
    expect(store.entityCount).toBe(0);
  });

  it('reports a partial record scan even though the STEP envelope is complete', async () => {
    const input = new TextDecoder().decode(bytes()).replace('END-ISO-10303-21;', "#4294967296=IFCWALL('0000000000000000000002',$,'lost',$,$,$,$,$,$);\nEND-ISO-10303-21;");
    const { store, report } = await parseModel(text(input), { disableWorkerScan: true });
    expect(store.entityIndex.byType.get('IFCWALL')?.length).toBeGreaterThan(0);
    expect(report.completeness).toBe('incomplete');
    expect(report.oversizedIdCount).toBe(1);
    // @source-text-assertion-ok diagnostic codes are parser runtime output from IFC bytes, not source text
    expect(report.diagnostics.map(d => d.code)).toContain('OVERSIZED_EXPRESS_ID');
  });

  it('does not treat an older pre-scan producer as proof of complete coverage', async () => {
    const input = bytes();
    const scanned = await scanIfcEntities(input.buffer, { disableWorkerScan: true });
    const { report } = await parseModel(input, { preScannedEntityIndex: {
      ids: Uint32Array.from(scanned.entityRefs.map(r => r.expressId)),
      starts: Uint32Array.from(scanned.entityRefs.map(r => r.byteOffset)),
      lengths: Uint32Array.from(scanned.entityRefs.map(r => r.byteLength)),
      oversizedIdCount: 0,
    } });
    expect(report.completeness).toBe('unknown');
    expect(report.malformedRecordDetected).toBeNull();
    expect(report.diagnostics.map(d => d.code)).toEqual(['UNREPORTED_SCAN_COUNTS']);
  });

  const fzk = new URL('../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url);
  it.skipIf(!existsSync(fzk))('loads the independently authored ArchiCAD FZK fixture (pnpm fixtures)', async () => {
    const { store, report } = await parseModel(new Uint8Array(readFileSync(fzk)), { disableWorkerScan: true });
    expect(store.entityIndex.byType.get('IFCDOOR')?.length).toBeGreaterThan(0);
    expect(report.completeness).toBe('complete');
    expect(store.schemaVersion).toBe('IFC4');
  });
});
