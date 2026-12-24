/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15039: a read of one unit type must not fail because a unit of another type was deleted. */

import { expect, it } from 'vitest';
import { IfcParser } from '../src/index.js';
import { readCurrentProjectUnits } from '../src/current-project-units.js';
import { SOURCE_ONLY_VIEW } from '../src/effective-metadata-record.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2,#4,#5,#6));
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCMONETARYUNIT('CHF');
#6=IFCDERIVEDUNIT((#7),.LINEARVELOCITYUNIT.,$,$);
#7=IFCDERIVEDUNITELEMENT(#2,1);
ENDSEC;
END-ISO-10303-21;`;

const store = new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer, { disableWorkerScan: true });
const scale = async (type: string, deleted: number[]): Promise<number | string | undefined> => {
  const { status, value } = readCurrentProjectUnits(await store, { ...SOURCE_ONLY_VIEW, isDeleted: (id) => deleted.includes(id) }, undefined, new Set([type]));
  return status === 'unavailable' ? status : value?.resolvedForUnitType(type)?.siScale;
};

it('a deleted unit of another type changes nothing', async () => {
  expect(await scale('LENGTHUNIT', [])).toBe(0.001);
  expect(await scale('LENGTHUNIT', [4])).toBe(0.001);
  expect(await scale('LENGTHUNIT', [4, 5, 6])).toBe(0.001);
});

it('a deleted unit of the type itself, or one it is built from, is still unreadable', async () => {
  expect(await scale('LENGTHUNIT', [2])).toBe('unavailable');
  expect(await scale('LINEARVELOCITYUNIT', [])).toBe(0.001);
  expect(await scale('LINEARVELOCITYUNIT', [2])).toBe('unavailable');
});

it('without a type every unit has to be readable', async () => {
  const { status } = readCurrentProjectUnits(await store, { ...SOURCE_ONLY_VIEW, isDeleted: (id) => id === 4 });
  expect(status).toBe('unavailable');
});
