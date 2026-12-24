/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14948: edits sync in both directions also after the owner shared the same IFCX model into its room again. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as collab from '@ifc-lite/collab';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { attachRemoteApply, mirrorAttribute, type RemoteApplyHandlers } from './mutation-bridge.js';
import { roomSlotRef } from './model-slot-ref.js';
import { runOwnerSeed } from './owner-seed.js';

// The yjs build collab itself imports: only a decoded update is a remote transaction.
const yjs = createRequire(import.meta.resolve('@ifc-lite/collab')).resolve('yjs').replace(/dist[\\/]yjs\.cjs$/, 'dist/yjs.mjs');
type Doc = collab.CollabSession['doc'];
const Y: { applyUpdate(doc: Doc, update: Uint8Array): void; encodeStateAsUpdate(doc: Doc, vector?: Uint8Array): Uint8Array; encodeStateVector(doc: Doc): Uint8Array } = await import(pathToFileURL(yjs).href);

const file = (lead: string) => JSON.stringify({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
  data: [
    { path: `${lead}project`, children: { wall: `${lead}wall` }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
    { path: `${lead}wall`, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
  ],
});

const share = async (session: collab.CollabSession, text: string) => {
  const { dataStore: store, schemaVersion } = await parseIfcxViewerModel(new TextEncoder().encode(text).buffer as ArrayBuffer, undefined);
  const result = await runOwnerSeed({
    session, seed: { models: [{ modelId: 'm', name: 'model.ifcx', store, isIfcx: true, meshes: null, idOffset: 0, schemaVersion, fileName: 'model.ifcx' }] },
    collab, geomApi: collab, makeBlobStore: async () => new collab.MemoryBlobStore(),
    parseIfcx: (bytes) => parseIfcxViewerModel(bytes, undefined), roomModels: new Map([['m', roomSlotRef(0)]]),
    stampBaseline: (path) => path, isCurrent: () => true, confirmRelay: async () => true, onPhase: () => {}, onProgress: () => {},
  });
  assert.deepEqual(result, { phase: 'ready', failure: null });
  return store;
};

describe('an owner who shares the same IFCX model into its room again', () => {
  for (const { name, lead, old } of [
    { name: 'path without a slash', lead: '', old: false },
    { name: '/wall in a new room', lead: '/', old: false },
    { name: '/wall in a room from before #14937', lead: '/', old: true },
  ]) for (const again of [false, true]) {
    it(`${name}, ${again ? 'second' : 'first'} share: edits go both ways`, async () => {
      const session = await collab.createCollabSession({ roomId: `r-${name}-${again}`, user: { id: 'o', name: 'O', color: '#123456' }, provider: 'memory' });
      try {
        const text = file(lead);
        if (old) {
          collab.createModelSlot(session.doc, 'm0', { name: 'model.ifcx', order: 0 });
          collab.seedFromIfcx(session.doc, text.replaceAll('"/', '"/m0/'));
        }
        let store = await share(session, text);
        if (again) store = await share(session, text);
        const walls = Array.from(collab.iterEntities(session.doc), ([path]) => path).filter((path) => path.endsWith('wall'));
        assert.equal(walls.length, 1);
        const id = Array.from(store.entities.expressId).find((row) => store.entities.getTypeName(row) === 'IfcWall')!;

        mirrorAttribute(collab, session, store, id, 'Name', 'from the owner');
        const sent = JSON.stringify(collab.getAttribute(session.doc, walls[0], 'Name') ?? null);

        const got: unknown[] = [];
        const nothing = () => {};
        const handlers: RemoteApplyHandlers = {
          isLocallyDeleted: () => false, onProperty: nothing, onPropertyDelete: nothing,
          onAttribute: (_model, entity, attribute, value) => { got.push([entity === id, attribute, value]); },
        } as RemoteApplyHandlers;
        const stop = attachRemoteApply(collab, session, () => ({ modelId: 'm', store }), handlers);
        const other = collab.createCollabDoc() as Doc;
        Y.applyUpdate(other, Y.encodeStateAsUpdate(session.doc));
        collab.setAttribute(other, walls[0], 'Description', 'from someone else');
        Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(session.doc)));
        stop();
        assert.ok(sent.includes('from the owner'), 'the owner\'s edit reaches the room');
        assert.deepEqual(got, [[true, 'Description', 'from someone else']]);
      } finally {
        session.dispose();
      }
    });
  }
});
