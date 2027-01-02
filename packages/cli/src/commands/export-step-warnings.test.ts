/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `export` and `convert` tell the user which quantities an older schema has no place for (#14882). */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { convertCommand } from './convert.js';
import { exportCommand } from './export.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0aaaaaaaaaaaaaaaaaaaaa',$,'P',$,$,$,$,$,$);
#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'East',$,$,$,$,$,.NOTDEFINED.);
#3=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#4=IFCELEMENTQUANTITY('0ccccccccccccccccccccc',$,'Qto_A',$,$,(#3));
#5=IFCRELDEFINESBYPROPERTIES('0ddddddddddddddddddddd',$,$,$,(#2),#4);
ENDSEC;
END-ISO-10303-21;
`;

const MESSAGE = "Quantity 'Ratio' in 'Qto_A' of #2 (0bbbbbbbbbbbbbbbbbbbbb): 0.5 was left out, because IFC4 has no IfcQuantityNumber.";

const RETAINING_WALL_SOURCE = SOURCE.replace(
  "#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'East',$,$,$,$,$,.NOTDEFINED.);",
  "#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'East',$,'Custom',$,$,$,.RETAININGWALL.);",
);
const ENUM_WARNING =
  '1 enum value(s) the target schema does not define were written as .USERDEFINED. but the label slot already held a value, ' +
  'so the member name was not kept: IFCWALL.PredefinedType .RETAININGWALL. (#5365).';

async function run(command: (args: string[]) => Promise<void>, ...args: string[]) {
  return runOn(SOURCE, command, ...args);
}

async function runOn(source: string, command: (args: string[]) => Promise<void>, ...args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-export-warnings-'));
  let err = '';
  const stdoutChunks: Buffer[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdoutChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : Buffer.from(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true; });
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`process.exit(${code})`); }) as never);
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, source);
    await command([input, ...args, '--out', output]);
    const bytes = await readFile(output);
    return {
      warnings: err.split('\n').filter((line) => line.startsWith('Warning: ')),
      step: bytes.toString('utf-8'),
      bytes,
      stdout: Buffer.concat(stdoutChunks),
      exitCalls: exit.mock.calls.length,
    };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    exit.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('a quantity IFC4 has no place for (#14882)', () => {
  it.each([
    ['export', () => run(exportCommand, '--format', 'ifc', '--schema', 'IFC4')],
    ['export of one element', () => run(exportCommand, '--format', 'ifc', '--schema', 'IFC4', '--type', 'IfcWall')],
    ['export --format step', () => run(exportCommand, '--format', 'step', '--schema', 'IFC4')],
    ['convert', () => run(convertCommand, '--schema', 'IFC4')],
  ])('is left out and named by %s', async (_name, command) => {
    const { warnings, step, exitCalls } = await command();

    expect(exitCalls).toBe(0);
    expect(step).toContain("FILE_SCHEMA(('IFC4");
    expect(step).not.toContain('IFCQUANTITYNUMBER');
    expect(warnings).toContain(`Warning: ${MESSAGE}`);
  });

  it.each(['ifc', 'step'] as const)('stays without a warning in an IFC4X3 file (--format %s)', async (format) => {
    const { warnings, step, exitCalls } = await run(exportCommand, '--format', format, '--schema', 'IFC4X3');

    expect(exitCalls).toBe(0);
    expect(step).toContain("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)");
    expect(warnings).toEqual([]);
  });
});

describe('export --format step reports Rust exporter warnings (#14870, #14882)', () => {
  it('writes the same bytes as exportStep while printing warnings to stderr (file and stdout)', async () => {
    const fileRun = await run(exportCommand, '--format', 'step', '--schema', 'IFC4');
    expect(fileRun.exitCalls).toBe(0);
    expect(fileRun.warnings).toContain(`Warning: ${MESSAGE}`);

    const dir = await mkdtemp(join(tmpdir(), 'ifc-step-stdout-'));
    let err = '';
    const stdoutChunks: Buffer[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : Buffer.from(chunk));
      return true;
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true; });
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`process.exit(${code})`); }) as never);
    try {
      const input = join(dir, 'input.ifc');
      await writeFile(input, SOURCE);
      await exportCommand([input, '--format', 'step', '--schema', 'IFC4']);
      const stdoutBytes = Buffer.concat(stdoutChunks);
      const stderrWarnings = err.split('\n').filter((line) => line.startsWith('Warning: '));

      expect(exit).not.toHaveBeenCalled();
      expect(stderrWarnings).toContain(`Warning: ${MESSAGE}`);
      expect(stdoutBytes.toString('utf-8')).not.toContain('Warning:');
      expect(stdoutBytes.equals(fileRun.bytes)).toBe(true);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      exit.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }

    const { IfcAPI } = await import('@ifc-lite/wasm/extras');
    const api = new IfcAPI();
    try {
      const baseline = api.exportStep(new TextEncoder().encode(SOURCE), 'IFC4', undefined, '');
      expect(fileRun.bytes.equals(Buffer.from(baseline))).toBe(true);
    } finally {
      api.free();
    }
  });

  it('prints warnings on the filtered parsed path too (--type)', async () => {
    const { warnings, step, exitCalls } = await runOn(
      RETAINING_WALL_SOURCE,
      exportCommand,
      '--format',
      'step',
      '--schema',
      'IFC4',
      '--type',
      'IfcWall',
    );

    expect(exitCalls).toBe(0);
    expect(step).toContain("FILE_SCHEMA(('IFC4");
    expect(step).toContain("#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'East',$,'Custom',$,$,$,.USERDEFINED.);");
    expect(warnings).toContain(`Warning: ${ENUM_WARNING}`);
  });
});
