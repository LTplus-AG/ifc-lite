/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression + edge-case parity tests for skipping the unused TypeScript parse,
 * full-model query, unused core WASM init, and duplicate OBJ vertex scan on
 * unfiltered Rust/geometry/energy/cityjson/geoparquet/3dm CLI exports.
 *
 * Imports only symbols present on main so the revert oracle runs cleanly.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { crc32, gzipSync } from 'node:zlib';
import { IfcParser } from '@ifc-lite/parser';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { exportCommand } from './export.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES = join(__dirname, '../../../../apps/viewer/public/samples');
const SAMPLE_IFC4 = join(SAMPLES, 'hello-wall.ifc');
const SAMPLE_IFC4X3 = join(__dirname, '../../../../rust/geometry/tests/fixtures/bath_csg_solid.ifc');
const SAMPLE_IFCX = join(SAMPLES, 'hello-wall.ifcx');
const SAMPLE_IFC2X3 = join(__dirname, '../../../../rust/geometry/tests/fixtures/issue_1155_halfspace_flyaway.ifc');

class ProcessExited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

const dirs: string[] = [];
function mkTmpDir(prefix = 'ifclite-export-fast-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function runExport(args: string[]): Promise<{ stdout: string; stderr: string; exited: boolean; code?: number }> {
  let stdout = '';
  let stderr = '';
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    return true;
  });
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ProcessExited(code);
  }) as never);
  try {
    await exportCommand(args);
    return { stdout, stderr, exited: false };
  } catch (err) {
    if (err instanceof ProcessExited) return { stdout, stderr, exited: true, code: err.code };
    throw err;
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

/** Build a minimal valid uncompressed (stored) ZIP containing a single file entry. */
function makeSingleEntryZip(entryName: string, payload: Uint8Array): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf-8');
  const data = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  const checksum = crc32(data) >>> 0;

  const local = Buffer.alloc(30 + nameBuf.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  nameBuf.copy(local, 30);

  const centralOffset = local.length + data.length;
  const central = Buffer.alloc(46 + nameBuf.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42);
  nameBuf.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([local, data, central, eocd]);
}

describe('unfiltered CLI geometry and whole-model exports skip unused TS parse and core WASM', () => {
  const DIRECT_FORMATS = [
    'glb', 'gltf', 'obj', 'usd', 'cityjson', 'cityjsonseq', 'geoparquet',
    '3dm', 'hbjson', 'dfjson', 'ifcx', 'step', 'jsonld',
  ] as const;

  it.each(DIRECT_FORMATS)(
    '--format %s without filters skips IfcParser.parseColumnar and GeometryProcessor.init',
    async (format) => {
      const dir = mkTmpDir();
      const out = join(dir, `out.${format}`);
      const parseSpy = vi.spyOn(IfcParser.prototype, 'parseColumnar');
      const coreInitSpy = vi.spyOn(GeometryProcessor.prototype, 'init');

      const res = await runExport([SAMPLE_IFC4, '--format', format, '--out', out]);
      expect(res.exited, res.stderr).toBe(false);
      expect(existsSync(out)).toBe(true);
      expect(readFileSync(out).byteLength).toBeGreaterThan(0);
      // RED on origin/main: exportCommand unconditionally called createReadContext
      // (which invokes IfcParser.parseColumnar), and Rust/energy formats also
      // called GeometryProcessor.init() for the unused core WASM binary.
      expect(parseSpy).not.toHaveBeenCalled();
      expect(coreInitSpy).not.toHaveBeenCalled();
    },
    60_000,
  );

  it('whole-model formats with ignored filters still skip TS parse and keep stderr notes', async () => {
    const dir = mkTmpDir();
    const out = join(dir, 'out.usda');
    const parseSpy = vi.spyOn(IfcParser.prototype, 'parseColumnar');
    const coreInitSpy = vi.spyOn(GeometryProcessor.prototype, 'init');

    const res = await runExport([SAMPLE_IFC4, '--format', 'usd', '--type', 'Wall', '--out', out]);
    expect(res.exited, res.stderr).toBe(false);
    expect(parseSpy).not.toHaveBeenCalled();
    expect(coreInitSpy).not.toHaveBeenCalled();
    expect(res.stderr).toContain('Note: Auto-corrected type "Wall" → "IfcWall"');
    expect(res.stderr).toContain('Note: --type/--storey/--where/--limit do not apply to USD; exporting the whole model.');
  }, 60_000);

  it('filtered isolating formats and tabular formats still run the parsed path (bounding control)', async () => {
    const dir = mkTmpDir();
    const parseSpy = vi.spyOn(IfcParser.prototype, 'parseColumnar');
    const coreInitSpy = vi.spyOn(GeometryProcessor.prototype, 'init');

    const glbOut = join(dir, 'filtered.glb');
    const r1 = await runExport([SAMPLE_IFC4, '--format', 'glb', '--type', 'IfcWall', '--out', glbOut]);
    expect(r1.exited, r1.stderr).toBe(false);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(coreInitSpy).not.toHaveBeenCalled();

    const csvOut = join(dir, 'rows.csv');
    const r2 = await runExport([SAMPLE_IFC4, '--format', 'csv', '--out', csvOut]);
    expect(r2.exited, r2.stderr).toBe(false);
    expect(parseSpy).toHaveBeenCalledTimes(2);
  }, 60_000);
});

describe('direct export edge-case parity with origin/main', () => {
  it('supports .ifczip, IFC2X3, IFC4, IFC4X3, and stdout output for text formats', async () => {
    const dir = mkTmpDir();
    const zipPath = join(dir, 'wall.ifczip');
    writeFileSync(zipPath, makeSingleEntryZip('hello-wall.ifc', readFileSync(SAMPLE_IFC4)));

    const glbFromPlain = join(dir, 'plain.glb');
    const glbFromZip = join(dir, 'zip.glb');
    expect((await runExport([SAMPLE_IFC4, '--format', 'glb', '--out', glbFromPlain])).exited).toBe(false);
    expect((await runExport([zipPath, '--format', 'glb', '--out', glbFromZip])).exited).toBe(false);
    expect(Buffer.compare(readFileSync(glbFromPlain), readFileSync(glbFromZip))).toBe(0);

    // IFC2X3 and IFC4X3
    for (const [label, src] of [['ifc2x3', SAMPLE_IFC2X3], ['ifc4x3', SAMPLE_IFC4X3]] as const) {
      const out = join(dir, `${label}.glb`);
      const res = await runExport([src, '--format', 'glb', '--out', out]);
      expect(res.exited, res.stderr).toBe(false);
      expect(readFileSync(out).byteLength).toBeGreaterThan(0);
    }

    // Stdout output for text formats
    const objStdout = await runExport([SAMPLE_IFC4, '--format', 'obj']);
    expect(objStdout.exited, objStdout.stderr).toBe(false);
    expect(objStdout.stdout).toContain('\nv ');
    const usdStdout = await runExport([SAMPLE_IFC4, '--format', 'usd']);
    expect(usdStdout.exited, usdStdout.stderr).toBe(false);
    expect(usdStdout.stdout.startsWith('#usda 1.0')).toBe(true);
  }, 60_000);

  it('still says that records are missing or that the schema is a draft', async () => {
    const dir = mkTmpDir();
    const step = readFileSync(SAMPLE_IFC4, 'utf8')
      .replace(/FILE_SCHEMA\s*\(\(\s*'[^']*'/, "FILE_SCHEMA(('IFC4X4_DEV_20250101'")
      .replace(/ENDSEC;\s*END-ISO/, "#99999999999=IFCWALL('0000000000000000000099',$,'W',$,$,$,$,$,$);\nENDSEC;\nEND-ISO");
    const input = join(dir, 'short.ifc');
    writeFileSync(input, step);
    const { stderr, exited } = await runExport([input, '--format', 'obj', '--out', join(dir, 'a.obj')]);
    expect(exited).toBe(false);
    const warnings = stderr.split('\n').filter((line) => /schema|scan/.test(line));
    expect(warnings).toEqual([
      expect.stringMatching(/^Warning: .*short\.ifc: scan: skipped 1 record\(s\) with an express id above/),
      expect.stringMatching(/^Warning: .*short\.ifc: schema: FILE_SCHEMA 'IFC4X4_DEV_20250101' is an IFC 4\.4 draft/),
    ]);
  });

  it.each([
    ['a schema name with an escape', (step: string) => step.replace(/FILE_SCHEMA\s*\(\(\s*'[^']*'/, "FILE_SCHEMA(('IFC4\\X\\584_DEV_20250101'"), /schema: FILE_SCHEMA .* is an IFC 4\.4 draft/],
    ['a record with too many attributes', (step: string) => step.replace('DATA;', `DATA;\n#900001=IFCWALL(${Array(257).fill('$').join(',')});`), /record holds more than 256 attributes/],
  ])('gives a model with %s to the parser, which reports it', async (_name, change, message) => {
    const dir = mkTmpDir();
    const input = join(dir, 'odd.ifc');
    writeFileSync(input, change(readFileSync(SAMPLE_IFC4, 'latin1')), 'latin1');
    const parseSpy = vi.spyOn(IfcParser.prototype, 'parseColumnar');
    const said = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')].map((spy) => spy.mockImplementation(() => {}));
    const { stderr } = await runExport([input, '--format', 'glb', '--out', join(dir, 'a.glb')]);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(stderr + said.flatMap((spy) => spy.mock.calls.flat()).join('\n')).toMatch(message);
  });

  it('refuses an empty filter value and leaves an existing output file alone', async () => {
    const dir = mkTmpDir();
    const out = join(dir, 'a.glb');
    writeFileSync(out, 'KEEP');
    const { exited } = await runExport([SAMPLE_IFC4, '--format', 'glb', '--limit', '', '--out', out]);
    expect(exited).toBe(true);
    expect(readFileSync(out, 'utf8')).toBe('KEEP');
  });

  it('refuses damaged, non-STEP, gzip, IFCX, empty, truncated, garbage-DATA, missing, directory, and unwritable inputs identically to main', async () => {
    const dir = mkTmpDir();
    const fEmpty = join(dir, 'empty.ifc'); writeFileSync(fEmpty, '');
    const fNotStep = join(dir, 'notstep.ifc'); writeFileSync(fNotStep, 'hello world\n');
    const fTrunc = join(dir, 'trunc.ifc'); writeFileSync(fTrunc, readFileSync(SAMPLE_IFC4).subarray(0, 500));
    const fNoData = join(dir, 'nodata.ifc'); writeFileSync(fNoData, "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n");
    const fGarbage = join(dir, 'garbage.ifc'); writeFileSync(fGarbage, "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=garbage;\nENDSEC;\nEND-ISO-10303-21;\n");
    const fEmptyData = join(dir, 'emptydata.ifc'); writeFileSync(fEmptyData, "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/* empty */\nENDSEC;\nEND-ISO-10303-21;\n");
    const fQuote = join(dir, 'quote.ifc'); writeFileSync(fQuote, "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('0',$,'it's',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n");
    const fComment = join(dir, 'comment.ifc'); writeFileSync(fComment, "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/* unclosed\nENDSEC;\nEND-ISO-10303-21;\n");
    const fGz = join(dir, 'sample.ifc.gz'); writeFileSync(fGz, gzipSync(readFileSync(SAMPLE_IFC4)));
    const fBadZip = join(dir, 'bad.ifczip'); writeFileSync(fBadZip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));

    const expectedRefusals: Array<[string[], RegExp]> = [
      [[fEmpty, '--format', 'glb', '--out', join(dir, 'o.glb')], /is empty \(0 bytes\)/],
      [[fNotStep, '--format', 'glb', '--out', join(dir, 'o.glb')], /is not a valid IFC\/STEP file/],
      [[fGz, '--format', 'glb', '--out', join(dir, 'o.glb')], /is not a valid IFC\/STEP file/],
      [[SAMPLE_IFCX, '--format', 'glb', '--out', join(dir, 'o.glb')], /is not a valid IFC\/STEP file/],
      [[fBadZip, '--format', 'glb', '--out', join(dir, 'o.glb')], /invalid ZIP structure/],
      [[fTrunc, '--format', 'glb', '--out', join(dir, 'o.glb')], /is truncated: it starts like a STEP file/],
      [[fQuote, '--format', 'glb', '--out', join(dir, 'o.glb')], /is truncated: it starts like a STEP file/],
      [[fComment, '--format', 'glb', '--out', join(dir, 'o.glb')], /is truncated: it starts like a STEP file/],
      [[fNoData, '--format', 'glb', '--out', join(dir, 'o.glb')], /has no DATA section/],
      [[fGarbage, '--format', 'glb', '--out', join(dir, 'o.glb')], /has no record the parser can read in its DATA section/],
      [[fGarbage, '--format', 'ifcx', '--out', join(dir, 'o.ifcx')], /has no record the parser can read in its DATA section/],
      [[fGarbage, '--format', 'hbjson', '--out', join(dir, 'o.hbjson')], /has no record the parser can read in its DATA section/],
      [[fEmptyData, '--format', 'glb', '--out', join(dir, 'o.glb')], /GLB export produced 0 meshes/],
      [[SAMPLE_IFC4, '--format', 'stl', '--out', join(dir, 'o.stl')], /Unknown format: stl/],
      [[SAMPLE_IFC4, '--format', 'glb'], /--out is required for GLB\/glTF export/],
    ];

    for (const [args, pattern] of expectedRefusals) {
      const res = await runExport(args);
      expect(res.exited, `expected exit for ${args.join(' ')}`).toBe(true);
      expect(res.code).toBe(1);
      expect(res.stderr).toMatch(pattern);
    }

    // Empty DATA section still succeeds for ifcx (matches main)
    const emptyIfcxOut = join(dir, 'empty.ifcx');
    const emptyIfcx = await runExport([fEmptyData, '--format', 'ifcx', '--out', emptyIfcxOut]);
    expect(emptyIfcx.exited, emptyIfcx.stderr).toBe(false);
    expect(existsSync(emptyIfcxOut)).toBe(true);

    // Missing file, directory input, and unwritable output path throw fs errors as on main
    await expect(runExport([join(dir, 'missing.ifc'), '--format', 'glb', '--out', join(dir, 'm.glb')])).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(runExport([join(dir, 'missing.ifc'), '--format', 'stl', '--out', join(dir, 'm.stl')])).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(runExport([dir, '--format', 'glb', '--out', join(dir, 'd.glb')])).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(runExport([SAMPLE_IFC4, '--format', 'glb', '--out', join(dir, 'no-such-dir', 'x.glb')])).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);
});
