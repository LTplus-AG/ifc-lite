/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, findSourceProjectLengthUnit, unitChoices } from '../src/index.js';

const UNITS = {
  'an SI unit without a name': 'IFCSIUNIT(*,.LENGTHUNIT.,$,$)',
  'a conversion unit with an empty name': "IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,'',#7)",
  'a conversion unit whose name is a number': 'IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,42,#7)',
};

const open = (unit: string) => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=${unit};
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#7=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#5);
ENDSEC;
END-ISO-10303-21;
`).buffer as ArrayBuffer, { disableWorkerScan: true });

/** Without this rule the unit found depended on the order of the file, not on what was asked for. */
describe('an empty unit label matches no length unit of the project (#3274)', () => {
  it.each(Object.entries(UNITS))('%s', async (_, unit) => {
    const store = await open(unit);
    const units = unitChoices({
      store, projectIds: () => [1], isDeleted: () => false, canName: () => true,
      idsOf: types => types.flatMap(type => store.entityIndex.byType.get(type) ?? []),
    });
    for (const label of ['', ' ']) {
      expect.soft(findSourceProjectLengthUnit(label, store, [1], () => false)).toBeNull();
      expect.soft(units.assignedLength(label, { measure: 'IFCLENGTHMEASURE' })).toBeNull();
      expect.soft(units.choose(label, { measure: 'IFCLENGTHMEASURE' })).toEqual({ kind: 'project' });
    }
    // The same calls find the unit that has a name.
    expect(findSourceProjectLengthUnit('MILLIMETRE', store, [1], () => false)).toBe(4);
    expect(units.assignedLength('MILLIMETRE', { measure: 'IFCLENGTHMEASURE' })).toBe(4);
  });
});
