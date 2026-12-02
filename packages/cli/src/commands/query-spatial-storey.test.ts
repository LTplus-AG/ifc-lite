/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `query --spatial --storey NAME` ignored `--storey`: a name matching no
 * storey printed the whole spatial tree and exited 0, while
 * `query --storey NAME` (no `--spatial`) refuses it. The tree path now
 * resolves the name through the same `resolveStoreys` and narrows to it.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryCommand } from './query.js';

const guid = (n: number): string => `SPAT${String(n).padStart(18, '0')}`;

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('spatial-storey.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#3=IFCBUILDING('${guid(3)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid(4)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('${guid(5)}',$,'Level 2',$,$,$,$,$,.ELEMENT.,3.);
#10=IFCWALL('${guid(10)}',$,'Wall A',$,$,$,$,'TAG-A');
#17=IFCCOLUMN('${guid(17)}',$,'Column C',$,$,$,$,'TAG-C');
#30=IFCRELAGGREGATES('${guid(30)}',$,$,$,#1,(#3));
#31=IFCRELAGGREGATES('${guid(31)}',$,$,$,#3,(#4,#5));
#33=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(33)}',$,$,$,(#10),#4);
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(34)}',$,$,$,(#17),#5);
ENDSEC;
END-ISO-10303-21;
`;

/** Two buildings, each with a storey named "Level 1". */
const DUP_MODEL = MODEL
  .replace('#3=IFCBUILDING(', `#2=IFCBUILDING('${guid(2)}',$,'Building B',$,$,$,$,$,.ELEMENT.,$,$,$);\n#3=IFCBUILDING(`)
  .replace("'Level 2'", "'Level 1'")
  .replace('(#3));', '(#2,#3));')
  .replace('#3,(#4,#5));', `#3,(#4));\n#32=IFCRELAGGREGATES('${guid(32)}',$,$,$,#2,(#5));`);

class ProcessExited extends Error {}

async function run(extra: string[], model: string = MODEL): Promise<{ stdout: string; stderr: string; exited: boolean }> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-spatial-storey-'));
  const path = join(dir, 'm.ifc');
  await writeFile(path, model, 'utf8');
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((c: string) => {
    stdout += c;
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((c: string) => {
    stderr += c;
    return true;
  }) as typeof process.stderr.write);
  vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new ProcessExited();
  }) as never);
  try {
    await queryCommand([path, '--spatial', ...extra]);
    return { stdout, stderr, exited: false };
  } catch (e) {
    if (e instanceof ProcessExited) return { stdout, stderr, exited: true };
    throw e;
  }
}

describe('query --spatial --storey', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([[[]], [['--summary']]])('a storey name that matches nothing is refused (%j)', async (extra) => {
    const r = await run(['--storey', 'Nope', '--json', ...extra]);
    expect(r.exited).toBe(true);
    expect(r.stderr).toContain('Storey "Nope" not found');
    expect(r.stdout).toBe('');
  });

  it('control: a real storey name narrows the tree to that storey', async () => {
    const r = await run(['--storey', 'Level 2', '--json']);
    expect(r.exited).toBe(false);
    const tree = JSON.parse(r.stdout);
    expect(Object.keys(tree)).toEqual(['Level 2']);
    expect(tree['Level 2'].map((e: { name: string }) => e.name)).toEqual(['Column C']);
  });

  it('control: without --storey the whole tree is still printed', async () => {
    const r = await run(['--json']);
    expect(Object.keys(JSON.parse(r.stdout)).sort()).toEqual(['Level 1', 'Level 2']);
  });

  it('storeys sharing a Name stay distinct entries instead of overwriting each other', async () => {
    const r = await run(['--storey', 'Level 1', '--json'], DUP_MODEL);
    expect(r.exited).toBe(false);
    const tree = JSON.parse(r.stdout);
    expect(Object.keys(tree).sort()).toEqual(['Level 1 #4', 'Level 1 #5']);
    expect(tree['Level 1 #4'].map((e: { name: string }) => e.name)).toEqual(['Wall A']);
    expect(tree['Level 1 #5'].map((e: { name: string }) => e.name)).toEqual(['Column C']);
  });

  it('a generated key that equals another storey\'s literal Name does not overwrite it', async () => {
    const model = DUP_MODEL.replace(
      '#30=',
      `#6=IFCBUILDINGSTOREY('${guid(6)}',$,'Level 1 #4',$,$,$,$,$,.ELEMENT.,6.);\n#18=IFCSLAB('${guid(18)}',$,'Slab S',$,$,$,$,'TAG-S');\n#35=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(35)}',$,$,$,(#18),#6);\n#36=IFCRELAGGREGATES('${guid(36)}',$,$,$,#3,(#6));\n#30=`,
    );
    const r = await run(['--json'], model);
    expect(r.exited).toBe(false);
    const tree = JSON.parse(r.stdout);
    expect(Object.keys(tree)).toHaveLength(3);
    const names = Object.values(tree).flatMap((v) => (v as Array<{ name: string }>).map((e) => e.name));
    expect(names.sort()).toEqual(['Column C', 'Slab S', 'Wall A']);
  });
});
