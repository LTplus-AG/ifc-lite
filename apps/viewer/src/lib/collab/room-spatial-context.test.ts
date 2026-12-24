/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act, createElement } from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as collab from '@ifc-lite/collab';
import { buildIfcxDataStore, IfcParser, EMPTY_SOURCE_BYTES, extractGeoreferencingOnDemand, parseIfcx } from '@ifc-lite/parser';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef.js';
import { totalYupOffset } from '@/lib/geo/coordinate-frame.js';
import { hasUsableMapGeoref, viewerPointToProjected } from '@/lib/geo/pick-to-geo.js';
import { buildShareSeed } from './share-scope.js';
import { buildGeometryResultFromMeshes } from './geometry-sync.js';
import { roomSlotRef } from './model-slot-ref.js';
import { createRoomSpatialContext, decodeRoomSpatialContext, restoreRoomSpatialFacts } from './room-spatial-context.js';
import { ownerShare, joiner, geomApi, sweepApi, roomYjs as Y } from '@/test/collab-room-harness.js';
import type { FederatedModel } from '@/store/types.js';
import { useViewerStore, type ViewerState } from '@/store/index.js';
import { createStore } from 'zustand/vanilla';
import { createDataSlice } from '@/store/slices/dataSlice.js';
import { createModelSlice } from '@/store/slices/modelSlice.js';
import { createMutationSlice } from '@/store/slices/mutationSlice.js';
import { createCollabSlice } from '@/store/slices/collabSlice.js';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import type { Mutation } from '@ifc-lite/mutations';
import { attachRoomSpatialContextMirror } from './room-spatial-context-mirror.js';
import { createRoomReconstructor } from './room-reconstruct.js';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { ModelMetadataPanel } from '@/components/viewer/properties/ModelMetadataPanel.js';
import { render, cleanup, settle } from '@/test/render.js';
import { fixtureModels } from '@/test/store-fixture.js';

const sample = new URL('../../../public/samples/building-architecture.ifc', import.meta.url);
const frame: CoordinateInfo = {
  originShift: { x: 7, y: 11, z: -13 },
  wasmRtcOffset: { x: 4000, y: 5000, z: 6000 },
  wasmRtcFrame: { x: 4000, y: 5000, z: 6000, needsShift: true },
  originalBounds: { min: { x: 7, y: 11, z: -13 }, max: { x: 8, y: 12, z: -13 } },
  shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
  hasLargeCoordinates: true,
  buildingRotation: Math.PI / 3,
  lengthUnitScale: 0.001,
};

async function model(id: string, offset = 0): Promise<FederatedModel> {
  // A real SketchUp export supplies CRS, project mm units and a rotated map conversion.
  const bytes = readFileSync(sample);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const wall = dataStore.getEntitiesByType('IfcWall')[0] ?? dataStore.getEntitiesByType('IfcBuilding')[0];
  assert.ok(wall);
  // Stated invariant: room mesh coordinates are already shifted. Distinct IFC
  // and viewer offsets must be retained, irrespective of the triangle's shape.
  const mesh: MeshData = { expressId: wall.expressId + offset, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]), normals: new Float32Array(9), color: [1, 1, 1, 1] };
  return { id, name: 'georeferenced.ifc', ifcDataStore: dataStore,
    geometryResult: buildGeometryResultFromMeshes([mesh], structuredClone(frame)), schemaVersion: 'IFC4',
    visible: true, collapsed: false, loadedAt: 0, fileSize: dataStore.fileSize, idOffset: offset, maxExpressId: 100000, loadState: 'complete' };
}

function projectedPoint(model: FederatedModel) {
  const eff = getEffectiveGeoreference(model.ifcDataStore, model.geometryResult?.coordinateInfo);
  assert.ok(hasUsableMapGeoref(eff), 'World/coordinate consumers see the same usable CRS');
  const offset = totalYupOffset(model.geometryResult?.coordinateInfo);
  return viewerPointToProjected({ x: 0.25, y: 0.5, z: -0.75 }, eff,
    { x: -offset.x, y: -offset.y, z: -offset.z });
}

