/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14966: the paths `wall` and `/wall` of an IFCX file are two elements in a
 * room as well, and a file saved from the room has the paths of the original.
 * The slot says how it spells them; one from before says nothing and is read
 * as it always was, never by a guess from the paths it holds.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { Ifc5Exporter } from '@ifc-lite/export';
import { parseFederatedIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { joiner } from '../../test/collab-room-harness.js';
import { pathForEntity } from './entity-paths.js';
import { roomModelIdFor, roomSlotRef } from './model-slot-ref.js';
import { runOwnerSeed } from './owner-seed.js';
import { roomExportPathPrefix } from './room-export-paths.js';

const slot = roomSlotRef(0);
const user = { id: 'o', name: 'O', color: '#123456' };
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const read = (text: string) => parseIfcxViewerModel(bytes(text), undefined, { allowEmptyGeometry: true });

/** A project with a storey and walls at these paths in it. Each wall is named after its path and has a triangle of its own. */
const fileOf = (walls: readonly string[], [project, storey] = ['project', 'storey']): string => JSON.stringify({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
  data: [
    { path: project, children: { storey }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
    { path: storey, children: Object.fromEntries(walls.map((path, i) => [`w${i}`, path])), attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } } },
    ...walls.map((path, i) => ({ path, attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': path,
      'usd::usdgeom::mesh': { points: [[i, 0, 0], [i + 1, 0, 0], [i, 1, 0]], faceVertexIndices: [0, 1, 2] },
    } })),
  ],
});

type Doc = collab.CollabSession['doc'];
/** A room as an owner left it before the slot said how it spells paths. */
function olderRoom(doc: Doc, text: string): void {
  collab.createModelSlot(doc, 'm0', { name: 'model.ifcx', order: 0 });
  collab.seedFromIfcx(doc, text, { slot });
}

async function inRoom(run: (doc: Doc, share: (text: string) => ReturnType<typeof ownerShares>, blobStore: collab.MemoryBlobStore) => Promise<void>): Promise<void> {
  const session = await collab.createCollabSession({ roomId: `paths-${Math.random()}`, user, provider: 'memory' });
  const blobStore = new collab.MemoryBlobStore();
  try {
    await run(session.doc, (text) => ownerShares(session, blobStore, text), blobStore);
  } finally {
    session.dispose();
  }
}

/** The owner shares the file, read anew. Gives back where each wall of theirs is in the room. */
async function ownerShares(session: collab.CollabSession, blobStore: collab.MemoryBlobStore, text: string): Promise<Record<string, string | null>> {
  const { dataStore: store, schemaVersion } = await read(text);
  const result = await runOwnerSeed({
    session, seed: { models: [{ modelId: 'm', name: 'model.ifcx', store, isIfcx: true, meshes: null, idOffset: 0, schemaVersion, fileName: 'model.ifcx' }] },
    collab, geomApi: collab, makeBlobStore: async () => blobStore,
    parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined), roomModels: new Map([['m', slot]]),
    stampBaseline: (path) => path, isCurrent: () => true, confirmRelay: async () => true, onPhase: () => {}, onProgress: () => {},
  });
  assert.equal(result?.phase, 'ready');
  const walls = Array.from(store.entities.expressId).filter((id) => store.entities.getTypeName(id) === 'IfcWall');
  return Object.fromEntries(walls.map((id) => [store.entities.getGlobalId(id), pathForEntity(store, id)]));
}

/** The walls of the room with the name and the number of meshes each has there. */
const wallsOf = (doc: Doc): Record<string, [unknown, number]> => Object.fromEntries(
  Array.from(collab.iterEntities(doc)).flatMap(([path, entity]) => {
    const { attributes } = collab.entityToJSON(entity);
    const name = attributes['bsi::ifc::prop::Name'];
    return name === undefined ? [] : [[path, [name, collab.getGeometryRef(doc, path)?.geomIds.length ?? 0]]];
  }),
);

/** What someone who joined the room saves, after describing the wall `edited` there. */
async function savedByJoiner(doc: Doc, blobStore: collab.MemoryBlobStore, edited: string, onlyChanges = false) {
  const { reconstructor, store } = joiner(doc, blobStore, 'r1');
  try {
    await reconstructor.reconstruct();
    const state = store.state();
    const modelId = roomModelIdFor('r1', 'm0');
    const model = state.models.get(modelId)?.ifcDataStore;
    assert.ok(model);
    const id = Array.from(model.entities.expressId).find((row) => model.entities.getGlobalId(row) === edited);
    assert.ok(id, `${edited} is in the room`);
    const view = new MutablePropertyView(model.properties, modelId);
    view.setAttribute(id, 'Description', 'edited');
    const { content } = new Ifc5Exporter(model, null, view).export({
      stripPathPrefix: roomExportPathPrefix(state, modelId), ...(onlyChanges ? { visibleOnly: true, isolatedEntityIds: new Set([id]) } : {}),
    });
    return (JSON.parse(content) as { data: { path: string; children?: Record<string, string>; attributes?: Record<string, unknown> }[] }).data;
  } finally {
    reconstructor.teardown();
  }
}

