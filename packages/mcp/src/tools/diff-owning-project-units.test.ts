/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `model_diff` reads each entity in the units of its own project, and exactly
 * as the CLI does (#14634): the two adapters are copies of each other, see the
 * module note in `diff-fingerprints.ts`.
 */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildFileFingerprints } from '../../../cli/src/commands/diff-engine.js';
import { guid } from '../../../cli/src/commands/diff-test-helpers.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { buildModelFingerprints } from './diff-fingerprints.js';

// #8042: these tests call synchronous hashing APIs directly.
beforeAll(async () => { await initDiff(); });

/** Two projects. The first is in `first`, the second has `unit` and a wall of `width`. */
const model = (unit: string, width: string, first: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PRO1')}',$,'P1',$,$,$,$,$,#2);
#2= IFCUNITASSIGNMENT((#3));
#3= ${first};
#10= IFCPROJECT('${guid('PRO2')}',$,'P2',$,$,$,$,$,${unit === '$' ? '$' : '#11'});
${unit === '$' ? '' : `#11= IFCUNITASSIGNMENT((#12));\n#12= ${unit};`}
#13= IFCBUILDINGSTOREY('${guid('STO2')}',$,'L2',$,$,$,$,$,.ELEMENT.,0.);
#14= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#10,(#13));
#15= IFCWALL('${guid('WAL2')}',$,'Wall',$,$,$,$,$,$);
#16= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#15),#13);
#17= IFCPROPERTYSET('${guid('PSE2')}',$,'Pset_X',$,(#18));
#18= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(${width}),$);
#19= IFCRELDEFINESBYPROPERTIES('${guid('REP2')}',$,$,$,(#15),#17);
ENDSEC;
END-ISO-10303-21;
`;

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)', MILLIMETRE = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';

async function wallHash(unit: string, width: string, first = METRE): Promise<string | undefined> {
  const { store } = await loadIfcModelFromBytes(new TextEncoder().encode(model(unit, width, first)), 'model.ifc');
  const hash = (fingerprints: ReturnType<typeof buildModelFingerprints>) => fingerprints.find((f) => f.key === guid('WAL2'))?.dataHash;
  const mcp = hash(buildModelFingerprints(store));
  expect(mcp).toBe(hash(buildFileFingerprints(store)));
  return mcp;
}

describe('model_diff reads the units of the owning project (#14634)', () => {
  it('hashes one width alike in every unit, and in the unit of the file when the project has none', async () => {
    const metres = await wallHash(METRE, '2.5');
    expect(metres).toBeTruthy();
    expect(await wallHash(MILLIMETRE, '2500.')).toBe(metres);
    expect(await wallHash('$', '2.5')).toBe(metres);
    expect(await wallHash(MILLIMETRE, '2.5')).not.toBe(metres);
  });

  it('does so with the millimetre project first', async () => {
    const metres = await wallHash(METRE, '2.5');
    expect(await wallHash(METRE, '2.5', MILLIMETRE)).toBe(metres);
    expect(await wallHash('$', '2500.', MILLIMETRE)).toBe(metres);
    expect(await wallHash(METRE, '2500.', MILLIMETRE)).not.toBe(metres);
  });
});
