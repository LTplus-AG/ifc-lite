/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209 (CLI spatial reachability):
 * `query --group-by storey`, `--unique storey`, `--storey`, and `--spatial`
 * must attribute a wall listed under disconnected storey A before
 * project-connected storey B to storey B, never falsely reporting it under
 * disconnected storey A.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { queryCommand } from './query.js';

const guid = (n: number): string => `CLIR${String(n).padStart(18, '0')}`;

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('disconnected-storey-cli.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

const STRAY_CONTAINMENT_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('stray-containment-cli.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building Connected',$,$,$,$,$,.ELEMENT.,$,$,$);
#21=IFCBUILDING('${guid(21)}',$,'Building Disconnected',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#14=IFCRELAGGREGATES('${guid(14)}',$,$,$,#21,(#31));
#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(15)}',$,$,$,(#31),#20);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

let tmpDir: string;
let modelPath: string;
let strayPath: string;

async function runQueryJson<T = Record<string, unknown>>(args: string[]): Promise<T> {
  let stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  await queryCommand([...args, '--json']);
  return JSON.parse(stdout) as T;
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-storey-reach-'));
  modelPath = join(tmpDir, 'disconnected-storey.ifc');
  strayPath = join(tmpDir, 'stray-containment.ifc');
  await writeFile(modelPath, MODEL, 'utf8');
  await writeFile(strayPath, STRAY_CONTAINMENT_MODEL, 'utf8');
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CLI query prefers project-connected storey over disconnected storey (#16209)', () => {
  it('groups wall under project-connected Storey B instead of disconnected Storey A', async () => {
    const out = await runQueryJson<Record<string, { count: number }>>([
      modelPath, '--type', 'IfcWall', '--group-by', 'storey',
    ]);
    expect(out).toEqual({ 'Storey B': { count: 1 } });
  });

  it('reports Storey B in --unique storey', async () => {
    const out = await runQueryJson<{ distinctValues: Record<string, number>; totalEntities: number }>([
      modelPath, '--type', 'IfcWall', '--unique', 'storey',
    ]);
    expect(out).toMatchObject({
      distinctValues: { 'Storey B': 1 },
      totalEntities: 1,
    });
  });

  it('does not report the wall under disconnected Storey A in --storey or --spatial', async () => {
    const inA = await runQueryJson<Array<{ name: string }>>([
      modelPath, '--type', 'IfcWall', '--storey', 'Storey A',
    ]);
    expect(inA).toEqual([]);

    const inB = await runQueryJson<Array<{ name: string }>>([
      modelPath, '--type', 'IfcWall', '--storey', 'Storey B',
    ]);
    expect(inB.map((e) => e.name)).toEqual(['Wall 1']);

    const spatial = await runQueryJson<Record<string, Array<{ name: string }>>>([
      modelPath, '--spatial',
    ]);
    expect(spatial['Storey A']).toEqual([]);
    expect(spatial['Storey B'].map((e) => e.name)).toEqual(['Wall 1']);
  });

  it('rejects a storey aggregated under a disconnected building even with a stray containment edge', async () => {
    const grouped = await runQueryJson<Record<string, { count: number }>>([
      strayPath, '--type', 'IfcWall', '--group-by', 'storey',
    ]);
    expect(grouped).toEqual({ 'Storey B': { count: 1 } });

    const inA = await runQueryJson<Array<{ name: string }>>([
      strayPath, '--type', 'IfcWall', '--storey', 'Storey A',
    ]);
    expect(inA).toEqual([]);

    const inB = await runQueryJson<Array<{ name: string }>>([
      strayPath, '--type', 'IfcWall', '--storey', 'Storey B',
    ]);
    expect(inB.map((e) => e.name)).toEqual(['Wall 1']);
  });
});
