/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a file merged from two models keeps both `IfcProject`s, here one in metres and one in millimetres. Each has the
 * same door 2 m east, 3 m north and 4 m up, so a drawing has to frame both at the same place.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { resolvePlacementLocalToWorld } from './opening-infos';

/** One project with the door. Its ids start at `o`. */
function project(o: number, milli: boolean): string {
  const k = milli ? 1000 : 1;
  const guid = (n: number) => `'0Door${String(o + n).padStart(17, '0')}'`;
  return `
#${o + 1}=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,#${o + 2});
#${o + 2}=IFCUNITASSIGNMENT((#${o + 3}));
#${o + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${milli ? '.MILLI.' : '$'},.METRE.);
#${o + 4}=IFCSITE(${guid(4)},$,'S',$,$,$,$,$,$,$,$,$,$,$);
#${o + 5}=IFCRELAGGREGATES(${guid(5)},$,$,$,#${o + 1},(#${o + 4}));
#${o + 6}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(6)},$,$,$,(#${o + 10}),#${o + 4});
#${o + 10}=IFCDOOR(${guid(10)},$,'D',$,$,#${o + 11},$,$,$,$,$,$,$);
#${o + 11}=IFCLOCALPLACEMENT($,#${o + 12});
#${o + 12}=IFCAXIS2PLACEMENT3D(#${o + 13},$,$);
#${o + 13}=IFCCARTESIANPOINT((${2 * k}.,${3 * k}.,${4 * k}.));`;
}

const DOOR = 10, SECOND = 100;

for (const milliFirst of [false, true]) {
  it(`frames the door of each project at the same place, ${milliFirst ? 'millimetres' : 'metres'} first (#14634)`, async () => {
    const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('merged.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;${project(0, milliFirst)}${project(SECOND, !milliFirst)}
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
    for (const door of [DOOR, SECOND + DOOR]) {
      const m = resolvePlacementLocalToWorld(store, door, new Map(), null);
      assert.deepEqual([m?.[3], m?.[7], m?.[11]], [2, 4, -3], `#${door}`);
    }
  });
}
