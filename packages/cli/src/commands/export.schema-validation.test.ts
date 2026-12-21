/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportCommand } from './export.js';
import { convertCommand } from './convert.js';
import { mergeCommand } from './merge.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_IFC4 = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');
const SAMPLE_IFC2X3 = join(__dirname, '../../../georef-check/fixtures/clean-ifc2x3-epset.ifc');
const SAMPLE_IFCX = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifcx');
const BAD_SCHEMA_CASES: ReadonlyArray<readonly [readonly string[], 'valueless' | 'empty' | 'invalid']> = [
  [['--schema', 'BOGUS_SCHEMA'], 'invalid'],
  [['--schema', ''], 'empty'],
  [['--schema', '   '], 'invalid'],
  [['--schema', 'IFCX'], 'invalid'],
  [['--schema'], 'valueless'],
];
const dirs: string[] = [];
const outFile = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ifclite-export-schema-'));
  dirs.push(dir);
  return join(dir, name);
};
const schemaLine = (path: string): string => readFileSync(path, 'utf-8').split('\n').find((l) => l.startsWith('FILE_SCHEMA(')) ?? '';

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CLI --format ifc --schema runtime validation', () => {
  it('refuses invalid, blank, and valueless --schema on export (--format ifc/step), convert, and merge before writing output', async () => {
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write);
    vi.spyOn(process, 'exit').mockImplementation((): never => { throw new Error('EXIT'); });

    for (const [extra, kind] of BAD_SCHEMA_CASES) {
      for (const format of ['ifc', 'step'] as const) {
        for (const filter of [[], ['--type', 'IFCWALL']]) {
          stderr = '';
          const out = outFile(`nope-${format}.ifc`);
          await expect(exportCommand([SAMPLE_IFC4, '--format', format, ...filter, '--out', out, ...extra])).rejects.toThrow('EXIT');
          expect(existsSync(out)).toBe(false);
          expect(stderr).toContain(kind === 'valueless' ? '--schema requires a value' : 'unsupported target schema');
        }
      }

      for (const input of [SAMPLE_IFC4, SAMPLE_IFCX]) {
        stderr = '';
        const out = outFile('nope-convert.ifc');
        await expect(convertCommand([input, '--out', out, ...extra])).rejects.toThrow('EXIT');
        expect(existsSync(out)).toBe(false);
        if (kind === 'invalid') {
          expect(stderr).toMatch(/Invalid schema:.*unsupported target schema/);
        } else {
          expect(stderr).toContain('--schema is required');
        }
      }

      stderr = '';
      const outMerge = outFile('nope-merge.ifc');
      await expect(mergeCommand([SAMPLE_IFC2X3, SAMPLE_IFC4, '--out', outMerge, ...extra])).rejects.toThrow('EXIT');
      expect(existsSync(outMerge)).toBe(false);
      expect(stderr).toContain(
        kind === 'valueless'
          ? '--schema requires a value'
          : '--schema must be one of: IFC2X3, IFC4, IFC4X3, IFC5',
      );
    }
  });

  it('exports valid targets (incl. IFC4X3_ADD2 and IFC5) on full and filtered CLI runs and preserves implicit source bytes', async () => {
    const outImplicit = outFile('implicit.ifc');
    await exportCommand([SAMPLE_IFC2X3, '--format', 'ifc', '--out', outImplicit]);
    expect(Buffer.compare(readFileSync(outImplicit), readFileSync(SAMPLE_IFC2X3))).toBe(0);

    const outFull4x3 = outFile('full-4x3.ifc');
    await exportCommand([SAMPLE_IFC2X3, '--format', 'ifc', '--schema', 'IFC4X3_ADD2', '--out', outFull4x3]);
    expect(schemaLine(outFull4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");

    const outFiltered4x3 = outFile('filtered-4x3.ifc');
    await exportCommand([SAMPLE_IFC4, '--format', 'ifc', '--type', 'IFCWALL', '--schema', 'IFC4X3_ADD2', '--out', outFiltered4x3]);
    expect(schemaLine(outFiltered4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");

    const outFull2x3 = outFile('full-2x3.ifc');
    await exportCommand([SAMPLE_IFC4, '--format', 'ifc', '--schema', 'IFC2X3', '--out', outFull2x3]);
    expect(schemaLine(outFull2x3)).toBe("FILE_SCHEMA(('IFC2X3'));");

    const outIfc5 = outFile('full-ifc5.ifc');
    await exportCommand([SAMPLE_IFC4, '--format', 'ifc', '--schema', 'IFC5', '--out', outIfc5]);
    expect(schemaLine(outIfc5)).toBe("FILE_SCHEMA(('IFC5'));");

    const outConvert = outFile('convert-4x3.ifc');
    await convertCommand([SAMPLE_IFC2X3, '--schema', 'IFC4X3_ADD2', '--out', outConvert]);
    expect(schemaLine(outConvert)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");

    const outMerge = outFile('merge-4x3.ifc');
    await mergeCommand([SAMPLE_IFC2X3, SAMPLE_IFC4, '--schema', 'IFC4X3_ADD2', '--out', outMerge]);
    expect(schemaLine(outMerge)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
  }, 60_000);

  it('writes requested IFC4 revisions and converts cross-family targets from native IFCX', async () => {
    const outIfc4Rev = outFile('native-revision.ifc');
    await convertCommand([SAMPLE_IFCX, '--schema', 'ifc4_add2_tc1', '--out', outIfc4Rev]);
    expect(schemaLine(outIfc4Rev)).toBe("FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    expect(readFileSync(outIfc4Rev, 'utf-8')).toContain('=IFCWALL(');

    const outIfc4x3 = outFile('native-ifc4x3.ifc');
    await convertCommand([SAMPLE_IFCX, '--schema', 'IFC4X3', '--out', outIfc4x3]);
    expect(schemaLine(outIfc4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(readFileSync(outIfc4x3, 'utf-8')).toContain('=IFCWALL(');

    const outIfc4x3Add2 = outFile('native-ifc4x3-add2.ifc');
    await convertCommand([SAMPLE_IFCX, '--schema', 'ifc4x3_add2', '--out', outIfc4x3Add2]);
    expect(schemaLine(outIfc4x3Add2)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(readFileSync(outIfc4x3Add2, 'utf-8')).toContain('=IFCWALL(');

    const outIfc2x3Tc1 = outFile('native-ifc2x3-tc1.ifc');
    await convertCommand([SAMPLE_IFCX, '--schema', 'ifc2x3_tc1', '--out', outIfc2x3Tc1]);
    expect(schemaLine(outIfc2x3Tc1)).toBe("FILE_SCHEMA(('IFC2X3_TC1'));");
    const native2x3 = readFileSync(outIfc2x3Tc1, 'utf-8');
    expect(native2x3).toContain('=IFCWALL(');
    expect(native2x3).toContain('=IFCFACEBASEDSURFACEMODEL(');
    expect(native2x3).not.toContain('IFCTRIANGULATEDFACESET');
  }, 60_000);

  it('preserves authored headers on same-family STEP-backed IFCX conversions and applies explicit targets cross-family (IFC4 and IFC2X3)', async () => {
    const ifcx4 = outFile('step-backed-ifc4.ifcx');
    await convertCommand([SAMPLE_IFC4, '--schema', 'IFC5', '--out', ifcx4]);

    const out4Same = outFile('step-backed-ifc4-same.ifc');
    await convertCommand([ifcx4, '--schema', 'ifc4_add2_tc1', '--out', out4Same]);
    expect(schemaLine(out4Same)).toBe("FILE_SCHEMA(('IFC4'));");
    expect(readFileSync(out4Same, 'utf-8')).toContain('=IFCWALL(');

    const out4To4x3 = outFile('step-backed-ifc4-to-4x3.ifc');
    await convertCommand([ifcx4, '--schema', 'IFC4X3_ADD2', '--out', out4To4x3]);
    expect(schemaLine(out4To4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(readFileSync(out4To4x3, 'utf-8')).toContain('=IFCWALL(');

    const out4To2x3 = outFile('step-backed-ifc4-to-2x3.ifc');
    await convertCommand([ifcx4, '--schema', 'ifc2x3_tc1', '--out', out4To2x3]);
    expect(schemaLine(out4To2x3)).toBe("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(readFileSync(out4To2x3, 'utf-8')).toContain('=IFCWALL(');

    const ifc4x1Input = outFile('hello-wall-ifc4x1.ifc');
    writeFileSync(
      ifc4x1Input,
      readFileSync(SAMPLE_IFC4, 'utf-8').replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC4X1'));"),
      'utf-8',
    );
    const ifcx4x1 = outFile('step-backed-ifc4x1.ifcx');
    await convertCommand([ifc4x1Input, '--schema', 'IFC5', '--out', ifcx4x1]);
    const out4x1Same = outFile('step-backed-ifc4x1-same.ifc');
    await convertCommand([ifcx4x1, '--schema', 'IFC4', '--out', out4x1Same]);
    expect(schemaLine(out4x1Same)).toBe("FILE_SCHEMA(('IFC4X1'));");
    expect(readFileSync(out4x1Same, 'utf-8')).toContain('=IFCWALL(');

    const ifcx2x3 = outFile('step-backed-ifc2x3.ifcx');
    await convertCommand([SAMPLE_IFC2X3, '--schema', 'IFC5', '--out', ifcx2x3]);

    const out2x3Same = outFile('step-backed-ifc2x3-same.ifc');
    await convertCommand([ifcx2x3, '--schema', 'ifc2x3_tc1', '--out', out2x3Same]);
    expect(schemaLine(out2x3Same)).toBe("FILE_SCHEMA(('IFC2X3'));");
    expect(readFileSync(out2x3Same, 'utf-8')).toContain('=IFCBUILDINGELEMENTPROXY(');

    const out2x3To4 = outFile('step-backed-ifc2x3-to-4.ifc');
    await convertCommand([ifcx2x3, '--schema', 'ifc4_add2_tc1', '--out', out2x3To4]);
    expect(schemaLine(out2x3To4)).toBe("FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    expect(readFileSync(out2x3To4, 'utf-8')).toContain('=IFCBUILDINGELEMENTPROXY(');

    const out2x3To4x3 = outFile('step-backed-ifc2x3-to-4x3.ifc');
    await convertCommand([ifcx2x3, '--schema', 'IFC4X3_ADD2', '--out', out2x3To4x3]);
    expect(schemaLine(out2x3To4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(readFileSync(out2x3To4x3, 'utf-8')).toContain('=IFCBUILDINGELEMENTPROXY(');

    const ifc2x3Tc1Input = outFile('clean-ifc2x3-tc1.ifc');
    writeFileSync(
      ifc2x3Tc1Input,
      readFileSync(SAMPLE_IFC2X3, 'utf-8').replace("FILE_SCHEMA(('IFC2X3'));", "FILE_SCHEMA(('IFC2X3_TC1'));"),
      'utf-8',
    );
    const ifcx2x3Tc1 = outFile('step-backed-ifc2x3-tc1.ifcx');
    await convertCommand([ifc2x3Tc1Input, '--schema', 'IFC5', '--out', ifcx2x3Tc1]);
    const out2x3Tc1Same = outFile('step-backed-ifc2x3-tc1-same.ifc');
    await convertCommand([ifcx2x3Tc1, '--schema', 'IFC2X3', '--out', out2x3Tc1Same]);
    expect(schemaLine(out2x3Tc1Same)).toBe("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(readFileSync(out2x3Tc1Same, 'utf-8')).toContain('=IFCBUILDINGELEMENTPROXY(');
  }, 60_000);

  it('preserves explicit same-family revision when FILE_SCHEMA is absent while keeping verbatim round-trip when present', async () => {
    const outSameFamily = outFile('same-family-roundtrip.ifc');
    await exportCommand([SAMPLE_IFC4, '--format', 'ifc', '--schema', 'IFC4_ADD2_TC1', '--out', outSameFamily]);
    expect(Buffer.compare(readFileSync(outSameFamily), readFileSync(SAMPLE_IFC4))).toBe(0);
    expect(schemaLine(outSameFamily)).toBe("FILE_SCHEMA(('IFC4'));");

    const withoutFileSchema = readFileSync(SAMPLE_IFC4, 'utf-8').replace(/^FILE_SCHEMA\([^\n]*\r?\n/m, '');
    expect(withoutFileSchema).not.toContain('FILE_SCHEMA(');
    const noSchemaInput = outFile('hello-wall-no-file-schema.ifc');
    writeFileSync(noSchemaInput, withoutFileSchema, 'utf-8');

    const outNoSchemaFull = outFile('no-schema-full-tc1.ifc');
    await exportCommand([noSchemaInput, '--format', 'ifc', '--schema', 'IFC4_ADD2_TC1', '--out', outNoSchemaFull]);
    expect(schemaLine(outNoSchemaFull)).toBe("FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    expect(readFileSync(outNoSchemaFull, 'utf-8')).toContain('IFCWALL');

    const outNoSchemaFiltered = outFile('no-schema-filtered-tc1.ifc');
    await exportCommand([noSchemaInput, '--format', 'ifc', '--type', 'IFCWALL', '--schema', 'IFC4_ADD2_TC1', '--out', outNoSchemaFiltered]);
    expect(schemaLine(outNoSchemaFiltered)).toBe("FILE_SCHEMA(('IFC4_ADD2_TC1'));");
  }, 60_000);
});
