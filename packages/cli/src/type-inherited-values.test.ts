/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A value defined on an element's type (`IfcRelDefinesByType` -> the type's
 * `HasPropertySets`, `IfcElementQuantity` included) is part of what the
 * element carries. `export`/`schedule` columns, `query --where`/`--sum` and
 * `props` read the occurrence only, so such a value came out empty (#12373).
 *
 * Fixture: W1 is typed, overrides only `P.A` and the `Length` quantity, and
 * inherits the rest; W2 has no type; W3 is typed and carries nothing itself; W4's type holds a quantity set only.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { exportCommand } from './commands/export.js';
import { queryCommand } from './commands/query.js';
import { propsCommand } from './commands/props.js';
import { scheduleCommand } from './commands/schedule.js';
import { createHeadlessContext } from './loader.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUILDING_ARCHITECTURE = join(__dirname, '../../../tests/models/buildingsmart/Building-Architecture.ifc');

const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('inh.ifc','2026-12-03T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#20=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#21=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#22=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#23=IFCUNITASSIGNMENT((#20,#21,#22));
#24=IFCPROJECT('0000000000000000000001',#5,'Prj',$,$,$,$,$,#23);
#40=IFCWALL('0000000000000000000010',#5,'W1',$,$,$,$,$,.NOTDEFINED.);
#41=IFCWALLTYPE('0000000000000000000011',#5,'WT1',$,$,(#42,#43,#44),$,$,$,.NOTDEFINED.);
#42=IFCPROPERTYSET('0000000000000000000012',#5,'P',$,(#50,#51));
#43=IFCPROPERTYSET('0000000000000000000013',#5,'Q',$,(#52));
#44=IFCELEMENTQUANTITY('0000000000000000000014',#5,'Qto_WallBaseQuantities',$,$,(#80,#81));
#50=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('typeA'),$);
#51=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('typeB'),$);
#52=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('typeC'),$);
#53=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('occA'),$);
#54=IFCPROPERTYSET('0000000000000000000015',#5,'P',$,(#53));
#55=IFCRELDEFINESBYPROPERTIES('0000000000000000000016',#5,$,$,(#40),#54);
#56=IFCRELDEFINESBYTYPE('0000000000000000000017',#5,$,$,(#40,#60),#41);
#80=IFCQUANTITYLENGTH('Length',$,$,10.,$);
#81=IFCQUANTITYAREA('NetSideArea',$,$,2.,$);
#82=IFCQUANTITYLENGTH('Length',$,$,20.,$);
#83=IFCELEMENTQUANTITY('0000000000000000000018',#5,'Qto_WallBaseQuantities',$,$,(#82));
#84=IFCRELDEFINESBYPROPERTIES('0000000000000000000019',#5,$,$,(#40),#83);
#60=IFCWALL('0000000000000000000020',#5,'W3',$,$,$,$,$,.NOTDEFINED.);
#70=IFCWALL('0000000000000000000030',#5,'W2',$,$,$,$,$,.NOTDEFINED.);
#71=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('solo'),$);
#72=IFCPROPERTYSET('0000000000000000000031',#5,'P',$,(#71));
#73=IFCQUANTITYAREA('NetSideArea',$,$,7.,$);
#74=IFCELEMENTQUANTITY('0000000000000000000032',#5,'Qto_WallBaseQuantities',$,$,(#73));
#75=IFCRELDEFINESBYPROPERTIES('0000000000000000000033',#5,$,$,(#70),#72);
#76=IFCRELDEFINESBYPROPERTIES('0000000000000000000034',#5,$,$,(#70),#74);
#90=IFCWALL('0000000000000000000040',#5,'W4',$,$,$,$,$,.NOTDEFINED.);
#91=IFCWALLTYPE('0000000000000000000041',#5,'WT2',$,$,(#92),$,$,$,.NOTDEFINED.);
#92=IFCELEMENTQUANTITY('0000000000000000000042',#5,'Qto_WallBaseQuantities',$,$,(#93));
#93=IFCQUANTITYAREA('NetSideArea',$,$,3.,$);
#94=IFCRELDEFINESBYTYPE('0000000000000000000043',#5,$,$,(#90),#91);
ENDSEC;
END-ISO-10303-21;
`;

async function fixturePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'inh-'));
  const file = join(dir, 'inh.ifc');
  await writeFile(file, FIXTURE);
  return file;
}

async function capture(run: () => Promise<void>): Promise<string> {
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    out += chunk;
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await run();
  return out;
}

// Loaded inside the tests that read the helper directly: the commands above exist
// without it, so a checkout without the fix fails these tests instead of the whole file.
async function helper(): Promise<typeof import('./type-inherited-values.js')> {
  const loaded = await import('./type-inherited-values.js').catch(() => null);
  expect(loaded, 'the merged read is exported beside the occurrence-only one').not.toBeNull();
  return loaded!;
}

const COLUMNS = 'Name,P.A,P.B,Q.C,Qto_WallBaseQuantities.NetSideArea,Qto_WallBaseQuantities.Length';

describe('type-inherited values on export, schedule, query and props (#12373)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('export columns: type values fill what the occurrence lacks, the occurrence wins a collision, no type changes nothing', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      exportCommand([file, '--format', 'csv', '--type', 'IfcWall', '--columns', COLUMNS]),
    );
    const rows = out.trim().split('\n');
    expect(rows[0]).toBe(COLUMNS);
    const byName = Object.fromEntries(rows.slice(1).map((r) => [r.split(',')[0], r]));
    // occurrence overrides P.A and Length; inherits P.B, Q.C and NetSideArea
    expect(byName.W1).toBe('W1,occA,typeB,typeC,2,20');
    // typed, nothing of its own: everything comes from the type
    expect(byName.W3).toBe('W3,typeA,typeB,typeC,2,10');
    // control: no type, occurrence-only values unchanged
    expect(byName.W2).toBe('W2,solo,,,7,');
    // a type holding only a quantity set still contributes it
    expect(byName.W4).toBe('W4,,,,3,');
  });

  it('export --format json carries the same inherited values', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      exportCommand([file, '--format', 'json', '--type', 'IfcWall', '--columns', COLUMNS]),
    );
    const w1 = (JSON.parse(out) as Array<Record<string, unknown>>).find((r) => r.Name === 'W1');
    expect(w1?.['P.B']).toBe('typeB');
    expect(w1?.['Qto_WallBaseQuantities.NetSideArea']).toBe(2);
  });

  it('schedule columns read the inherited values', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      scheduleCommand([file, '--type', 'IfcWall', '--columns', 'Name=Name, B=P.B, Area=Qto_WallBaseQuantities.NetSideArea', '--format', 'json']),
    );
    expect(out).toContain('typeB');
    expect(out).toContain('"Area": 2');
  });

  it('query --where on a type-only property matches, and the column agrees with it', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      queryCommand([file, '--type', 'IfcWall', '--where', 'P.B=typeB', '--json']),
    );
    const names = (JSON.parse(out) as Array<{ name: string }>).map((e) => e.name).sort();
    expect(names).toEqual(['W1', 'W3']);
  });

  it('export --where reads type-inherited values and lets the occurrence shadow them', async () => {
    const file = await fixturePath();
    const names = async (where: string) => {
      const out = await capture(() => exportCommand([file, '--format', 'json', '--type', 'IfcWall', '--where', where, '--columns', 'Name']));
      vi.restoreAllMocks();
      return (JSON.parse(out) as Array<{ Name: string }>).map((r) => r.Name).sort();
    };
    expect(await names('P.B=typeB')).toEqual(['W1', 'W3']);
    expect(await names('P.A=typeA')).toEqual(['W3']);
    expect(await names('Qto_WallBaseQuantities.NetSideArea=2')).toEqual(['W1', 'W3']);
  });

  it('query --select agrees with --where on inherited values, before the aggregation', async () => {
    const file = await fixturePath();
    const run = async (flags: string[]) => {
      const out = await capture(() => queryCommand([file, '--type', 'IfcWall', ...flags, '--json']));
      vi.restoreAllMocks();
      return JSON.parse(out);
    };
    const select = await run(['--select', 'IfcWall, P.B=typeB']);
    expect((select as Array<{ name: string }>).map((e) => e.name).sort()).toEqual(['W1', 'W3']);
    const bySelect = (await run(['--select', 'IfcWall, P.B=typeB', '--sum', 'NetSideArea'])).total;
    const byWhere = (await run(['--where', 'P.B=typeB', '--sum', 'NetSideArea'])).total;
    expect(bySelect).toBe(4);
    expect(bySelect).toBe(byWhere);
  });

  it('query --where: the occurrence value shadows the type value for the same property', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      queryCommand([file, '--type', 'IfcWall', '--where', 'P.A=typeA', '--json']),
    );
    // W1 overrides P.A with occA, so only W3 (inherits typeA) matches
    expect((JSON.parse(out) as Array<{ name: string }>).map((e) => e.name)).toEqual(['W3']);
  });

  it('query --sum includes the quantity a type carries', async () => {
    const file = await fixturePath();
    const out = await capture(() =>
      queryCommand([file, '--type', 'IfcWall', '--sum', 'NetSideArea', '--json']),
    );
    expect(JSON.parse(out).total).toBe(14); // W1 2 + W3 2 (WT1) + W2 7 (own) + W4 3 (WT2, a type with no property set)
  });

  it('props shows the merged sets and still reports the type separately', async () => {
    const file = await fixturePath();
    const out = await capture(() => propsCommand([file, '--id', '40']));
    const result = JSON.parse(out);
    const p = result.properties.find((s: { name: string }) => s.name === 'P');
    expect(p.properties.map((x: { name: string; value: unknown }) => [x.name, x.value]).sort()).toEqual([
      ['A', 'occA'],
      ['B', 'typeB'],
    ]);
    expect(result.typeProperties.typeName).toBe('WT1');
    expect(result.typeProperties.quantities[0].quantities.map((q: { name: string }) => q.name).sort()).toEqual(['Length', 'NetSideArea']);
  });

  it('the SDK reads stay occurrence-only; the merged read is beside them', async () => {
    const { bim } = await createHeadlessContext(await fixturePath());
    const { effectiveProperties, effectiveQuantities } = await helper();
    const w1 = bim.query().byType('IfcWall').toArray().find((e) => e.name === 'W1')!;
    const own = bim.properties(w1.ref).find((s) => s.name === 'P')!;
    expect(own.properties.map((p) => p.name)).toEqual(['A']);
    expect(effectiveProperties(bim, w1.ref).find((s) => s.name === 'P')!.properties.map((p) => p.name).sort()).toEqual(['A', 'B']);
    expect(effectiveQuantities(bim, w1.ref)[0].quantities.length).toBe(2);
  });

  it('a queued edit of an occurrence value still wins over the type', async () => {
    const { bim } = await createHeadlessContext(await fixturePath());
    const { effectiveProperties } = await helper();
    const w3 = bim.query().byType('IfcWall').toArray().find((e) => e.name === 'W3')!;
    bim.mutate.setProperty(w3.ref, 'P', 'B', 'edited');
    const p = effectiveProperties(bim, w3.ref).find((s) => s.name === 'P')!;
    expect(p.properties.find((x) => x.name === 'B')?.value).toBe('edited');
    expect(p.properties.find((x) => x.name === 'A')?.value).toBe('typeA');
  });

  it('an edit of the type after a first read shows through (the per-type read is not reused once edits are queued)', async () => {
    const { bim } = await createHeadlessContext(await fixturePath());
    const { effectiveProperties } = await helper();
    const w3 = bim.query().byType('IfcWall').toArray().find((e) => e.name === 'W3')!;
    const valueOfB = () => effectiveProperties(bim, w3.ref).find((s) => s.name === 'P')!.properties.find((x) => x.name === 'B')?.value;
    expect(valueOfB()).toBe('typeB');
    bim.mutate.setProperty({ modelId: w3.ref.modelId, expressId: 41 }, 'P', 'B', 'typeEdited');
    expect(valueOfB()).toBe('typeEdited');
  });

  // The public models are fetched on demand (tests/models/README.md), so a checkout without them skips.
  it.skipIf(!existsSync(BUILDING_ARCHITECTURE))('public model: a slab inherits Pset_SlabCommon.SurfaceSpreadOfFlame from its type', async () => {
    const out = await capture(() =>
      exportCommand([BUILDING_ARCHITECTURE, '--format', 'csv', '--type', 'IfcSlab', '--columns', 'Name,Pset_SlabCommon.SurfaceSpreadOfFlame']),
    );
    expect(out).toContain('floor,A2 s1 d0');
  });
});
