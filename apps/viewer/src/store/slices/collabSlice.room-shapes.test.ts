/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: a peer's move shifts a mesh of the room model in place, without a new geometry record, so the rebuild that
 * follows does not see it. The model has to say that its shapes changed, or points picked on them would still count.
 */

import 'fake-indexeddb/auto';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { registerEntityMaps } from '@/lib/collab/entity-paths';
import { buildCollabTestState } from '@/test/collab-slice-state';
import { roomYjs } from '@/test/collab-room-harness';
import { fixtureModel } from '@/test/store-fixture';

it("a peer's move of an element says that the shapes of its model changed, a change of its name does not", async () => {
  const s = buildCollabTestState();
  s.set({ invalidateHistoryForEntity: () => {}, mutationVersion: 0 } as never);
  try {
    await s.get().startCollab({ roomId: 'room-1', role: 'admin', token: 't', seed: { models: [] } });
    const doc = s.get().collabSession?.doc;
    assert.ok(doc);
    collab.createEntity(doc, '/wall', { ifcClass: 'IfcWall' });
    collab.setEntityPlacement(doc, '/wall', { location: [0, 0, 0] });
    collab.setPlacementBaseline(doc, '/wall', { location: [0, 0, 0] });
    const store = { ...fixtureModel('room').ifcDataStore } as IfcDataStore;
    registerEntityMaps(store, new Map([[1, '/wall']]), new Map([['/wall', 1]]));
    s.get().upsertModel({ ...fixtureModel('room'), ifcDataStore: store });
    s.set({ collabRoomModels: new Map([['room', { slotId: 'm0', pathPrefix: '', name: 'room', order: 0, legacy: true }]]) });
    const revision = () => s.get().models.get('room')?.roomShapesRevision;

    const peer = collab.createCollabDoc();
    roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
    const send = () => roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
    collab.setAttribute(peer, '/wall', 'Description', 'renamed');
    send();
    assert.equal(revision(), undefined);
    collab.setEntityPlacement(peer, '/wall', { location: [3, 0, 0] });
    send();
    assert.equal(s.get().pendingMeshTranslations?.size, 1, 'the mesh is moved in place');
    assert.equal(revision(), 1);
  } finally { s.get().stopCollab(); }
});
