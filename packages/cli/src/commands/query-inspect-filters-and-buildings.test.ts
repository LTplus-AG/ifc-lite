/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { queryCommand } from './query.js';

const guid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(22 - prefix.length, '0')}`;

const TWO_STOREY_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('inspect-filters.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('${guid('ST1', 3)}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCBUILDINGSTOREY('${guid('ST2', 4)}',$,'L2',$,$,$,$,$,.ELEMENT.,3.);
#5=IFCRELAGGREGATES('${guid('AG1', 5)}',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('${guid('AG2', 6)}',$,$,$,#2,(#3,#4));
#10=IFCWALL('${guid('WL1', 10)}',$,'Wall L1',$,$,$,$,$,.STANDARD.);
#11=IFCWALL('${guid('WL2', 11)}',$,'Wall L2',$,$,$,$,$,.STANDARD.);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT1', 12)}',$,$,$,(#10),#3);
#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT2', 13)}',$,$,$,(#11),#4);
#20=IFCPROPERTYSET('${guid('PS1', 20)}',$,'P',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('Zone',$,IFCLABEL('A'),$);
#22=IFCPROPERTYSET('${guid('PS2', 22)}',$,'P_L1Only',$,(#23));
#23=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('L1Tag'),$);
#24=IFCRELDEFINESBYPROPERTIES('${guid('RP1', 24)}',$,$,$,(#10),#20);
#25=IFCRELDEFINESBYPROPERTIES('${guid('RP2', 25)}',$,$,$,(#10),#22);
#26=IFCQUANTITYLENGTH('LenL1',$,$,5.0,$);
#27=IFCELEMENTQUANTITY('${guid('QT1', 27)}',$,'Q_L1Only',$,$,(#26));
#28=IFCRELDEFINESBYPROPERTIES('${guid('RQ1', 28)}',$,$,$,(#10),#27);
#30=IFCPROPERTYSET('${guid('PS3', 30)}',$,'P',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Zone',$,IFCLABEL('B'),$);
#32=IFCPROPERTYSET('${guid('PS4', 32)}',$,'P_L2Only',$,(#33));
#33=IFCPROPERTYSINGLEVALUE('Secret',$,IFCLABEL('L2Secret'),$);
#34=IFCRELDEFINESBYPROPERTIES('${guid('RP3', 34)}',$,$,$,(#11),#30);
#35=IFCRELDEFINESBYPROPERTIES('${guid('RP4', 35)}',$,$,$,(#11),#32);
#36=IFCQUANTITYAREA('AreaL2',$,$,9.0,$);
#37=IFCELEMENTQUANTITY('${guid('QT2', 37)}',$,'Q_L2Only',$,$,(#36));
#38=IFCRELDEFINESBYPROPERTIES('${guid('RQ2', 38)}',$,$,$,(#11),#37);
ENDSEC;
END-ISO-10303-21;
`;

function buildLargeSampleModel(): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('sample-after-filter.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Proj',$,$,$,$,$,$);`,
    `#2=IFCBUILDING('${guid('BLD', 2)}',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#3=IFCBUILDINGSTOREY('${guid('ST1', 3)}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`,
    `#4=IFCBUILDINGSTOREY('${guid('ST2', 4)}',$,'L2',$,$,$,$,$,.ELEMENT.,3.);`,
    `#5=IFCRELAGGREGATES('${guid('AG1', 5)}',$,$,$,#1,(#2));`,
    `#6=IFCRELAGGREGATES('${guid('AG2', 6)}',$,$,$,#2,(#3,#4));`,
  ];
  const l2WallIds: string[] = [];
  for (let i = 0; i < 55; i++) {
    const id = 100 + i;
    lines.push(`#${id}=IFCWALL('${guid('W2X', id)}',$,'L2 Wall ${i}',$,$,$,$,$,.STANDARD.);`);
    l2WallIds.push(`#${id}`);
  }
  lines.push(`#200=IFCWALL('${guid('W1X', 200)}',$,'L1 Wall',$,$,$,$,$,.STANDARD.);`);
  lines.push(`#201=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT2', 201)}',$,$,$,(${l2WallIds.join(',')}),#4);`);
  lines.push(`#202=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT1', 202)}',$,$,$,(#200),#3);`);
  lines.push(`#203=IFCPROPERTYSINGLEVALUE('Marker',$,IFCLABEL('Found'),$);`);
  lines.push(`#204=IFCPROPERTYSET('${guid('PSM', 204)}',$,'P_L1Marker',$,(#203));`);
  lines.push(`#205=IFCRELDEFINESBYPROPERTIES('${guid('RPM', 205)}',$,$,$,(#200),#204);`);
  lines.push('ENDSEC;');
  lines.push('END-ISO-10303-21;');
  return lines.join('\n') + '\n';
}

