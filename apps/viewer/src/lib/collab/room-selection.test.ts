/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14792: what someone in a shared room selected, hid, isolated and coloured stays on the same elements when someone
 * else deletes one before them, and the deleted one leaves it.
 *
 * Real parts throughout: the viewer store joins through its own `startCollab` and rebuilds its model when the document
 * changes. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { entityForPath } from './entity-paths.js';

const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
let rooms = 0;

/** A room with walls A to D in a storey, and this viewer in it. */
async function join() {
  const doc: RoomDoc = collab.createCollabDoc(), slot = collab.createModelSlot(doc, collab.modelSlotId(0), { name: 'walls', order: 0 });
  const path = (name: string) => `${slot.pathPrefix}/${name}`;
  const create = (name: string, ifcClass: string) => collab.createEntity(doc, path(name), { ifcClass, attributes: {
    'bsi::ifc::class': { code: ifcClass }, 'bsi::ifc::prop::Name': name,
  } });
  create('project', 'IfcProject'); create('storey', 'IfcBuildingStorey');
  collab.setChild(doc, path('project'), 'storey', path('storey'));
  for (const name of ['A', 'B', 'C', 'D']) { create(name, 'IfcWall'); collab.setChild(doc, path('storey'), name, path(name)); }
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(doc));
  };
  await state().startCollab({ roomId: `selection-${++rooms}`, role: 'viewer' });
  const [modelId] = state().collabRoomModels.keys();
  const store = () => state().models.get(modelId)!.ifcDataStore!;
  const id = (name: string) => state().toGlobalId(modelId, entityForPath(store(), path(name))!);
  return {
    modelId, id,
    local: (name: string) => entityForPath(store(), path(name))!,
    nameOf: (globalId: number) => store().entities.getName(globalId - state().models.get(modelId)!.idOffset),
    /** Someone else changes the room, and this viewer's model is built again. */
    async change(edit: (doc: RoomDoc, path: (name: string) => string) => void) {
      const before = store(), other: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(session.doc as RoomDoc));
      edit(other, path);
      roomYjs.applyUpdate(session.doc as RoomDoc, roomYjs.encodeStateAsUpdate(other));
      for (const end = Date.now() + 30_000; store() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
    },
  };
}

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

describe('what a person in a shared room chose, after someone else deletes an element (#14792)', () => {
  it('stays on the same elements', async () => {
    const room = await join(), names = (ids: Iterable<number>) => [...ids].map(room.nameOf);
    const [b, c, d] = ['B', 'C', 'D'].map(room.id), red: [number, number, number, number] = [1, 0, 0, 1];
    state().setSelectedEntity({ modelId: room.modelId, expressId: room.local('B') });
    state().setSelectedEntityIds([b, c]);
    state().hideEntities([c]);
    state().registerOverlayLayer({ id: 'by-hand', priority: 50, colorOverrides: new Map([[b, red], [c, red]]), hiddenIds: new Set([b, c]) });
    await room.change((doc, path) => collab.deleteEntity(doc, path('A')));
    assert.deepEqual(names(state().selectedEntityIds), ['B', 'C']);
    assert.deepEqual(names(state().hiddenEntities), ['C']);
    assert.deepEqual(names(state().overlayLayers.get('by-hand')!.colorOverrides!.keys()), ['B', 'C']);
    assert.deepEqual(names(state().overlayLayers.get('by-hand')!.hiddenIds!), ['B', 'C']);
    state().isolateEntities([c, d]);
    await room.change((doc, path) => collab.deleteEntity(doc, path('B')));
    assert.deepEqual(names(state().isolatedEntities ?? []), ['C', 'D']);
    assert.deepEqual(names(state().overlayLayers.get('by-hand')!.colorOverrides!.keys()), ['C']);
    assert.deepEqual(names(state().overlayLayers.get('by-hand')!.hiddenIds!), ['C']);
  });

  it('is let go for the deleted one, also when that was all of it', async () => {
    const room = await join(), [b, c] = ['B', 'C'].map(room.id);
    state().setSelectedEntityIds([b, c]);
    state().setSelectedEntity({ modelId: room.modelId, expressId: room.local('B') });
    state().isolateEntities([b]);
    await room.change((doc, path) => collab.deleteEntity(doc, path('B')));
    assert.ok(!state().selectedEntityIds.has(b));
    assert.equal(state().selectedEntity, null);
    assert.equal(state().hiddenEntities.has(b), false, 'it would come back hidden');
    assert.equal(state().isolatedEntities, null, 'isolating nothing would hide everything');
  });
});
