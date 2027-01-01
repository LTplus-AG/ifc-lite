/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import { open } from '../../src/index.js';
import { houseFile, ID } from '../house.js';
import { openGap } from '../open-gap.js';

openGap('6: removing a whole takes its pieces along and names every id that went', async () => {
  const model = await open(houseFile(), { shapes: 'none' });
  const { removed, undo } = await model.edit([{ remove: ID.stair }]);
  expect([...removed].sort()).toEqual([ID.stair, ID.flightA, ID.flightB].sort());
  expect(await model.list('IfcStairFlight')).toHaveLength(0);
  expect(await model.list('IfcWall')).toHaveLength(3);
  await undo();
  expect(await model.list('IfcStairFlight')).toHaveLength(2);
});
