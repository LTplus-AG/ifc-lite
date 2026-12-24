/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14948: the owner shares an IFCX model again into a room that already holds
 * it, with its geometry. Edits still sync both ways, whichever way the room
 * spells the paths of the file.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { roomYjs as Y } from '../../test/collab-room-harness.js';
import { roomSlotRef } from './model-slot-ref.js';
import { attachRemoteApply, mirrorAttribute } from './mutation-bridge.js';
import { runOwnerSeed } from './owner-seed.js';

const slot = roomSlotRef(0);
const fileOf = (wall: string): string => JSON.stringify({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
  data: [
    { path: 'project', children: { wall }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
    { path: wall, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
  ],
});

/** The owner shares the file, read anew. */
async function share(session: collab.CollabSession, blobStore: collab.MemoryBlobStore, text: string) {
  const { dataStore: store, schemaVersion } = await parseIfcxViewerModel(new TextEncoder().encode(text).buffer as ArrayBuffer, undefined);
  const phases: string[] = [];
  const result = await runOwnerSeed({
    session, seed: { models: [{ modelId: 'm', name: 'model.ifcx', store, isIfcx: true, meshes: null, idOffset: 0, schemaVersion, fileName: 'model.ifcx' }] },
    collab, geomApi: collab, makeBlobStore: async () => blobStore, parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined),
    roomModels: new Map([['m', slot]]), stampBaseline: (path) => path, isCurrent: () => true, confirmRelay: async () => true,
    onPhase: (phase) => phases.push(phase), onProgress: () => {},
  });
  assert.deepEqual(result, { phase: 'ready', failure: null });
  const wall = Array.from(store.entities.expressId).find((id) => store.entities.getTypeName(id) === 'IfcWall');
  assert.ok(wall);
  return { store, wall, phases };
}

describe('the owner shares an IFCX model again into the same room (#14948)', () => {
  for (const { room, path, inRoom } of [
    { room: 'a new room', path: 'wall', inRoom: '/m0/wall' },
    { room: 'a new room', path: '/wall', inRoom: '/m0//wall' },
    { room: 'a room from before', path: 'wall', inRoom: '/m0/wall' },
    { room: 'a room from before', path: '/wall', inRoom: '/m0/wall' },
  ]) for (const run of ['first', 'second'] as const) {
    it(`${room}, ${path}, ${run} time: an edit of either side reaches the other`, async () => {
      const text = fileOf(path);
      const session = await collab.createCollabSession({ roomId: `again-${Math.random()}`, user: { id: 'o', name: 'O', color: '#123456' }, provider: 'memory' });
      const blobStore = new collab.MemoryBlobStore();
      try {
        if (room === 'a room from before') {
          collab.createModelSlot(session.doc, 'm0', { name: 'model.ifcx', order: 0 });
          collab.seedFromIfcx(session.doc, text, { slot });
        }
        let owner = await share(session, blobStore, text);
        if (run === 'second') {
          owner = await share(session, blobStore, text);
          assert.deepEqual(owner.phases, [], 'nothing is uploaded again');
        }
        assert.equal(collab.getGeometryRef(session.doc, inRoom)?.geomIds.length, 1);

        mirrorAttribute(collab, session, owner.store, owner.wall, 'Name', 'by the owner');
        const entity = collab.getEntity(session.doc, inRoom);
        assert.ok(entity);
        assert.match(JSON.stringify(collab.entityToJSON(entity).attributes), /by the owner/);

        // Someone else has the room too, and edits the wall there.
        const received: unknown[][] = [];
        const ignore = (): void => {};
        const detach = attachRemoteApply(collab, session, () => ({ modelId: 'm', store: owner.store }), {
          onProperty: ignore, onPropertyDelete: ignore, onAttribute: (...edit) => received.push(edit),
        });
        const guest = collab.createCollabDoc();
        Y.applyUpdate(guest, Y.encodeStateAsUpdate(session.doc));
        collab.setAttribute(guest, inRoom, 'Description', 'by a guest');
        Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(guest));
        detach();
        guest.destroy();
        assert.deepEqual(received, [['m', owner.wall, 'Description', 'by a guest']]);
      } finally {
        session.dispose();
      }
    });
  }
});
