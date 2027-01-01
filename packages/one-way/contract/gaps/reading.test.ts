/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import { open } from '../../src/index.js';
import { houseFile, ID } from '../house.js';
import { openGap } from '../open-gap.js';

const FIRE = 'Pset_WallCommon.FireRating';

openGap("1: a value that stands in the file but can't be read isn't the same as none", 'list', async () => {
  const walls = await (await open(houseFile(), { shapes: 'none' })).list('IfcWall', [FIRE]);
  expect(Object.fromEntries(walls.map((wall) => [wall.id, [wall.values, wall.unread]]))).toEqual({
    [ID.wall]: [{ [FIRE]: 'REI 60' }, []],
    [ID.wallBroken]: [{ [FIRE]: null }, [FIRE]],
    [ID.wallPlain]: [{ [FIRE]: null }, []],
  });
  expect(walls.problems.map(({ code, ids }) => [code, ids])).toEqual([['not-read', [ID.wallBroken]]]);
});

openGap('4: a list says which type an element has, with the id of the type', 'list', async () => {
  const walls = await (await open(houseFile(), { shapes: 'none' })).list('IfcWall');
  // Two types with the same name: only the id tells them apart.
  expect(Object.fromEntries(walls.map((wall) => [wall.id, wall.type]))).toEqual({
    [ID.wall]: { id: ID.wallType, name: 'Concrete 20' },
    [ID.wallBroken]: { id: ID.wallTypeTwin, name: 'Concrete 20' },
    [ID.wallPlain]: null,
  });
});

openGap('8a: two storeys at the same lowest height are named, so nobody takes the first one blindly', 'storeys', async () => {
  const tied = await (await open(houseFile({ twoLowest: true }), { shapes: 'none' })).storeys();
  expect(Object.fromEntries(tied.map((storey) => [storey.id, storey.height]))).toEqual({ [ID.ground]: 0, [ID.besideGround]: 0, [ID.upper]: 3 });
  expect(tied[2].id).toBe(ID.upper);
  expect(tied.problems.map(({ code, ids }) => [code, [...ids].sort()])).toEqual([['unclear', [ID.ground, ID.besideGround].sort()]]);
  const one = await (await open(houseFile(), { shapes: 'none' })).storeys();
  expect(one.map((storey) => [storey.id, storey.height])).toEqual([[ID.ground, 0], [ID.upper, 3]]);
  expect(one.problems).toEqual([]);
});
