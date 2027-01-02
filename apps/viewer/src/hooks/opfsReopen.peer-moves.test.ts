/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15335: moves and turns by other people in a shared room. A reopened model shows and measures them as a first opening does.
 * Drives the real reopen and a real scene.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { pathForEntity } from '../lib/collab/entity-paths.js';
import { roomSlotRef } from '../lib/collab/model-slot-ref.js';
import { CollabAttempt, collabAttemptApis } from '../lib/collab/session-attempt.js';
import { keepsFlatMeshesStored } from '../lib/geometry-backing/stored-flat-meshes.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { reconcilePlacement } from '../store/slices/collabSlice.placement.js';
import { holdReads, modelNamed, rebuildScene, shapes } from '../test/reopened-model-control.js';
import { editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '../test/reopened-model-fixture.js';
import { waitUntil } from '../test/settle.js';

const state = () => useViewerStore.getState();
const isStored = () => keepsFlatMeshesStored(modelNamed(MODEL));

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();
});

/** Others move wall 1 (ordinary) and wall 4 (repeated) by 7 m, and turn wall 2 (ordinary) by a quarter. */
function movedByOthers(): void {
  useViewerStore.setState({ collabRoomId: 'room', collabRoomModels: new Map([[MODEL, roomSlotRef(0)]]) });
  editable();
  const attempt = new CollabAttempt('room'), doc = collab.createCollabDoc(), store = modelNamed(MODEL).ifcDataStore;
  assert.ok(store);
  attempt.apis = collabAttemptApis(collab);
  const take = (id: number, placement: collab.LocalPlacement) => {
    const path = pathForEntity(store, id);
    assert.ok(path);
    collab.createEntity(doc, path, { ifcClass: 'IfcWall' });
    collab.setPlacementBaseline(doc, path, { location: [0, 0, 0] });
    collab.setEntityPlacement(doc, path, placement);
    reconcilePlacement(attempt, useViewerStore.getState, useViewerStore.setState, MODEL, store, doc, id, placement);
  };
  take(1, { location: [7, 0, 0] });
  take(4, { location: [7, 0, 0] });
  take(2, { location: [0, 0, 0], refDirection: [0, 1, 0] });
}

/** Draw what waits, as the viewport does, and measure every shape. */
async function drawn(): Promise<Awaited<ReturnType<typeof shapes>>> {
  rebuildScene();
  const scene = getGlobalRenderer()?.getScene(), { pendingMeshTranslations: moves, pendingMeshRotations: turns } = state();
  assert.ok(scene && moves && turns);
  scene.translateMeshesForEntities(moves);
  scene.rotateMeshesForEntities(turns);
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();
  return shapes();
}

it('#15335 ordinary and repeated shapes of a reopened model go where others moved and turned them', async () => {
  await firstOpening();
  const plain = await shapes();
  movedByOthers();
  const expected = await drawn();
  const boxOf = (all: typeof plain, id: number) => all.find(([ref]) => ref === id)?.[1];
  assert.deepEqual(boxOf(expected, 1), [7000, 0, 0, 8000, 1000, 1000]);
  assert.notDeepEqual(boxOf(expected, 4), boxOf(plain, 4));

  discardInstancedShards();
  modelRotationBaker.clear();
  await reopen();
  assert.ok(isStored());
  const read = holdReads(MODEL);
  movedByOthers();
  assert.deepEqual([...state().pendingMeshTranslations?.keys() ?? []], [4], 'the repeated shape is in the scene, so it does not wait');
  read.release();
  await waitUntil(() => !isStored(), 'the shapes are read');
  assert.equal(read.reads, 1);
  assert.deepEqual(await drawn(), expected);
});
