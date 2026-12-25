/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: the coordinates of an element that a reopened model keeps in its stored copy follow a heading edit.
 * The model has no shape in memory, so a turn rewrites nothing and only the placement says that it happened.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { act } from 'react';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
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
const turn = (angle: number) => act(() => useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(),
  new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) }));

it('#14770 the panel withdraws the coordinates of a stored element while its model is turned, and shows them again at heading 0', async () => {
  discardInstancedShards();
  await firstOpening([]); // instanced shapes are turned in the scene, which announces itself
  await reopen();
  const stop = subscribeModelRotationSync();
  try {
    const shown = () => root.textContent, inPlace = '{"x":0.5,"y":0.5,"z":0.5}';
    const root = render(<Coordinates />);
    assert.equal(shown(), inPlace);
    turn(Math.PI / 2);
    assert.equal(shown(), 'none', 'not those from before the turn');
    turn(0);
    assert.equal(shown(), inPlace, 'heading 0');
  } finally { stop(); }
});
