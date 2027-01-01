/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import { open } from '../../src/index.js';
import { houseFile, ID } from '../house.js';
import { openGap } from '../open-gap.js';

openGap('6: removing a whole takes its pieces along and names every id that went', 'list', async () => {
  const model = await open(houseFile(), { shapes: 'none' });
  const left = async () => (await Promise.all(['IfcStair', 'IfcStairFlight', 'IfcWall'].map((ifcClass) => model.list(ifcClass))))
    .flat().map((element) => [element.id, element.parent]).sort();
  const before = await left();
  const { added, removed, undo } = await model.edit([{ remove: ID.stair }]);
  expect(added).toEqual([]);
  expect([...removed].sort()).toEqual([ID.stair, ID.flightA, ID.flightB].sort());
  expect(await left()).toEqual([[ID.wall, ID.ground], [ID.wallBroken, ID.ground], [ID.wallPlain, ID.upper]].sort());
  await undo();
  expect(await left()).toEqual(before);
  expect(before).toContainEqual([ID.flightA, ID.stair]);
});
