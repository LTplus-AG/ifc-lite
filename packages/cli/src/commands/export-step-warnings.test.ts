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

async function run(command: (args: string[]) => Promise<void>, ...args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-export-warnings-'));
  let err = '';
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true; });
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, SOURCE);
    await command([input, ...args, '--out', output]);
    return { warnings: err.split('\n').filter((line) => line.startsWith('Warning: ')), step: await readFile(output, 'utf-8') };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('a quantity IFC4 has no place for (#14882)', () => {
  it.each([
    ['export', () => run(exportCommand, '--format', 'ifc', '--schema', 'IFC4')],
    ['export of one element', () => run(exportCommand, '--format', 'ifc', '--schema', 'IFC4', '--type', 'IfcWall')],
    ['convert', () => run(convertCommand, '--schema', 'IFC4')],
  ])('is left out and named by %s', async (_name, command) => {
    const { warnings, step } = await command();

    expect(step).toContain("FILE_SCHEMA(('IFC4");
    expect(step).not.toContain('IFCQUANTITYNUMBER');
    expect(warnings).toContain(`Warning: ${MESSAGE}`);
  });

  it('stays without a warning in an IFC4X3 file', async () => {
    const { warnings, step } = await run(exportCommand, '--format', 'ifc', '--schema', 'IFC4X3');

    expect(step).toContain("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)");
    expect(warnings).toEqual([]);
  });
});
