/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14937: an IFCX path with a leading slash in a room, also one seeded before the room kept that slash. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { pathForEntity } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { runOwnerSeed } from './owner-seed.js';
import { roomPathOf } from './owner-seed-paths.js';

const text = JSON.stringify({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
  data: [
    { path: '/project', children: { wall: '/wall' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
    { path: '/wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
  ],
});

describe('owner seed of an IFCX file whose paths start with a slash (#14937)', () => {
  for (const { room, wall } of [{ room: 'a new room', wall: '/m0//wall' }, { room: 'a room from before', wall: '/m0/wall' }]) {
    it(`${room}: the geometry and the edits of the wall go to ${wall}`, async () => {
      const buffer = new TextEncoder().encode(text).buffer as ArrayBuffer;
      const { dataStore: store, schemaVersion } = await parseIfcxViewerModel(buffer, undefined);
      const session = await collab.createCollabSession({ roomId: `slash-${wall}`, user: { id: 'o', name: 'O', color: '#123456' }, provider: 'memory' });
      try {
        if (wall === '/m0/wall') {
          collab.createModelSlot(session.doc, 'm0', { name: 'model.ifcx', order: 0 });
          collab.seedFromIfcx(session.doc, text.replaceAll('"/', '"/m0/'));
        }
        const result = await runOwnerSeed({
          session, seed: { models: [{ modelId: 'm', name: 'model.ifcx', store, isIfcx: true, meshes: null, idOffset: 0, schemaVersion, fileName: 'model.ifcx' }] },
          collab, geomApi: collab, makeBlobStore: async () => new collab.MemoryBlobStore(),
          parseIfcx: (bytes) => parseIfcxViewerModel(bytes, undefined), roomModels: new Map([['m', roomSlotRef(0)]]),
          stampBaseline: (path) => path, isCurrent: () => true, confirmRelay: async () => true, onPhase: () => {}, onProgress: () => {},
        });
        assert.deepEqual(result, { phase: 'ready', failure: null });
        assert.equal(collab.getGeometryRef(session.doc, wall)?.geomIds.length, 1);
        const id = Array.from(store.entities.expressId).find((row) => store.entities.getTypeName(row) === 'IfcWall')!;
        assert.equal(pathForEntity(store, id), wall);
      } finally {
        session.dispose();
      }
    });
  }
});

describe('the paths of one room slot are spelled one way (#14937)', () => {
  const slot = roomSlotRef(0);
  const files = [['/wall', '//wall'], ['wall', '/wall', '//wall', 'a/wall'], ['/project', '/wall'], ['wall', 'door']];
  const now = (path: string): string => collab.prefixPathForSlot(slot, path);
  const before = (path: string): string => (path.startsWith('/') ? `/m0${path}` : `/m0/${path}`);
  for (const paths of files) for (const [room, spell] of [['new', now], ['old', before]] as const) {
    it(`${room} room: ${paths.join(' and ')}`, () => {
      const inRoom = roomPathOf(new Set(paths.map(spell)), slot, paths, collab.prefixPathForSlot);
      assert.deepEqual(paths.map(inRoom), paths.map(spell));
    });
  }

  it('a room that lost an element keeps its spelling, and no two elements share a path', () => {
    const paths = ['/project', '/wall', '//wall'];
    for (const spell of [now, before]) for (const gone of paths) {
      const inRoom = roomPathOf(new Set(paths.filter((path) => path !== gone).map(spell)), slot, paths, collab.prefixPathForSlot);
      assert.deepEqual(paths.map(inRoom), paths.map(spell), gone);
    }
  });
});
