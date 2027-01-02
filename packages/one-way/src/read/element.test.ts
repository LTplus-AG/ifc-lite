/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseText, ID } from '../../contract/house.js';
import { open } from '../index.js';
import { fileOf } from '../model.js';
import { elementOf } from './element.js';

const model = (text: string) => open(new TextEncoder().encode(text), { shapes: 'none' });

// #16136
it('a click on a piece names its whole and its floor, and a typed wall names its type', async () => {
  const state = await fileOf(await model(houseText())).now();
  expect(await elementOf(state, 24)).toEqual({
    id: ID.flightA, ifcClass: 'IfcStairFlight', name: 'Flight A', type: null, parent: ID.stair,
    storey: { id: ID.ground, name: 'Ground', height: 0 }, values: {}, unread: [],
  });
  expect((await elementOf(state, 20)).type).toEqual({ id: ID.wallType, name: 'Concrete 20' });
  await expect(elementOf(state, 999)).rejects.toMatchObject({ code: 'not-found' });
});

it('counts site and building offsets once, both with a placement and with only Elevation', async () => {
  const text = houseText().replace("'Site',$,$,$,", "'Site',$,$,#80,")
    .replace("'House',$,$,$,$,$,.ELEMENT.", "'House',$,$,#81,$,$,.ELEMENT.")
    .replace("'Ground',$,$,$,", "'Ground',$,$,#82,")
    .replace('ENDSEC;\nEND-ISO', `#80=IFCLOCALPLACEMENT($,#83);
#81=IFCLOCALPLACEMENT(#80,#84);
#82=IFCLOCALPLACEMENT(#81,#4);
#83=IFCAXIS2PLACEMENT3D(#85,$,$);
#84=IFCAXIS2PLACEMENT3D(#86,$,$);
#85=IFCCARTESIANPOINT((0.,0.,10.));
#86=IFCCARTESIANPOINT((0.,0.,2.));
ENDSEC;\nEND-ISO`);
  const file = await model(text);
  expect((await file.storeys()).map((s) => s.height)).toEqual([12, 15]);
  expect((await elementOf(await fileOf(file).now(), 22)).storey?.height).toBe(15);
});

it('reads storeys in both projects, uses their own length units and puts unknown heights last', async () => {
  const text = houseText().replace('ENDSEC;\nEND-ISO', `#80=IFCPROJECT('second',$,'Other',$,$,$,$,(#5),#81);
#81=IFCUNITASSIGNMENT((#82));
#82=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#83=IFCBUILDINGSTOREY('secondFloor',$,$,$,$,$,$,$,.ELEMENT.,2000.);
#84=IFCBUILDINGSTOREY('unknown',$,' ',$,$,$,$,$,.ELEMENT.,$);
#85=IFCRELAGGREGATES('secondRel',$,$,$,#80,(#83,#84));
ENDSEC;\nEND-ISO`);
  const rows = await (await model(text)).storeys();
  expect(rows.map(({ name, height }) => [name, height])).toEqual([['Ground', 0], ['secondFloor', 2], ['Upper', 3], ['unknown', null]]);
  expect(rows.problems).toMatchObject([{ code: 'unclear', ids: ['unknown'] }]);
});
