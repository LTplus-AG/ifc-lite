/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { loadIfcBytes } from '../loader.js';
import { mutateCommand } from './mutate.js';
import { queryCommand } from './query.js';

const walls = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'East',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'West',$,$,$,$,$,.NOTDEFINED.);
#3=IFCPROPERTYSET('0ccccccccccccccccccccc',$,'Custom',$,(#5));
#4=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Custom',$,(#6));
#5=IFCPROPERTYSINGLEVALUE('Code',$,IFCIDENTIFIER('001'),$);
#6=IFCPROPERTYSINGLEVALUE('Code',$,IFCIDENTIFIER('1'),$);
#7=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#3);
#8=IFCRELDEFINESBYPROPERTIES('0fffffffffffffffffffff',$,$,$,(#2),#4);
ENDSEC;
END-ISO-10303-21;`;

it.each([
  ['Custom.Code=001', 'East', ['Chosen', 'West']],
  ['Custom.Code!=001', 'West', ['East', 'Chosen']],
] as const)('mutate writes only the wall selected by query for %s', async (where, selected, names) => {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-mutate-where-'));
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, walls);
    const args = [input, '--type', 'IfcWall', '--where', where, '--json'];
    let json = '';
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { json += String(chunk); return true; });
    try {
      await queryCommand(args);
      expect(JSON.parse(json)).toMatchObject([{ name: selected }]);
      await mutateCommand([...args, '--set', 'Name=Chosen', '--out', output]);
    } finally {
      stdout.mockRestore();
    }
    const { entities } = await loadIfcBytes(await readFile(output), 'mutated');
    expect([entities.getName(1), entities.getName(2)]).toEqual(names);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