const SAME_NAME_BUILDINGS_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('same-buildings.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Proj',$,$,$,$,$,$);
#10=IFCBUILDING('${guid('BLD', 10)}',$,'Block',$,$,$,$,$,.ELEMENT.,$,$,$);
#20=IFCBUILDING('${guid('BLD', 20)}',$,'Block',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCRELAGGREGATES('${guid('AGG', 30)}',$,$,$,#1,(#10,#20));
#40=IFCWALL('${guid('WAL', 40)}',$,'Wall 1',$,$,$,$,$,.STANDARD.);
#41=IFCDOOR('${guid('DOR', 41)}',$,'Door 2',$,$,$,$,$,$,$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT1', 50)}',$,$,$,(#40),#10);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT2', 51)}',$,$,$,(#41),#20);
ENDSEC;
END-ISO-10303-21;
`;

const FALLBACK_COLLISION_BUILDINGS_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('fallback-buildings.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Proj',$,$,$,$,$,$);
#10=IFCBUILDING('${guid('BLD', 10)}',$,'',$,$,$,$,$,.ELEMENT.,$,$,$);
#20=IFCBUILDING('${guid('BLD', 20)}',$,'Building #10',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCRELAGGREGATES('${guid('AGG', 30)}',$,$,$,#1,(#10,#20));
#40=IFCWALL('${guid('WAL', 40)}',$,'Wall 1',$,$,$,$,$,.STANDARD.);
#41=IFCDOOR('${guid('DOR', 41)}',$,'Door 2',$,$,$,$,$,$,$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT1', 50)}',$,$,$,(#40),#10);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT2', 51)}',$,$,$,(#41),#20);
ENDSEC;
END-ISO-10303-21;
`;

