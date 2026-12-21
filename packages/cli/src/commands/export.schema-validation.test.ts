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
  it('refuses invalid, blank, and valueless --schema on both full and filtered exports before writing output', async () => {
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write);
    vi.spyOn(process, 'exit').mockImplementation((): never => { throw new Error('EXIT'); });
    for (const extra of [['--schema', 'BOGUS_SCHEMA'], ['--schema', ''], ['--schema', '   '], ['--schema', 'IFCX'], ['--schema']]) {
      for (const filter of [[], ['--type', 'IFCWALL']]) {
        stderr = '';
        const out = outFile('nope.ifc');
        await expect(exportCommand([SAMPLE_IFC4, '--format', 'ifc', ...filter, '--out', out, ...extra])).rejects.toThrow('EXIT');
        expect(existsSync(out)).toBe(false);
        expect(stderr).toMatch(/unsupported target schema|--schema requires a value/);
      }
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

  it('writes the requested IFC4 revision when converting native IFCX', async () => {
    const source = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifcx');
    const out = outFile('native-revision.ifc');
    await convertCommand([source, '--schema', 'ifc4_add2_tc1', '--out', out]);
    expect(schemaLine(out)).toBe("FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    expect(readFileSync(out, 'utf8')).toContain('=IFCWALL(');
  });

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
