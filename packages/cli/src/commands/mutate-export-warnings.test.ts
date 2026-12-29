/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `mutate` tells the user which values the export did not write as given (#14819). */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mutateCommand } from './mutate.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'East',$,$,$,$,$,.NOTDEFINED.);
#3=IFCPROPERTYSET('0ccccccccccccccccccccc',$,'Common',$,(#5));
#4=IFCRELDEFINESBYPROPERTIES('0ddddddddddddddddddddd',$,$,$,(#1),#3);
#5=IFCPROPERTYSINGLEVALUE('Pieces',$,IFCINTEGER(4),$);
ENDSEC;
END-ISO-10303-21;`;

async function run(...args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-mutate-'));
  let out = '';
  let err = '';
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true; });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true; });
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, SOURCE);
    await mutateCommand([input, '--id', '1', ...args, '--out', output]);
    return { out, err, step: await readFile(output, 'utf-8') };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('ifc-lite mutate reports values it could not write (#14819)', () => {
  it('prints a warning with the element and the property', async () => {
    const { err, step } = await run('--set', 'Common.Pieces=1e21');

    expect(step).toContain("IFCPROPERTYSINGLEVALUE('Pieces',$,$,$)");
    const warning = err.split('\n').filter((line) => line.startsWith('Warning: '));
    expect(warning).toHaveLength(1);
    expect(warning[0]).toContain('#1');
    expect(warning[0]).toContain('Pieces');
  });

  it('gives the same warning in the JSON output', async () => {
    const { out } = await run('--set', 'Common.Pieces=1e21', '--json');

    expect(JSON.parse(out).stats.warnings).toEqual([expect.stringContaining('Pieces')]);
  });

  it('prints none for a value written as given', async () => {
    const { err, step } = await run('--set', 'Common.Pieces=5');

    expect(step).toContain('IFCINTEGER(5)');
    expect(err).not.toContain('Warning: ');
  });
});
