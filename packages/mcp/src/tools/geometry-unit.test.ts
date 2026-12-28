/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { geometryTools } from './geometry.js';

async function measure(
  toolName: 'geometry_area' | 'geometry_volume' | 'geometry_bbox',
  units: string,
  quantity = "#11=IFCQUANTITYAREA('NetSideArea',$,$,12.,$);",
  options: { extraLines?: string; qsetMembers?: string; expressIds?: number[] } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-unit-'));
  try {
    const file = join(dir, 'model.ifc');
    const qsetMembers = options.qsetMembers ?? '#11';
    const extraLines = options.extraLines ?? '';
    const expressIds = options.expressIds ?? [10];
    await writeFile(file, `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${units}));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCONTEXTDEPENDENTUNIT(#5,.AREAUNIT.,'patch');
#5=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#9=IFCCONTEXTDEPENDENTUNIT(#5,.VOLUMEUNIT.,'bucket');
#10=IFCWALL('0Wall000000000000000001',$,'W',$,$,$,$,$,$);
#20=IFCWALL('0Wall000000000000000002',$,'W2',$,$,$,$,$,$);
${quantity}
#12=IFCELEMENTQUANTITY('0Qset000000000000000001',$,'Qto_WallBaseQuantities',$,$,(${qsetMembers}));
#13=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000001',$,$,$,(#10),#12);
${extraLines}
ENDSEC;
END-ISO-10303-21;
`);
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(file, { modelId: 'm' }));
    const ctx = { registry, scope: fullScope(), config: DEFAULT_CONFIG, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal } as unknown as ToolContext;
    const tool = geometryTools.find(({ name }) => name === toolName)!;
    return await tool.handler({ express_ids: expressIds }, ctx);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const area = (units: string, quantity?: string, options?: Parameters<typeof measure>[3]) => measure('geometry_area', units, quantity, options);
const volume = (units: string, quantity: string, options?: Parameters<typeof measure>[3]) => measure('geometry_volume', units, quantity, options);

describe('geometry_area in a unit that cannot be read (#14926)', () => {
  it('does not call the number square metres', async () => {
    const unknown = await area('#3,#4');
    expect(unknown.structuredContent).toMatchObject({ total: 12, unit: null });
    expect(JSON.stringify(unknown.content)).toContain('in a unit that the file declares but that cannot be read');
    expect((await area('#3')).structuredContent).toMatchObject({ total: 12, unit: 'm²' });
  });

  it('derives mm² when AREAUNIT is omitted next to LENGTHUNIT = mm (#14995)', async () => {
    expect((await area('#6')).structuredContent).toMatchObject({ total: 12, unit: 'mm²' });
  });

  it('converts explicit-unit quantities into the reported project unit and excludes unresolved overrides', async () => {
    const explicitArea = await area('#6', "#11=IFCQUANTITYAREA('NetSideArea',$,#7,12.,$);");
    expect(explicitArea.structuredContent).toMatchObject({ total: 12_000_000, counted: 1, unit: 'mm²' });
    const explicitVol = await volume('#6', "#11=IFCQUANTITYVOLUME('NetVolume',$,#8,2.,$);");
    const volBody = explicitVol.structuredContent as { total: number; counted: number; unit: string | null };
    expect(volBody).toMatchObject({ counted: 1, unit: 'mm³' });
    expect(volBody.total).toBeCloseTo(2_000_000_000, 3);
    const unresolved = await area('#6', "#11=IFCQUANTITYAREA('NetSideArea',$,#4,12.,$);");
    expect(unresolved.structuredContent).toMatchObject({
      total: 0,
      counted: 0,
      unconvertible: 1,
      unconvertibleExpressIds: [10],
      unit: 'mm²',
      results: [{ expressId: 10, area: null, unconvertible: true }],
    });
    expect(JSON.stringify(unresolved.content)).toContain('1 more has an area in a unit that cannot be converted');
    const unreadableTarget = await area('#3,#4', "#11=IFCQUANTITYAREA('NetSideArea',$,#7,12.,$);");
    expect(unreadableTarget.structuredContent).toMatchObject({
      total: 0,
      counted: 0,
      unconvertible: 1,
      unconvertibleExpressIds: [10],
      unit: null,
      results: [{ expressId: 10, area: null, unconvertible: true }],
    });
    expect(JSON.stringify(unreadableTarget.content)).toContain('1 more has an area in a unit that cannot be converted');
  });

  it('converts an element of another project of the file into the reported unit (#14634)', async () => {
    const second = (units: string, value: string) => ({
      extraLines: `#30=IFCPROJECT('0Proj000000000000000002',$,'Q',$,$,$,$,$,#31);
#31=IFCUNITASSIGNMENT((${units}));
#32=IFCBUILDING('0Build00000000000000032',$,'B',$,$,$,$,$,$,$,$,$);
#33=IFCRELAGGREGATES('0Rel0000000000000000033',$,$,$,#30,(#32));
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000034',$,$,$,(#20),#32);
#35=${value};
#36=IFCELEMENTQUANTITY('0Qset000000000000000036',$,'Qto_WallBaseQuantities',$,$,(#35));
#37=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000037',$,$,$,(#20),#36);`,
      expressIds: [10, 20],
    });
    const areas = await area('#3', undefined, second('#6', "IFCQUANTITYAREA('NetSideArea',$,$,3000000.,$)"));
    expect(areas.structuredContent).toMatchObject({ counted: 2, unit: 'm²' });
    expect((areas.structuredContent as { total: number }).total).toBeCloseTo(15, 6);
    const volumes = await volume('#6', "#11=IFCQUANTITYVOLUME('NetVolume',$,$,2000000000.,$);", second('#3', "IFCQUANTITYVOLUME('NetVolume',$,$,1.,$)"));
    expect(volumes.structuredContent).toMatchObject({ counted: 2, unit: 'mm³' });
    expect((volumes.structuredContent as { total: number }).total / 3e9).toBeCloseTo(1, 9);
    const unread = await area('#3', undefined, second('#4', "IFCQUANTITYAREA('NetSideArea',$,$,3.,$)"));
    expect(unread.structuredContent).toMatchObject({ total: 12, counted: 1, unconvertibleExpressIds: [20], unit: 'm²' });
    // Only a volume unit: areas are in the unit of the file, not in square metres.
    const partial = await area('#6', undefined, second('#8', "IFCQUANTITYAREA('NetSideArea',$,$,3.,$)"));
    expect(partial.structuredContent).toMatchObject({ total: 15, counted: 2, unit: 'mm²' });
    const dangling = await area('#6', undefined, second('#999', "IFCQUANTITYAREA('NetSideArea',$,$,3.,$)"));
    expect(dangling.structuredContent).toMatchObject({ total: 12, counted: 1, unconvertibleExpressIds: [20], unit: 'mm²' });
  });

  it('ignores non-area/non-volume dimensions, rejects overflow, and distinguishes unconvertible from missing rows', async () => {
    // 1. A length quantity whose name ends in Area/Volume must not be treated as an area/volume or hide a later match.
    const wrongDimSkipped = await area(
      '#6',
      "#11=IFCQUANTITYLENGTH('PerimeterOfArea',$,#3,12.,$);\n#14=IFCQUANTITYAREA('NetSideArea',$,#7,3.,$);",
      { qsetMembers: '#11,#14' },
    );
    expect(wrongDimSkipped.structuredContent).toMatchObject({ total: 3_000_000, counted: 1, unit: 'mm²' });
    const wrongVolDimSkipped = await volume(
      '#6',
      "#11=IFCQUANTITYLENGTH('DepthOfVolume',$,#3,12.,$);\n#14=IFCQUANTITYVOLUME('NetVolume',$,#8,2.,$);",
      { qsetMembers: '#11,#14' },
    );
    const wrongVolBody = wrongVolDimSkipped.structuredContent as { total: number; counted: number; unit: string | null };
    expect(wrongVolBody).toMatchObject({ counted: 1, unit: 'mm³' });
    expect(wrongVolBody.total).toBeCloseTo(2_000_000_000, 3);

    // 2. Overflowing conversion (1e304 m² -> mm²) is rejected as unconvertible, and overflowing sum reports total: null.
    const convOverflow = await area('#6', "#11=IFCQUANTITYAREA('NetSideArea',$,#7,1.0E+304,$);");
    expect(convOverflow.structuredContent).toMatchObject({
      total: 0,
      counted: 0,
      unconvertible: 1,
      unconvertibleExpressIds: [10],
      unit: 'mm²',
      results: [{ expressId: 10, area: null, unconvertible: true }],
    });
    const sumOverflow = await area(
      '#3',
      "#11=IFCQUANTITYAREA('NetSideArea',$,$,1.0E+308,$);",
      {
        extraLines: "#21=IFCQUANTITYAREA('NetSideArea',$,$,1.0E+308,$);\n#22=IFCELEMENTQUANTITY('0Qset000000000000000002',$,'Qto_WallBaseQuantities',$,$,(#21));\n#23=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000002',$,$,$,(#20),#22);",
        expressIds: [10, 20],
      },
    );
    expect(sumOverflow.structuredContent).toMatchObject({ total: null, counted: 2, unit: 'm²' });
    expect(JSON.stringify(sumOverflow.content)).toContain('total = overflow (m²)');

    // 3. Mixed selection distinguishes unconvertible (#10) from missing Qto (#20) for both area and volume.
    const mixedArea = await area('#6', "#11=IFCQUANTITYAREA('NetSideArea',$,#4,12.,$);", { expressIds: [10, 20] });
    expect(mixedArea.structuredContent).toMatchObject({
      total: 0,
      counted: 0,
      unconvertible: 1,
      unconvertibleExpressIds: [10],
      unit: 'mm²',
      results: [
        { expressId: 10, area: null, unconvertible: true },
        { expressId: 20, area: null },
      ],
    });
    expect('unconvertible' in ((mixedArea.structuredContent as { results: Array<Record<string, unknown>> }).results[1])).toBe(false);

    const mixedVol = await volume('#6', "#11=IFCQUANTITYVOLUME('NetVolume',$,#9,2.,$);", { expressIds: [10, 20] });
    expect(mixedVol.structuredContent).toMatchObject({
      total: 0,
      counted: 0,
      unconvertible: 1,
      unconvertibleExpressIds: [10],
      unit: 'mm³',
      results: [
        { expressId: 10, volume: null, unconvertible: true },
        { expressId: 20, volume: null },
      ],
    });
    expect('unconvertible' in ((mixedVol.structuredContent as { results: Array<Record<string, unknown>> }).results[1])).toBe(false);
    expect(JSON.stringify(mixedVol.content)).toContain('1 more has a volume in a unit that cannot be converted');
  });
});

describe('geometry_bbox in the unit of the file (#14634)', () => {
  const bbox = (units: string, quantity: string, options?: Parameters<typeof measure>[3]) => measure('geometry_bbox', units, quantity, options);
  const second = (units: string) => ({
    extraLines: `#30=IFCPROJECT('0Proj000000000000000002',$,'Q',$,$,$,$,$,#31);
#31=IFCUNITASSIGNMENT((${units}));
#32=IFCBUILDING('0Build00000000000000032',$,'B',$,$,$,$,$,$,$,$,$);
#33=IFCRELAGGREGATES('0Rel0000000000000000033',$,$,$,#30,(#32));
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000034',$,$,$,(#20),#32);
#35=IFCQUANTITYLENGTH('Length',$,$,3000.,$);
#36=IFCELEMENTQUANTITY('0Qset000000000000000036',$,'Qto_WallBaseQuantities',$,$,(#35));
#37=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000037',$,$,$,(#20),#36);`,
    expressIds: [10, 20],
  });

  it('names the unit and leaves the numbers of a file with one project alone', async () => {
    const one = await bbox('#6', "#11=IFCQUANTITYLENGTH('Length',$,$,4000.,$);");
    expect(one.structuredContent).toEqual({
      boxes: [{ expressId: 10, bbox: { length: 4000, width: null, height: null } }], missing: 0, unit: 'mm',
    });
    const explicit = await bbox('#6', "#11=IFCQUANTITYLENGTH('Length',$,#3,4.,$);");
    expect(explicit.structuredContent).toMatchObject({ boxes: [{ bbox: { length: 4000 } }], unit: 'mm' });
  });

  it('converts the sizes of a project in another unit, and says when it cannot', async () => {
    const wall = "#11=IFCQUANTITYLENGTH('Length',$,$,4.,$);";
    const mixed = await bbox('#3', wall, second('#6'));
    expect(mixed.structuredContent).toMatchObject({ missing: 0, unit: 'm' });
    const { boxes } = mixed.structuredContent as { boxes: Array<{ bbox: { length: number } }> };
    expect(boxes[0].bbox.length).toBe(4);
    expect(boxes[1].bbox.length).toBeCloseTo(3, 9);
    const unread = await bbox('#3', wall, second('#999'));
    expect(unread.structuredContent).toMatchObject({
      boxes: [{ expressId: 10, bbox: { length: 4 } }, { expressId: 20, bbox: null, unconvertible: true }],
      missing: 1, unconvertible: 1, unconvertibleExpressIds: [20], unit: 'm',
    });
    expect(JSON.stringify(unread.content)).toContain('1 more has a size in a unit that cannot be converted');
  });
});