describe('room spatial context (#6499)', () => {
  for (const count of [1, 2]) it(`${count} shared model(s) preserve CRS, units and projected points through Yjs transport and rejoin`, async () => {
    const a = await model('A');
    const models = new Map([[a.id, a]]);
    if (count === 2) {
      const b = await model('B', 1000000);
      b.geometryResult!.coordinateInfo.originShift.x = 29;
      models.set(b.id, b);
    }
    const seed = buildShareSeed(models, 'A', 'all');
    const ownerDoc = collab.createCollabDoc();
    const blobs = new collab.MemoryBlobStore();
    const slots = new Map(seed.models.map((m, i) => [m.modelId, roomSlotRef(i)]));
    assert.equal((await ownerShare(ownerDoc, blobs, seed.models, slots)).outcome?.phase, 'ready');
    const doc = collab.createCollabDoc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(ownerDoc));
    const guest = joiner(doc, blobs, 'geo-test');
    const previousViewerState = useViewerStore.getState();
    try {
      await guest.reconstructor.reconstruct();
      assert.equal(guest.store.state().models.size, count);
      const received = [...guest.store.state().models.values()];
      useViewerStore.setState(fixtureModels(...received));
      for (let i = 0; i < count; i++) {
        const original = [...models.values()][i], shared = received[i];
        assert.deepEqual(projectedPoint(shared), projectedPoint(original));
        const georef = extractGeoreferencingOnDemand(shared.ifcDataStore!);
        assert.equal(georef?.projectedCRS?.name, 'EPSG:32760');
        assert.equal(georef?.projectedCRS?.mapUnitScale, 0.001);
        assert.equal(shared.ifcDataStore?.lengthUnitScale, 0.001);
        assert.equal(georef?.mapConversion?.id, 0, 'source STEP resource ids are not recipient entity refs');
        assert.deepEqual(shared.geometryResult?.coordinateInfo, original.geometryResult?.coordinateInfo);
        assert.equal(shared.geometryResult?.meshes.length, 1);
        // The same transported facts remain usable without the original bytes
        // (the parser worker handoff contract), even though this room's source
        // field normally holds its reconstructed IFCX document.
        const sourceLess = { ...shared, ifcDataStore: { ...shared.ifcDataStore!, source: EMPTY_SOURCE_BYTES } };
        const panel = render(createElement(ModelMetadataPanel, { model: sourceLess }));
        assert.match(panel.textContent ?? '', /Length Unit.*Millimeters \(0\.001\)/,
          '#6499: source-less single and federated guests display the transported project units');
        cleanup();
        const unknownUnit = { ...sourceLess, ifcDataStore: { ...sourceLess.ifcDataStore, lengthUnitScale: undefined } };
        assert.doesNotMatch(render(createElement(ModelMetadataPanel, { model: unknownUnit })).textContent ?? '', /Length Unit/,
          'missing source and unit facts must not invent a declared metre unit');
        cleanup();
      }
      // A renderer may change its local frame; it must not mutate persisted room facts.
      received[0].geometryResult!.coordinateInfo.originShift.x = -999;
      assert.equal(decodeRoomSpatialContext(collab.getModelSlot(doc, 'm0')!.spatialContext)!.coordinateInfo?.originShift.x, frame.originShift.x);
      received[0].geometryResult!.coordinateInfo.originShift.x = frame.originShift.x;
      // A real peer edit triggers a fresh snapshot store, with cached mesh blobs.
      collab.setAttribute(doc, [...collab.iterEntities(doc)][0][0], 'bsi::ifc::prop::Name', 'Edited name');
      await guest.reconstructor.reconstruct();
      assert.deepEqual(projectedPoint([...guest.store.state().models.values()][0]), projectedPoint(a));
      assert.deepEqual(guest.notices, []);
    } finally {
      cleanup();
      useViewerStore.setState(previousViewerState);
      guest.reconstructor.teardown(); doc.destroy(); ownerDoc.destroy();
    }
  });

  for (const field of ['georeferencing', 'lengthUnitScale'] as const) it(`metadata card refreshes an in-place received ${field} fact`, async () => {
    const a = await model('A');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'all');
    await ownerShare(doc, blobs, seed.models, new Map([[a.id, roomSlotRef(0)]]));
    const session = await collab.createCollabSession({ roomId: 'metadata-refresh', provider: 'memory', doc,
      user: { id: 'reader', name: 'Reader', color: '#123456' } });
    const previous = useViewerStore.getState();
    useViewerStore.setState({ ...fixtureModels(a), ifcDataStore: a.ifcDataStore, editEnabled: true,
      collabSession: session, collabRoomId: 'metadata-refresh', collabRole: 'admin',
      collabRoomModels: new Map([[a.id, roomSlotRef(0)]]), georefMutations: new Map(),
      mutationViews: new Map(), undoStacks: new Map(), redoStacks: new Map() });
    const detach = attachRoomSpatialContextMirror(useViewerStore, session);
    try {
      await settle();
      const panel = render(createElement(ModelMetadataPanel, { model: a }));
      assert.match(panel.textContent ?? '', /EPSG:32760/);
      assert.match(panel.textContent ?? '', /Length Unit.*Millimeters \(0\.001\)/);
      const originalStore = a.ifcDataStore;
      const entities = JSON.stringify(doc.getMap('entities').toJSON());
      const slot = collab.getModelSlot(doc, 'm0')!;
      act(() => {
        doc.getMap('models').set('m0', { ...slot,
          spatialContext: { ...slot.spatialContext, [field]: field === 'georeferencing' ? null : 0.0254 } });
      });
      await settle();
      assert.equal(useViewerStore.getState().models.get(a.id)!.ifcDataStore, originalStore,
        'the canonical metadata mirror retains store identity');
      assert.equal(JSON.stringify(doc.getMap('entities').toJSON()), entities);
      if (field === 'georeferencing') assert.doesNotMatch(panel.textContent ?? '', /EPSG:32760/,
        '#6499: a cleared received fact removes the old CRS card');
      else assert.match(panel.textContent ?? '', /Length Unit.*Inches \(0\.0254\)/,
        '#6499: received declared units refresh without rebuilding the store');
    } finally {
      cleanup(); detach(); session.dispose(); doc.destroy(); useViewerStore.setState(previous, true);
    }
  });

  it('captures georeference edits and copies the live coordinate frame before seeding', async () => {
    const a = await model('A');
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'active', new Map([[a.id, { mapConversion: { eastings: 12345 } }]]));
    const context = decodeRoomSpatialContext(seed.models[0].spatialContext)!;
    assert.equal(context.georeferencing?.mapConversion?.eastings, 12345);
    a.geometryResult!.coordinateInfo.originShift.x = 999;
    assert.equal(context.coordinateInfo?.originShift.x, 7);
  });

  it('live owner edit and undo reach a connected peer without changing dense IFCX entities', async () => {
    const a = await model('A'), privateModel = await model('private');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'all');
    await ownerShare(doc, blobs, seed.models, new Map([[a.id, roomSlotRef(0)]]));
    const session = await collab.createCollabSession({ roomId: 'spatial-edit', provider: 'memory', doc,
      user: { id: 'owner', name: 'Owner', color: '#123456' } });
    const peerDoc = collab.createCollabDoc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    const send = (update: Uint8Array) => Y.applyUpdate(peerDoc, update);
    doc.on('update', send);
    const peer = joiner(peerDoc, blobs, 'spatial-edit-peer');
    const previous = useViewerStore.getState();
    useViewerStore.setState({ models: new Map([[a.id, a], [privateModel.id, privateModel]]), activeModelId: a.id,
      ifcDataStore: a.ifcDataStore, editEnabled: true, collabRoomId: 'spatial-edit', collabRole: 'admin',
      collabSession: session, collabRoomModels: new Map([[a.id, roomSlotRef(0)]]), georefMutations: new Map(),
      undoStacks: new Map(), redoStacks: new Map() });
    const detach = attachRoomSpatialContextMirror(useViewerStore, session);
    try {
      await peer.reconstructor.reconstruct();
      const entities = JSON.stringify(peerDoc.getMap('entities').toJSON());
      const original = extractGeoreferencingOnDemand(a.ifcDataStore!)!.mapConversion!.eastings;
      useViewerStore.getState().setGeorefField(a.id, 'mapConversion', 'eastings', original + 2500, original);
      await peer.reconstructor.reconstruct();
      const received = [...peer.store.state().models.values()][0];
      const geo = extractGeoreferencingOnDemand(received.ifcDataStore!)!;
      assert.equal(geo.mapConversion?.eastings, original + 2500);
      assert.equal(geo.transformMatrix?.[12], original + 2500, 'derived matrix matches the edited conversion');
      assert.equal(JSON.stringify(peerDoc.getMap('entities').toJSON()), entities, 'STEP ids never mutate dense IFCX entity rows');
      useViewerStore.getState().undo(a.id);
      await peer.reconstructor.reconstruct();
      assert.equal(extractGeoreferencingOnDemand([...peer.store.state().models.values()][0].ifcDataStore!)?.mapConversion?.eastings, original);
      const slot = JSON.stringify(doc.getMap('models').toJSON());
      useViewerStore.getState().setGeorefField(privateModel.id, 'mapConversion', 'eastings', 0, original);
      assert.equal(JSON.stringify(doc.getMap('models').toJSON()), slot, 'private model edits never reach shared metadata');
      useViewerStore.setState({ collabRole: 'viewer' });
      useViewerStore.getState().setGeorefField(a.id, 'mapConversion', 'eastings', 0, original);
      assert.equal(JSON.stringify(doc.getMap('models').toJSON()), slot, 'viewer role cannot edit shared georeferencing');
    } finally {
      detach(); doc.off('update', send); peer.reconstructor.teardown(); peerDoc.destroy(); session.dispose();
      useViewerStore.setState(previous, true);
    }
  });

  it('#13037 keeps an editor’s published georeference during an entity reconstruction', async () => {
    const source = await model('A');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const seed = buildShareSeed(new Map([[source.id, source]]), source.id, 'all');
    await ownerShare(doc, blobs, seed.models, new Map([[source.id, roomSlotRef(0)]]));
    const roomId = 'reconstruct-georeference';
    const session = await collab.createCollabSession({ roomId, provider: 'memory', doc,
      user: { id: 'writer', name: 'Writer', color: '#654321' } });
    const writer = createStore<ViewerState>()((set, get, api) => ({ ...useViewerStore.getInitialState(),
      ...createModelSlice(set, get, api), ...createDataSlice(set, get, api),
      ...createMutationSlice(set, get, api), ...createCollabSlice(set, get, api) }));
    writer.setState({ collabRoomId: roomId, collabRole: 'editor', collabSession: session, editEnabled: true });
    const reconstructor = createRoomReconstructor({
      roomId, session, collab, geomApi, sweepApi, blobStore: blobs,
      parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true }),
      get: writer.getState, setRoomModels: (models) => writer.setState({ collabRoomModels: models }),
      notify: (message) => assert.fail(message), applied: () => ({ loc: new Map(), yaw: new Map() }), reconcile: () => {},
    });
    const detach = attachRoomSpatialContextMirror(writer, session);
    try {
      await reconstructor.reconstruct();
      const [loaded] = writer.getState().models.values();
      assert.ok(loaded?.ifcDataStore);
      const original = extractGeoreferencingOnDemand(loaded.ifcDataStore)!.mapConversion!.eastings;
      const edited = original + 2500;
      writer.getState().setGeorefField(loaded.id, 'mapConversion', 'eastings', edited, original);
      const publishedEastings = () => decodeRoomSpatialContext(collab.getModelSlot(doc, 'm0')?.spatialContext)
        ?.georeferencing?.mapConversion?.eastings;
      assert.equal(publishedEastings(), edited);

      const [path] = [...collab.iterEntities(doc)][0];
      collab.setAttribute(doc, path, 'bsi::ifc::prop::Name', 'Edited by a peer');
      await reconstructor.reconstruct();
      const refreshed = writer.getState().models.get(loaded.id)?.ifcDataStore;
      assert.ok(refreshed);
      assert.notEqual(refreshed, loaded.ifcDataStore, 'a peer edit replaced the dense entity table');
      assert.equal(publishedEastings(), edited, 'the reconstruction must not republish the old baseline');
      assert.equal(extractGeoreferencingOnDemand(refreshed)?.mapConversion?.eastings, edited);
      assert.equal(writer.getState().getGeorefMutations(loaded.id)?.mapConversion?.eastings, edited);
      assert.equal(writer.getState().canUndo(loaded.id), true);
    } finally {
      detach(); reconstructor.teardown(); session.dispose();
    }
  });

  it('writer metadata reaches the native owner and later owner edits replace the writer overlay without echo', async () => {
    const a = await model('A');
    const sourceGeo = extractGeoreferencingOnDemand(a.ifcDataStore!)!;
    const doc = collab.createCollabDoc(), writerDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'all');
    await ownerShare(doc, blobs, seed.models, new Map([[a.id, roomSlotRef(0)]]));
    Y.applyUpdate(writerDoc, Y.encodeStateAsUpdate(doc));
    const reconstructed = joiner(writerDoc, blobs, 'writer');
    await reconstructed.reconstructor.reconstruct();
    const b = [...reconstructed.store.state().models.values()][0];
    const ownerSession = await collab.createCollabSession({ roomId: 'coherent', provider: 'memory', doc,
      user: { id: 'native-owner', name: 'Owner', color: '#123456' } });
    const writerSession = await collab.createCollabSession({ roomId: 'coherent', provider: 'memory', doc: writerDoc,
      user: { id: 'writer', name: 'Writer', color: '#654321' } });
    const makeStore = (m: FederatedModel, session: typeof ownerSession) => {
      const api = createStore<ViewerState>()((set, get, api) => ({ ...useViewerStore.getInitialState(),
        ...createModelSlice(set, get, api), ...createDataSlice(set, get, api),
        ...createMutationSlice(set, get, api), ...createCollabSlice(set, get, api) }));
      api.setState({ models: new Map([[m.id, m]]), activeModelId: m.id, ifcDataStore: m.ifcDataStore,
        editEnabled: true, collabRoomId: 'coherent', collabRole: 'admin', collabSession: session,
        collabRoomModels: new Map([[m.id, roomSlotRef(0)]]) });
      return api;
    };
    const owner = makeStore(a, ownerSession), writer = makeStore(b, writerSession);
    const stopOwner = attachRoomSpatialContextMirror(owner, ownerSession), stopWriter = attachRoomSpatialContextMirror(writer, writerSession);
    let ownerUpdates = 0, writerUpdates = 0;
    const sendOwner = (update: Uint8Array) => { ownerUpdates++; Y.applyUpdate(writerDoc, update); };
    const sendWriter = (update: Uint8Array) => { writerUpdates++; Y.applyUpdate(doc, update); };
    doc.on('update', sendOwner); writerDoc.on('update', sendWriter);
    try {
      const entities = JSON.stringify(doc.getMap('entities').toJSON());
      const original = sourceGeo.mapConversion!.eastings;
      writer.getState().setGeorefField(b.id, 'mapConversion', 'eastings', original + 2500, original);
      const received = extractGeoreferencingOnDemand(owner.getState().models.get(a.id)!.ifcDataStore!)!;
      assert.equal(received.mapConversion?.eastings, original + 2500);
      assert.equal(received.mapConversion?.id, sourceGeo.mapConversion?.id, 'native resource ids remain valid');
      assert.equal(received.projectedCRS?.id, sourceGeo.projectedCRS?.id);
      assert.equal(ownerUpdates, 1); assert.equal(writerUpdates, 1, 'incoming metadata produces no publication echo');
      const exported = new StepExporter(owner.getState().models.get(a.id)!.ifcDataStore!).export({
        schema: 'IFC4', includeGeometry: true, georefMutations: owner.getState().georefMutations.get(a.id) });
      const bytes = exported.content.slice();
      const reparsed = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
      assert.equal(extractGeoreferencingOnDemand(reparsed)?.mapConversion?.eastings, original + 2500);
      assert.equal(reparsed.entityIndex.byType.get('IFCMAPCONVERSION')?.length, 1, 'no duplicate conversion on native export');
      assert.equal(reparsed.entityIndex.byType.get('IFCPROJECTEDCRS')?.length, 1);
      // Dense IFCX id 0 is a real element, while geo history also uses 0.
      // An incoming metadata update may prune only the georef namespace.
      const unrelated: Mutation = { id: 'entity-zero-undo', type: 'UPDATE_ATTRIBUTE', timestamp: 0,
        modelId: b.id, entityId: 0, attributeName: 'Name', oldValue: 'original', newValue: 'local name' };
      const unrelatedRedo: Mutation = { ...unrelated, id: 'entity-zero-redo', attributeName: 'Description' };
      const geoUndo = writer.getState().undoStacks.get(b.id)![0];
      const geoRedo: Mutation = { ...geoUndo, id: 'geo-redo' };
      writer.setState({ undoStacks: new Map([[b.id, [unrelated, geoUndo]]]),
        redoStacks: new Map([[b.id, [unrelatedRedo, geoRedo]]]),
        mutationBatchTags: new Map([[unrelated.id, 'local'], [unrelatedRedo.id, 'local-redo'],
          [geoUndo.id, 'geo'], [geoRedo.id, 'geo-redo']]) });
      const writerHistory = writer.getState().undoStacks;
      const writerRedo = writer.getState().redoStacks;
      const writerOverlay = writer.getState().georefMutations;
      const record = doc.getMap<Record<string, unknown>>('models').get('m0')!;
      doc.getMap('models').set('m0', { ...record, name: 'Renamed without spatial changes' });
      assert.equal(writer.getState().undoStacks, writerHistory, 'a slot rename preserves pending geo and entity undo');
      assert.equal(writer.getState().redoStacks, writerRedo, 'a slot rename preserves pending geo and entity redo');
      assert.equal(writer.getState().georefMutations, writerOverlay, 'unrelated metadata does not replace the geo overlay');
      owner.getState().setGeorefField(a.id, 'mapConversion', 'eastings', original + 5000, original + 2500);
      const current = writer.getState().models.get(b.id)!;
      assert.equal(getEffectiveGeoreference(current.ifcDataStore, current.geometryResult?.coordinateInfo,
        writer.getState().georefMutations.get(b.id))?.mapConversion?.eastings, original + 5000, 'old writer overlay cannot mask the owner update');
      assert.equal(extractGeoreferencingOnDemand(current.ifcDataStore!)?.mapConversion?.id, 0, 'dense IFCX recipient has no source resource ids');
      assert.deepEqual(writer.getState().undoStacks.get(b.id), [unrelated]);
      assert.deepEqual(writer.getState().redoStacks.get(b.id), [unrelatedRedo]);
      assert.deepEqual([...writer.getState().mutationBatchTags], [[unrelated.id, 'local'], [unrelatedRedo.id, 'local-redo']]);
      assert.equal(ownerUpdates, 3); assert.equal(writerUpdates, 3);
      assert.equal(JSON.stringify(doc.getMap('entities').toJSON()), entities);
      assert.equal(JSON.stringify(writerDoc.getMap('entities').toJSON()), entities);
      // #6499: explicit absence is a fact, not deletion of the owner's
      // immutable native resource provenance. Restoring/editing must reuse it.
      const beforeClear = collab.getModelSlot(writerDoc, 'm0')!;
      writerDoc.getMap('models').set('m0', { ...beforeClear,
        spatialContext: { ...beforeClear.spatialContext, georeferencing: null } });
      assert.equal(extractGeoreferencingOnDemand(owner.getState().models.get(a.id)!.ifcDataStore!), null);
      writerDoc.getMap('models').set('m0', beforeClear);
      owner.getState().setGeorefField(a.id, 'mapConversion', 'eastings', original + 7500, original + 5000);
      const afterRestore = new StepExporter(owner.getState().models.get(a.id)!.ifcDataStore!).export({
        schema: 'IFC4', includeGeometry: true, georefMutations: owner.getState().georefMutations.get(a.id) });
      const restoredBytes = afterRestore.content.slice();
      const restoredExport = await new IfcParser().parseColumnar(restoredBytes.buffer as ArrayBuffer);
      assert.equal(restoredExport.entityIndex.byType.get('IFCMAPCONVERSION')?.length, 1,
        'clear/restore/edit must not duplicate the native conversion');
      assert.equal(restoredExport.entityIndex.byType.get('IFCPROJECTEDCRS')?.length, 1);
      assert.equal(extractGeoreferencingOnDemand(restoredExport)?.mapConversion?.eastings, original + 7500);
      const restoredOwner = extractGeoreferencingOnDemand(owner.getState().models.get(a.id)!.ifcDataStore!)!;
      assert.equal(restoredOwner.mapConversion?.id, sourceGeo.mapConversion?.id);
      assert.equal(restoredOwner.mapConversion?.sourceCRS, sourceGeo.mapConversion?.sourceCRS);
      assert.equal(restoredOwner.mapConversion?.targetCRS, sourceGeo.mapConversion?.targetCRS);
      assert.equal(restoredOwner.projectedCRS?.id, sourceGeo.projectedCRS?.id);
      const restoredWriter = extractGeoreferencingOnDemand(writer.getState().models.get(b.id)!.ifcDataStore!)!;
      assert.equal(restoredWriter.mapConversion?.id, 0);
      assert.equal(restoredWriter.mapConversion?.sourceCRS, 0);
      assert.equal(restoredWriter.mapConversion?.targetCRS, 0);
      assert.equal(restoredWriter.projectedCRS?.id, 0);
    } finally {
      stopOwner(); stopWriter(); doc.off('update', sendOwner); writerDoc.off('update', sendWriter);
      reconstructed.reconstructor.teardown(); ownerSession.dispose(); writerSession.dispose();
    }
  });

  it('an IFCX file keeps its georeferencing on the node it has it on, with the value of the room (#14805)', async () => {
    const node = (path: string, code: string, children = {}, more = {}) => ({ path, children, attributes: { 'bsi::ifc::class': { code, uri: 'u' }, ...more } });
    const place = { IfcProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
      IfcMapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 450, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 } };
    const text = JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
      data: [node('/m1/project', 'IfcProject', { site: '/m1/site' }), node('/m1/site', 'IfcSite', {}, { 'ifclite::georeference::v1': place })] });
    const bytes = new TextEncoder().encode(text).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(bytes), bytes), context = decodeRoomSpatialContext(createRoomSpatialContext(store, undefined, { mapConversion: { eastings: 2600500 } }));
    assert.ok(context);
    restoreRoomSpatialFacts(store, context);
    const { data } = JSON.parse(new Ifc5Exporter(store).export({ stripPathPrefix: '/m1' }).content) as { data: Array<{ path: string; attributes?: Record<string, typeof place> }> };
    const carriers = data.filter(({ attributes }) => attributes?.['ifclite::georeference::v1']);
    assert.deepEqual(carriers.map(({ path }) => path), ['/site']);
    assert.equal(carriers[0].attributes!['ifclite::georeference::v1'].IfcMapConversion.Eastings, 2600500);
  });

  it('old persisted slots retain zero coordinates and never invent a CRS', async () => {
    const a = await model('A');
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'all');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    await ownerShare(doc, blobs, seed.models, new Map([[a.id, roomSlotRef(0)]]));
    doc.getMap('models').set('m0', { name: 'old room', order: 0 });
    const guest = joiner(doc, blobs, 'old-room');
    try {
      await guest.reconstructor.reconstruct();
      const shared = [...guest.store.state().models.values()][0];
      assert.equal(shared.geometryResult?.meshes.length, 1);
      assert.equal(getEffectiveGeoreference(shared.ifcDataStore), null);
      assert.deepEqual(shared.geometryResult?.coordinateInfo.originShift, { x: 0, y: 0, z: 0 });
      assert.deepEqual(guest.notices, []);
    } finally { guest.reconstructor.teardown(); doc.destroy(); }
  });

  it('old source-backed rooms recover IFC facts without inventing an RTC frame', async () => {
    const a = await model('A');
    const seed = buildShareSeed(new Map([[a.id, a]]), a.id, 'all');
    seed.models[0].portableStepSource = a.ifcDataStore!.source.materialize();
    seed.models[0].portableStepSourceFormat = 'step';
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    await ownerShare(doc, blobs, seed.models, new Map([[a.id, roomSlotRef(0)]]));
    const record = doc.getMap('models').get('m0') as Record<string, unknown>;
    const { spatialContext: _omitted, ...legacyRecord } = record;
    doc.getMap('models').set('m0', legacyRecord);
    const guest = joiner(doc, blobs, 'source-backed-old-room');
    try {
      await guest.reconstructor.reconstruct();
      const shared = [...guest.store.state().models.values()][0];
      assert.equal(extractGeoreferencingOnDemand(shared.ifcDataStore!)?.projectedCRS?.name, 'EPSG:32760');
      assert.equal(shared.ifcDataStore?.lengthUnitScale, 0.001);
      assert.deepEqual(shared.geometryResult?.coordinateInfo.originShift, { x: 0, y: 0, z: 0 });
      assert.equal(shared.geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
      assert.deepEqual(guest.notices, []);
    } finally { guest.reconstructor.teardown(); doc.destroy(); }
  });

  it('rejects unsupported and non-finite remote metadata before it poisons coordinate arithmetic', async () => {
    const a = await model('A');
    const valid = createRoomSpatialContext(a.ifcDataStore!, frame);
    for (const bad of [null, [], { ...valid, version: 2 }, { ...valid, lengthUnitScale: -1 },
      { ...valid, coordinateInfo: { ...frame, originShift: { x: Infinity, y: 0, z: 0 } } },
      { ...valid, georeferencing: { hasGeoreference: true, projectedCRS: { id: 0, name: 'EPSG:32760', mapUnitScale: NaN } } },
      // #12262: an ePSet_RigidOperation reports the ePSet source; it is refused like an IfcRigidOperation.
      { ...valid, georeferencing: { hasGeoreference: true, source: 'ePSetMapConversion',
        mapConversion: { id: 1, operation: 'rigidOperation', sourceCRS: 0, targetCRS: 0, eastings: 8.5, northings: 47.25, orthogonalHeight: 0 } } },
      // #13379: coerced non-string sources, invalid CRS kind, and non-finite siteOrigin are refused.
      { ...valid, georeferencing: { hasGeoreference: true, source: ['mapConversion'] } },
      { ...valid, georeferencing: { hasGeoreference: true, source: { toString: () => 'siteLocation' } } },
      { ...valid, georeferencing: { hasGeoreference: true, source: 'toString' } },
      { ...valid, georeferencing: { hasGeoreference: true, projectedCRS: { id: 0, name: 'EPSG:4326', kind: 'projected' } } },
      { ...valid, coordinateInfo: { ...frame, siteOrigin: { x: Number.NaN, y: 0, z: 0 } } }]) {
      assert.throws(() => decodeRoomSpatialContext(bad), /invalid or unsupported spatial metadata/);
    }
    const rich = decodeRoomSpatialContext({
      ...valid,
      georeferencing: {
        hasGeoreference: true,
        source: 'mapConversion',
        projectedCRS: { id: 0, kind: 'geographic', name: 'EPSG:4326', mapUnitResolved: true, wellKnownText: 'GEOGCS["WGS 84"]' },
      },
      coordinateInfo: { ...frame, siteOrigin: { x: 1, y: 2, z: 3 } },
    });
    assert.equal(rich?.georeferencing?.projectedCRS?.kind, 'geographic');
    assert.equal(rich?.georeferencing?.projectedCRS?.mapUnitResolved, true);
    assert.equal(rich?.georeferencing?.projectedCRS?.wellKnownText, 'GEOGCS["WGS 84"]');
    assert.deepEqual(rich?.coordinateInfo?.siteOrigin, { x: 1, y: 2, z: 3 });
  });
});
