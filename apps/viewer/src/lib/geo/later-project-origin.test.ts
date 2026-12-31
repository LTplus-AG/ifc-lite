/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a product of a second IfcProject of the file stands (#14634): in the
 * length unit of its own project, as geometry draws it, and nowhere when that
 * unit cannot be read.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { levelStoreys } from '@/hooks/levelStoreys';
import { resolveProductPlacementMeters } from './product-origin';
import { placedStoreyHeights } from './storey-heights';

type Second = { assignment: string; perMetre: number };
const METRE: Second = { assignment: 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)', perMetre: 1 };
const MILLIMETRE: Second = { assignment: 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', perMetre: 1000 };

/**
 * Project 1 in metres with storeys #20 (2 m) and #22 (5 m). Project 2 with
 * storey #40, 3 m above a building at 10 m, and a wall on it at (1, 0, 0).
 */
async function model({ assignment, perMetre }: Second, omitElevation = false) {
  const n = (metres: number) => (metres * perMetre).toFixed(3);
  const own = assignment.startsWith('IFC');
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Place0000000000000001',$,'P',$,$,$,$,(#8),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=${METRE.assignment};
#4=IFCPROJECT('0Place0000000000000004',$,'Q',$,$,$,$,(#8),${own ? '#5' : assignment});
${own ? `#5=IFCUNITASSIGNMENT((#6));\n#6=${assignment};` : ''}
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
#9=IFCAXIS2PLACEMENT3D(#10,$,$);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#12=IFCBUILDING('0Place0000000000000012',$,'B1',$,$,#14,$,$,.ELEMENT.,$,$,$);
#13=IFCRELAGGREGATES('0Place0000000000000013',$,$,$,#1,(#12));
#14=IFCLOCALPLACEMENT($,#9);
#20=IFCBUILDINGSTOREY('0Place0000000000000020',$,'L1',$,$,#24,$,$,.ELEMENT.,2.);
#21=IFCRELAGGREGATES('0Place0000000000000021',$,$,$,#12,(#20,#22));
#22=IFCBUILDINGSTOREY('0Place0000000000000022',$,'L2',$,$,#27,$,$,.ELEMENT.,5.);
#24=IFCLOCALPLACEMENT(#14,#25);
#25=IFCAXIS2PLACEMENT3D(#26,$,$);
#26=IFCCARTESIANPOINT((0.,0.,2.));
#27=IFCLOCALPLACEMENT(#14,#28);
#28=IFCAXIS2PLACEMENT3D(#29,$,$);
#29=IFCCARTESIANPOINT((0.,0.,5.));
#32=IFCBUILDING('0Place0000000000000032',$,'B2',$,$,#34,$,$,.ELEMENT.,$,$,$);
#33=IFCRELAGGREGATES('0Place0000000000000033',$,$,$,#4,(#32));
#34=IFCLOCALPLACEMENT($,#35);
#35=IFCAXIS2PLACEMENT3D(#36,$,$);
#36=IFCCARTESIANPOINT((0.,0.,${n(10)}));
#40=IFCBUILDINGSTOREY('0Place0000000000000040',$,'M1',$,$,#42,$,$,.ELEMENT.,${omitElevation ? '$' : n(3)});
#41=IFCRELAGGREGATES('0Place0000000000000041',$,$,$,#32,(#40));
#42=IFCLOCALPLACEMENT(#34,#43);
#43=IFCAXIS2PLACEMENT3D(#44,$,$);
#44=IFCCARTESIANPOINT((0.,0.,${n(3)}));
#60=IFCWALL('0Place0000000000000060',$,'W',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#42,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((${n(1)},0.,0.));
#69=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Place0000000000000069',$,$,$,(#60),#40);
ENDSEC;
END-ISO-10303-21;
`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

const near = (actual: number | undefined, expected: number, what: string) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${what}: ${actual} is not ${expected}`);

describe('products of a second project of the file (#14634)', () => {
  for (const [name, second] of [['millimetres', MILLIMETRE], ['metres', METRE]] as const) {
    it(`stand where they are drawn when the project is in ${name}`, async () => {
      const store = await model(second);
      const wall = resolveProductPlacementMeters(store, 60);
      near(wall?.origin.x, 1, 'wall x');
      near(wall?.origin.z, 13, 'wall z');
      near(resolveProductPlacementMeters(store, 22)?.origin.z, 5, 'storey of the first project');
      near(placedStoreyHeights(store, null, new Map([[40, 3]])).get(40), 13, 'floor height');

      const levels = new Map(levelStoreys(store, 0).map((level) => [level.name, level]));
      near(levels.get('M1')?.y, 13, 'level line');
      near(levels.get('M1')?.elevation, 3, 'level label');
      near(levels.get('L2')?.elevation, 5, 'level label of the first project');
    });
  }

  it('uses the local placement once when a millimetre storey has no Elevation', async () => {
    const store = await model(MILLIMETRE, true);
    const level = levelStoreys(store, 0).find(({ name }) => name === 'M1');
    near(level?.elevation, 3, 'placement relative to the building');
    near(level?.y, 13, 'placement in the scene');
  });

  it('have no origin when the unit of the project cannot be read', async () => {
    const store = await model({ assignment: '#999', perMetre: 1 });
    assert.equal(resolveProductPlacementMeters(store, 60), null);
    near(resolveProductPlacementMeters(store, 22)?.origin.z, 5, 'storey of the first project');
    assert.deepEqual(levelStoreys(store, 0).map((level) => level.name).sort(), ['L1', 'L2']);
  });
});
