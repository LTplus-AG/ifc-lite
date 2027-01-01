/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import { open } from '../../src/index.js';
import { houseFile, ID } from '../house.js';
import { openGap } from '../open-gap.js';

const FIRE = 'Pset_WallCommon.FireRating';

openGap("1: a value that stands in the file but can't be read isn't the same as none", async () => {
  const walls = await (await open(houseFile(), { shapes: 'none' })).list('IfcWall', [FIRE]);
  const by = new Map(walls.map((wall) => [wall.id, wall]));
  expect(by.get(ID.wall)).toMatchObject({ values: { [FIRE]: 'REI 60' }, unread: [] });
  expect(by.get(ID.wallBroken)).toMatchObject({ values: { [FIRE]: null }, unread: [FIRE] });
  expect(by.get(ID.wallPlain)).toMatchObject({ values: { [FIRE]: null }, unread: [] });
  expect(walls.problems.flatMap((problem) => problem.ids)).toEqual([ID.wallBroken]);
});

openGap('4: a list says which type an element has, with the id of the type', async () => {
  const walls = await (await open(houseFile(), { shapes: 'none' })).list('IfcWall');
  const by = new Map(walls.map((wall) => [wall.id, wall.type]));
  expect(by.get(ID.wall)).toEqual({ id: ID.wallType, name: 'Concrete 20' });
  expect(by.get(ID.wallPlain)).toBeNull();
});

openGap('8a: two storeys at the same lowest height are named, so nobody takes the first one blindly', async () => {
  const storeys = await (await open(houseFile({ twoLowest: true }), { shapes: 'none' })).storeys();
  expect(storeys.map((storey) => storey.height)).toEqual([0, 0, 3]);
  expect(storeys.problems.flatMap((problem) => problem.ids).sort()).toEqual([ID.ground, ID.besideGround].sort());
  const one = await (await open(houseFile(), { shapes: 'none' })).storeys();
  expect(one.map((storey) => storey.id)).toEqual([ID.ground, ID.upper]);
  expect(one.problems).toEqual([]);
});
