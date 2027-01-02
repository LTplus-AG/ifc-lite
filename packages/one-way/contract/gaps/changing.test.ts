/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { expect } from 'vitest';
import { open } from '../../src/index.js';
import { fileOf } from '../../src/model.js';
import { houseFile, ID } from '../house.js';
import { openGap } from '../open-gap.js';

openGap('6: removing a whole takes its pieces along and names every id that went', 'edit', async () => {
  const model = await open(houseFile(), { shapes: 'none' });
  const file = fileOf(model);
  const all = Object.values(ID).filter((id) => id !== ID.besideGround).sort();
  const stair: string[] = [ID.stair, ID.flightA, ID.flightB].sort();
  const left = async () => { const { ids } = await file.now(); return all.filter((id) => ids.key(id) !== undefined); };
  const before = await file.now();
  expect(await left()).toEqual(all);
  const { added, removed, undo } = await model.edit([{ remove: ID.stair }]);
  expect(added).toEqual([]);
  expect([...removed].sort()).toEqual(stair);
  expect(await left()).toEqual(all.filter((id) => !stair.includes(id)));
  // Whoever started to read before the edit still has the whole old model.
  expect(before.store.relationships.getRelated(23, RelationshipType.Aggregates, 'forward')).toEqual([24, 25]);
  await undo();
  expect(await left()).toEqual(all);
  const again = await file.now();
  expect(again.store.relationships.getRelated(23, RelationshipType.Aggregates, 'forward')).toEqual([24, 25]);
});
