/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The unit `geometry_volume` and `geometry_area` report, also where the file's own cannot be read (#15057). */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import type { ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { geometryTools } from './geometry.js';

const model = (units: string[]) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJ00000000000000000',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${units.map((_, i) => `#${10 + i}`).join(',')}));
${units.map((unit, i) => `#${10 + i}=${unit};`).join('\n')}
#72=IFCWALL('0WALL00000000000000000',$,'W',$,$,$,$,$,$);
#80=IFCQUANTITYVOLUME('NetVolume',$,$,7.);
#81=IFCQUANTITYAREA('NetSideArea',$,$,3.);
#82=IFCELEMENTQUANTITY('0QSET00000000000000000',$,'Qto_WallBaseQuantities',$,$,(#80,#81));
#83=IFCRELDEFINESBYPROPERTIES('0RELA00000000000000000',$,$,$,(#72),#82);
ENDSEC;
END-ISO-10303-21;
`;

async function report(units: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-unit-'));
  try {
    const path = join(dir, 'm.ifc');
    await writeFile(path, model(units));
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(path, { modelId: 'm' }));
    const ctx: ToolContext = {
      registry, scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [dir] },
    };
    const run = async (name: string) => {
      const result = await geometryTools.find((tool) => tool.name === name)!.handler({ express_id: 72 }, ctx);
      return { text: JSON.stringify(result.content), ...(result.structuredContent as { total: number; unit: string | null }) };
    };
    return { volume: await run('geometry_volume'), area: await run('geometry_area') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const UNKNOWN = 'IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.)';

describe('the unit of a reported volume and area', () => {
  it('is the declared one, or the SI default', async () => {
    const { volume, area } = await report([METRE, 'IFCSIUNIT(*,.VOLUMEUNIT.,.DECI.,.CUBIC_METRE.)']);
    expect([volume.total, volume.unit, area.unit]).toEqual([7, 'dm³', 'm²']);
  });

  it('is null for a unit with an unknown prefix, and for one made of such a length unit', async () => {
    const { volume, area } = await report([METRE, 'IFCSIUNIT(*,.VOLUMEUNIT.,.BANANA.,.CUBIC_METRE.)']);
    expect([volume.total, volume.unit, area.unit]).toEqual([7, null, 'm²']);
    expect(volume.text).toContain('in a unit that the file declares but that cannot be read');
    const inherited = await report([UNKNOWN]);
    expect([inherited.area.unit, inherited.volume.unit]).toEqual([null, null]);
  });

  it('is the own unit of the area where only the length unit is unreadable', async () => {
    expect((await report([UNKNOWN, 'IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'])).area.unit).toBe('m²');
  });
});
