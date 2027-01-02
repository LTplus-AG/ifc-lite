/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: the coordinates of an element that a reopened model keeps in its stored copy follow a heading edit.
 * The model has no shape in memory until it is turned (#14787).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render } from '@/test/render.js';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { subscribeModelRotationSync } from '../useModelRotationSync';
import { useEntitySpatialAndCoords } from './useEntitySpatialAndCoords';

before(installBrowser);
after(() => { cleanup(); restoreBrowser(); });

const WALL = { modelId: MODEL, expressId: 1 };
/** The hook as the properties panel uses it. */
function Coordinates() {
  const models = useViewerStore((s) => s.models), geometryResult = useViewerStore((s) => s.geometryResult);
  const model = models.get(MODEL) ?? null;
  const { entityCoordinates } = useEntitySpatialAndCoords({ selectedEntity: WALL, selectedEntityId: 1, activeDataStore: model?.ifcDataStore, model,
    ifcDataStore: null, geometryResult, models, mutationVersion: 0 });
  return <output>{entityCoordinates ? JSON.stringify(entityCoordinates.local.center) : 'none'}</output>;
}
const turn = (angle: number) => act(async () => { await useViewerStore.getState().setModelRotation([MODEL], { angle, pivot: [0, 0, 0] }); });

it('#14787 the panel shows where an element of a reopened model is once the model is turned, like on a first opening', async () => {
  discardInstancedShards();
  const stop = subscribeModelRotationSync();
  try {
    const shown: Array<string | null>[] = [];
    await firstOpening([]); // instanced shapes are turned in the scene, which announces itself
    for (const open of [async () => {}, reopen]) {
      await open();
      const root = render(<Coordinates />), seen = [root.textContent];
      for (const angle of [Math.PI / 2, 0]) { await turn(angle); seen.push(root.textContent); }
      shown.push(seen);
      cleanup();
    }
    const [first, reopened] = shown, inPlace = '{"x":0.5,"y":0.5,"z":0.5}';
    assert.deepEqual([first[0], first[2]], [inPlace, inPlace]);
    assert.notEqual(first[1], inPlace, 'not those from before the turn');
    assert.deepEqual(reopened, first);
  } finally { stop(); }
});