const LITERAL_SUFFIX_COLLISION_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('literal-suffix-buildings.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Proj',$,$,$,$,$,$);
#10=IFCBUILDING('${guid('BLD', 10)}',$,'Block',$,$,$,$,$,.ELEMENT.,$,$,$);
#20=IFCBUILDING('${guid('BLD', 20)}',$,'Block',$,$,$,$,$,.ELEMENT.,$,$,$);
#25=IFCBUILDING('${guid('BLD', 25)}',$,'Block #10',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCRELAGGREGATES('${guid('AGG', 30)}',$,$,$,#1,(#10,#20,#25));
#40=IFCWALL('${guid('WAL', 40)}',$,'Wall 1',$,$,$,$,$,.STANDARD.);
#41=IFCDOOR('${guid('DOR', 41)}',$,'Door 2',$,$,$,$,$,$,$);
#42=IFCSLAB('${guid('SLB', 42)}',$,'Slab 3',$,$,$,$,$,.FLOOR.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT1', 50)}',$,$,$,(#40),#10);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT2', 51)}',$,$,$,(#41),#20);
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT3', 52)}',$,$,$,(#42),#25);
ENDSEC;
END-ISO-10303-21;
`;

class ProcessExited extends Error {}

async function runQuery(args: string[]): Promise<{ stdout: string; stderr: string; exited: boolean }> {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write);
  vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new ProcessExited();
  }) as never);

  try {
    await queryCommand(args);
    return { stdout, stderr, exited: false };
  } catch (err) {
    if (err instanceof ProcessExited) return { stdout, stderr, exited: true };
    throw err;
  }
}

describe('query inspection modes respect --storey, --select, and --where (#15576)', () => {
  let dir = '';
  let twoStoreyFile = '';
  let largeSampleFile = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-query-inspect-'));
    twoStoreyFile = join(dir, 'two-storey.ifc');
    largeSampleFile = join(dir, 'large-sample.ifc');
    await writeFile(twoStoreyFile, TWO_STOREY_MODEL, 'utf8');
    await writeFile(largeSampleFile, buildLargeSampleModel(), 'utf8');
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('--unique honors --storey, --where, and --select', async () => {
    const byStorey = await runQuery([twoStoreyFile, '--type', 'IfcWall', '--storey', 'L1', '--unique', 'storey', '--json']);
    expect(byStorey.exited, byStorey.stderr).toBe(false);
    expect(JSON.parse(byStorey.stdout)).toEqual({
      property: 'storey',
      distinctValues: { L1: 1 },
      totalEntities: 1,
    });
    vi.restoreAllMocks();

    const byWhere = await runQuery([twoStoreyFile, '--type', 'IfcWall', '--where', 'P.Zone=A', '--unique', 'P.Zone', '--json']);
    expect(byWhere.exited, byWhere.stderr).toBe(false);
    expect(JSON.parse(byWhere.stdout)).toEqual({
      property: 'P.Zone',
      distinctValues: { A: 1 },
      totalEntities: 1,
    });
    vi.restoreAllMocks();

    const bySelect = await runQuery([twoStoreyFile, '--type', 'IfcWall', '--select', 'IfcWall, P.Zone=A', '--unique', 'storey', '--json']);
    expect(bySelect.exited, bySelect.stderr).toBe(false);
    expect(JSON.parse(bySelect.stdout)).toEqual({
      property: 'storey',
      distinctValues: { L1: 1 },
      totalEntities: 1,
    });
    vi.restoreAllMocks();

    const empty = await runQuery([twoStoreyFile, '--type', 'IfcWall', '--storey', 'L1', '--where', 'P.Zone=B', '--unique', 'storey', '--json']);
    expect(empty.exited, empty.stderr).toBe(false);
    expect(JSON.parse(empty.stdout)).toEqual({
      property: 'storey',
      distinctValues: {},
      totalEntities: 0,
    });
  });

  it('--property-names honors --storey, --where, and --select without leaking excluded properties', async () => {
    for (const filterArgs of [
      ['--storey', 'L1'],
      ['--where', 'P.Zone=A'],
      ['--select', 'IfcWall, P.Zone=A'],
    ]) {
      const res = await runQuery([twoStoreyFile, '--type', 'IfcWall', ...filterArgs, '--property-names', '--json']);
      expect(res.exited, res.stderr).toBe(false);
      const parsed = JSON.parse(res.stdout) as { availableProperties: Record<string, unknown> };
      expect(Object.keys(parsed.availableProperties)).toContain('P_L1Only');
      expect(Object.keys(parsed.availableProperties)).not.toContain('P_L2Only');
      vi.restoreAllMocks();
    }
  });

  it('--quantity-names honors --storey, --where, and --select without leaking excluded quantities', async () => {
    for (const filterArgs of [
      ['--storey', 'L1'],
      ['--where', 'P.Zone=A'],
      ['--select', 'IfcWall, P.Zone=A'],
    ]) {
      const res = await runQuery([twoStoreyFile, '--type', 'IfcWall', ...filterArgs, '--quantity-names', '--json']);
      expect(res.exited, res.stderr).toBe(false);
      const parsed = JSON.parse(res.stdout) as { availableQuantities: Record<string, unknown> };
      expect(Object.keys(parsed.availableQuantities)).toContain('Q_L1Only');
      expect(Object.keys(parsed.availableQuantities)).not.toContain('Q_L2Only');
      vi.restoreAllMocks();
    }
  });

  it('filters before applying the 50-entity inspection sample limit', async () => {
    const res = await runQuery([largeSampleFile, '--type', 'IfcWall', '--storey', 'L1', '--property-names', '--json']);
    expect(res.exited, res.stderr).toBe(false);
    const parsed = JSON.parse(res.stdout) as { availableProperties: Record<string, unknown> };
    expect(Object.keys(parsed.availableProperties)).toContain('P_L1Marker');
  });
});

describe('query --spatial disambiguates same-named buildings without storeys (#15577)', () => {
  let dir = '';
  let sameNameFile = '';
  let fallbackCollisionFile = '';
  let literalSuffixFile = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-query-spatial-buildings-'));
    sameNameFile = join(dir, 'same-buildings.ifc');
    fallbackCollisionFile = join(dir, 'fallback-buildings.ifc');
    literalSuffixFile = join(dir, 'literal-suffix-buildings.ifc');
    await writeFile(sameNameFile, SAME_NAME_BUILDINGS_MODEL, 'utf8');
    await writeFile(fallbackCollisionFile, FALLBACK_COLLISION_BUILDINGS_MODEL, 'utf8');
    await writeFile(literalSuffixFile, LITERAL_SUFFIX_COLLISION_MODEL, 'utf8');
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves both same-named buildings and their contents in --spatial --summary --json and plain --spatial', async () => {
    const summaryRes = await runQuery([sameNameFile, '--spatial', '--summary', '--json']);
    expect(summaryRes.exited, summaryRes.stderr).toBe(false);
    expect(JSON.parse(summaryRes.stdout)).toEqual({
      'Block #10': { IfcWall: 1 },
      'Block #20': { IfcDoor: 1 },
    });
    vi.restoreAllMocks();

    const treeRes = await runQuery([sameNameFile, '--spatial', '--json']);
    expect(treeRes.exited, treeRes.stderr).toBe(false);
    const tree = JSON.parse(treeRes.stdout) as Record<string, Array<{ name: string }>>;
    expect(Object.keys(tree).sort()).toEqual(['Block #10', 'Block #20']);
    expect(tree['Block #10'].map(e => e.name)).toEqual(['Wall 1']);
    expect(tree['Block #20'].map(e => e.name)).toEqual(['Door 2']);
  });

  it('disambiguates a fallback building name colliding with another building literal Name', async () => {
    const res = await runQuery([fallbackCollisionFile, '--spatial', '--json']);
    expect(res.exited, res.stderr).toBe(false);
    const tree = JSON.parse(res.stdout) as Record<string, Array<{ name: string }>>;
    expect(Object.keys(tree).sort()).toEqual(['Building #10 #10', 'Building #10 #20']);
    const names = Object.values(tree).flatMap(items => items.map(e => e.name)).sort();
    expect(names).toEqual(['Door 2', 'Wall 1']);
  });

  it('disambiguates when a generated #id suffix collides with a third building literal Name', async () => {
    const res = await runQuery([literalSuffixFile, '--spatial', '--json']);
    expect(res.exited, res.stderr).toBe(false);
    const tree = JSON.parse(res.stdout) as Record<string, Array<{ name: string }>>;
    expect(Object.keys(tree)).toHaveLength(3);
    const names = Object.values(tree).flatMap(items => items.map(e => e.name)).sort();
    expect(names).toEqual(['Door 2', 'Slab 3', 'Wall 1']);
  });
});
