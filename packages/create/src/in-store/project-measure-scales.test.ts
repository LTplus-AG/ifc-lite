/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { IfcParser, declareProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { projectMeasureScales } from './project-measure-scales.js';

const FEET = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#7));
#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',#6);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#4);
#7=IFCCONVERSIONBASEDUNIT(#9,.AREAUNIT.,'SQUARE FOOT',#10);
#8=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#9=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#10=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#8);
ENDSEC;
END-ISO-10303-21;
`;
const foot = { symbol: 'ft', siScale: 0.3048 }, squareFoot = { symbol: 'ft²', siScale: 0.09290304 };

/** A model rebuilt from a shared room: its own records name no unit. */
function rebuilt(source: Uint8Array, known: Parameters<typeof declareProjectUnits>[1]) {
  const store = { source, entityIndex: { byId: new Map(), byType: new Map() } } as unknown as IfcDataStore;
  declareProjectUnits(store.entityIndex, known);
  return store;
}

it("writes to a shared model in its file's units, and in SI where the file declares none, as its owner does (#14923)", async () => {
  const owner = await new IfcParser().parseColumnar(new TextEncoder().encode(FEET).buffer as ArrayBuffer);
  const expected = { areaUnitScale: 0.09290304, volumeUnitScale: 1, planeAngleUnitScale: 1 };
  expect(projectMeasureScales(owner)).toEqual(expected);
  // With and without a source of its own.
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(projectMeasureScales(rebuilt(source, new Map([['LENGTHUNIT', foot], ['AREAUNIT', squareFoot]])))).toEqual(expected);
  }
});

it('refuses to write measures to a shared model whose units are not known at all (#14923)', () => {
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(() => projectMeasureScales(rebuilt(source, new Map()))).toThrow(/units are not known/);
  }
});

it('refuses a kind that the file declares in a way that cannot be read, and does not take it for SI (#14923)', () => {
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(() => projectMeasureScales(rebuilt(source, new Map([['LENGTHUNIT', foot], ['AREAUNIT', null]])))).toThrow(/IfcAreaMeasure/);
  }
});
