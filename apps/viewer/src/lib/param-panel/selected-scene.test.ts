/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fixtureModel } from '@/test/store-fixture';
import { openCabinet } from './__tests__/cabinet.js';
import { selectedParametricScene } from './selected-scene.js';

it('ifcx-param#95 a stale search hit cannot open the same local id in a surviving model', async () => {
  const { scene, occurrence: { expressId } } = await openCabinet();
  const first = fixtureModel('first', { entities: [{ expressId, type: 'IfcWall' }] });
  const second = fixtureModel('second', { idOffset: 1000, entities: [{ expressId, type: 'IfcFurniture' }] });
  const store = Object.assign(second.ifcDataStore!, { parametric: scene });
  const models = new Map([[first.id, first], [second.id, second]]);
  const select = (modelId: string) => selectedParametricScene({ modelId, expressId }, models, store);
  assert.equal(select(first.id), undefined);
  assert.equal(select(second.id), scene);

  // Cycling a saved search can replay the removed ref, then resync it as a legacy selection.
  models.delete(first.id);
  assert.equal(select(first.id), undefined);
  assert.equal(select('legacy'), undefined);
  assert.equal(select(second.id), scene);
  assert.equal(selectedParametricScene({ modelId: second.id, expressId: -1 }, models, store), undefined);

  models.clear();
  assert.equal(select(first.id), undefined);
  assert.equal(select('legacy'), scene);
});
