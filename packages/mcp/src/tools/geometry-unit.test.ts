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
  toolName: 'geometry_area' | 'geometry_volume',
  units: string,
  quantity = "#11=IFCQUANTITYAREA('NetSideArea',$,$,12.,$);",
) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-unit-'));
  try {
    const file = join(dir, 'model.ifc');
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
#10=IFCWALL('0Wall000000000000000001',$,'W',$,$,$,$,$,$);
${quantity}
#12=IFCELEMENTQUANTITY('0Qset000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000001',$,$,$,(#10),#12);
ENDSEC;
END-ISO-10303-21;
`);
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(file, { modelId: 'm' }));
    const ctx = { registry, scope: fullScope(), config: DEFAULT_CONFIG, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal } as unknown as ToolContext;
    const tool = geometryTools.find(({ name }) => name === toolName)!;
    return await tool.handler({ express_ids: [10] }, ctx);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const area = (units: string, quantity?: string) => measure('geometry_area', units, quantity);
const volume = (units: string, quantity: string) => measure('geometry_volume', units, quantity);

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
    expect(unresolved.structuredContent).toMatchObject({ total: 0, counted: 0, unconvertible: 1, unit: 'mm²', results: [{ expressId: 10, area: null }] });
    expect(JSON.stringify(unresolved.content)).toContain('1 more has an area in a unit that cannot be converted');
    const unreadableTarget = await area('#3,#4', "#11=IFCQUANTITYAREA('NetSideArea',$,#7,12.,$);");
    expect(unreadableTarget.structuredContent).toMatchObject({ total: 0, counted: 0, unconvertible: 1, unit: null, results: [{ expressId: 10, area: null }] });
    expect(JSON.stringify(unreadableTarget.content)).toContain('1 more has an area in a unit that cannot be converted');
  });
});
