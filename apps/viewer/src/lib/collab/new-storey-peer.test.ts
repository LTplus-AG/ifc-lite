/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14643: a storey one person adds in a shared room reaches the others before
 * its building does, because the edit of the file's own IfcRelAggregates is not
 * published. A wall on it is on that storey for them all the same.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { it } from 'node:test';
import { createStore } from 'zustand/vanilla';
import { addStoreyInStore, addWallToStore, resolveSpatialAnchor } from '@ifc-lite/create';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import type { ViewerState } from '@/store';
import { recordMutationBatch } from '@/store/slices/mutation-history-replay.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { effectiveStoreyId } from '../effective-storey.js';
import { entityForPath, pathForEntity, pathForGuid, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { applyRemoteAttribute } from './mutation-bridge.js';
import { createRemoteOverlayEntity } from './remote-entity-create.js';

const MODEL = 'model', SLOT = { slotId: 'm0', pathPrefix: '/m0' };

async function participant() {
  const bytes = await readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  registerStoreSlot(store, SLOT);
  return { store, view: new MutablePropertyView(store.properties, MODEL) };
}

it('#14643 a wall on a storey another participant just added is on that storey', async () => {
  const author = await participant(), peer = await participant();
  // What the author publishes is replayed into the peer's copy, as the room does.
  const state = {
    models: new Map([[MODEL, { id: MODEL, ifcDataStore: author.store }]]), activeModelId: MODEL, ifcDataStore: author.store,
    collabRoomId: 'room', collabRoomModels: new Map([[MODEL, SLOT]]),
    mutationViews: new Map([[MODEL, author.view]]), getMutationView: () => author.view,
    storeEditors: new Map([[MODEL, new StoreEditor(author.store, author.view)]]),
    canCollabEdit: () => true, editEnabled: true,
    mirrorEntityCreate: (_model, id, type, guid, _mesh, attributes, sourceId) => {
      assert.ok(guid);
      const path = pathForGuid(author.store, guid);
      registerEntityPath(author.store, id, path);
      assert.ok(createRemoteOverlayEntity(peer.store, peer.view, path, type, attributes ?? {}, assert.fail, sourceId));
    },
    mirrorAttributeEdit: (_model, id, name, value) => {
      const path = pathForEntity(author.store, id), target = path && entityForPath(peer.store, path);
      if (target) assert.ok(!applyRemoteAttribute(peer.view, peer.store, target, name, value));
    },
  } as Partial<ViewerState> as ViewerState;
  const store = createStore<ViewerState>((set) => ({
    ...state, undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(), mutationBatchTags: new Map(),
    mutationVersion: 0, changeSets: new Map(), activeChangeSetId: null,
    recordMutationBatch: (modelId, mutations, batchId) => recordMutationBatch(set, modelId, mutations, batchId),
  }));

  const { storeyId } = recordModellingCommit(store, MODEL, (editor, data) => addStoreyInStore(data, editor, { Name: 'New', Elevation: 7 }));
  const { wallId } = recordModellingCommit(store, MODEL, (editor, data) => addWallToStore(editor,
    resolveSpatialAnchor(data, storeyId, editor.getMutationView()), { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 }));
  assert.equal(effectiveStoreyId(author.store, author.view, wallId), storeyId);

  const atPeer = (id: number) => entityForPath(peer.store, pathForEntity(author.store, id) ?? '');
  const peerStorey = atPeer(storeyId), peerWall = atPeer(wallId);
  assert.ok(peerStorey && peerWall, 'both arrive');
  assert.equal(effectiveStoreyId(peer.store, peer.view, peerWall), peerStorey);
});