describe('the paths of an IFCX file in a new room (#14966)', () => {
  const walls = ['wall', '/wall', '//wall', 'a/wall', '/a/wall', '0aBcDeFgHiJkLmNoPqRsT1'];

  it('every path stays an element of its own, with its own geometry', () => inRoom(async (doc, share) => {
    const paths = await share(fileOf(walls));
    assert.deepEqual(paths, Object.fromEntries(walls.map((path) => [path, `/m0/${path}`])));
    assert.deepEqual(wallsOf(doc), Object.fromEntries(walls.map((path) => [`/m0/${path}`, [path, 1]])));
  }));

  for (const wall of walls) {
    it(`a file saved from the room has the original paths, and the edit of ${wall} is on ${wall}`, () => inRoom(async (doc, share, blobStore) => {
      await share(fileOf(walls));
      const nodes = await savedByJoiner(doc, blobStore, `/m0/${wall}`);
      const saved = nodes.filter(({ attributes }) => attributes?.['bsi::ifc::class']);
      assert.deepEqual(saved.map(({ path }) => path).sort(), ['project', 'storey', ...walls].sort());
      for (const { path, attributes } of saved) {
        if (walls.includes(path)) assert.equal(attributes?.['bsi::ifc::prop::Name'], path);
        assert.equal(attributes?.['bsi::ifc::prop::Description'], path === wall ? 'edited' : undefined, path);
      }
      const children = Object.values(saved.find(({ path }) => path === 'storey')?.children ?? {});
      assert.deepEqual(children.sort(), [...walls].sort());
    }));

    it(`the edit of ${wall} saved from the room and laid over the original file changes ${wall} alone`, () => inRoom(async (doc, share, blobStore) => {
      const original = fileOf(walls);
      await share(original);
      const changes = JSON.stringify({ ...JSON.parse(original), data: await savedByJoiner(doc, blobStore, `/m0/${wall}`, true) });
      const { entities } = await parseFederatedIfcx([{ name: 'original.ifcx', buffer: bytes(original) }, { name: 'changes.ifcx', buffer: bytes(changes) }]);
      const ids = Array.from(entities.expressId).filter((id) => entities.getTypeName(id) === 'IfcWall');
      assert.deepEqual(Object.fromEntries(ids.map((id) => [entities.getGlobalId(id), entities.getDescription(id)])),
        Object.fromEntries(walls.map((path) => [path, path === wall ? 'edited' : ''])));
    }));
  }

  it('an element that is gone leaves its geometry and its edits to nobody else', () => inRoom(async (doc, share) => {
    const text = fileOf(['wall', '/wall'], ['/project', '/storey']);
    collab.createModelSlot(doc, 'm0', { name: 'model.ifcx', order: 0, paths: 'verbatim' });
    collab.seedFromIfcx(doc, text, { slot: collab.getModelSlot(doc, 'm0') });
    collab.deleteEntity(doc, '/m0//wall');
    const paths = await share(text);
    assert.deepEqual(paths, { wall: '/m0/wall', '/wall': '/m0//wall' });
    assert.deepEqual(wallsOf(doc), { '/m0/wall': ['wall', 1] });
  }));
});

describe('the paths of an IFCX file in a room from before (#14966)', () => {
  const text = fileOf(['/wall', '//wall']);

  it('are spelled as they were', () => inRoom(async (doc, share) => {
    olderRoom(doc, text);
    const paths = await share(text);
    assert.deepEqual(paths, { '/wall': '/m0/wall', '//wall': '/m0//wall' });
    assert.deepEqual(wallsOf(doc), { '/m0/wall': ['/wall', 1], '/m0//wall': ['//wall', 1] });
    assert.equal(collab.getModelSlot(doc, 'm0')?.paths, undefined, 'the entry is not added later');
  }));

  it('an element that is gone leaves its geometry and its edits to nobody else', () => inRoom(async (doc, share) => {
    olderRoom(doc, text);
    collab.deleteEntity(doc, '/m0/wall');
    const paths = await share(text);
    assert.deepEqual(paths, { '/wall': '/m0/wall', '//wall': '/m0//wall' });
    assert.deepEqual(wallsOf(doc), { '/m0//wall': ['//wall', 1] });
  }));

  it('a file saved from it has the paths it always had', () => inRoom(async (doc, share, blobStore) => {
    olderRoom(doc, text);
    await share(text);
    const paths = (await savedByJoiner(doc, blobStore, '/m0/wall')).filter(({ attributes }) => attributes?.['bsi::ifc::class']).map(({ path }) => path);
    assert.deepEqual(paths.sort(), ['/project', '/storey', '/wall', '//wall'].sort());
  }));
});
