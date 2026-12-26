/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Owner-side 3D mesh hydration for remote peer geometry (#14903).
 *
 * When the owner shares a model from a local file, the owner keeps its own
 * `IfcDataStore` and `geometryResult` instead of running `room-reconstruct.ts`.
 * When a peer creates an element or replaces an element's geometry blob in the
 * room, the owner must hydrate those mesh blobs into its live `geometryResult`
 * so the owner sees the peer's 3D geometry without reloading.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import { convergeGeometryOntoRtcAnchor } from '@ifc-lite/geometry/rtc-rebase';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { rotateMesh, translateMesh } from '@/components/viewer/undrawn-moves.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release.js';
import { bringToLevel } from '@/lib/held-lift.js';
import { moveElementMesh } from '@/lib/model-placement/move-element.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { ZERO_ROTATION } from '@/lib/model-placement/rotation.js';
import { requestRemesh, setRemeshClientFactory, type RemeshClientLike } from '@/lib/remesh/remesh-service.js';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { publishMove } from '@/store/slices/mutation-room-history.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { entityForPath } from './entity-paths.js';
import { encodeMesh } from './mesh-codec.js';
import { noteOrigin } from './sent-edits.js';

const MODEL = 'owner-3d-model';
const OTHER_MODEL = 'unrelated-active-model';

const MINIMAL_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('owner.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  '#10=IFCCARTESIANPOINT((0.,0.,0.));',
  '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
  '#12=IFCLOCALPLACEMENT($,#11);',
  "#40=IFCBUILDING('0bldg00000000000000000',$,'B',$,$,#12,$,$,.ELEMENT.,$,$,$);",
  "#41=IFCBUILDINGSTOREY('0storey000000000000000',$,'S0',$,$,#12,$,$,.ELEMENT.,0.);",
  "#45=IFCWALL('0existingwall000000000',$,'Existing',$,$,#12,$,$,$);",
  "#50=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#40));",
  "#51=IFCRELAGGREGATES('1relagg000000000000000',$,$,$,#40,(#41));",
  "#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#45),#41);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

async function parseMinimalStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(MINIMAL_IFC);
  return new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
}

function makeMesh(expressId: number, triangles = 1, yOffset = 0): MeshData {
  const positions = new Float32Array(triangles * 9);
  const normals = new Float32Array(triangles * 9);
  const indices = new Uint32Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    const base = t * 9;
    positions[base] = t; positions[base + 1] = yOffset; positions[base + 2] = 0;
    positions[base + 3] = t + 1; positions[base + 4] = yOffset; positions[base + 5] = 0;
    positions[base + 6] = t + 1; positions[base + 7] = yOffset + 2.5; positions[base + 8] = 0;
    for (let v = 0; v < 3; v++) normals[base + v * 3 + 2] = 1;
    indices[t * 3] = t * 3;
    indices[t * 3 + 1] = t * 3 + 1;
    indices[t * 3 + 2] = t * 3 + 2;
  }
  return {
    expressId,
    ifcType: 'IfcWall',
    positions,
    normals,
    indices,
    color: [0.8, 0.8, 0.8, 1],
  };
}

function makePeerDoc(ownerDoc: RoomDoc): RoomDoc {
  const peerDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
  return peerDoc;
}

function syncFromPeer(peerDoc: RoomDoc, ownerDoc: RoomDoc): void {
  roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.ok(predicate(), `timed out waiting for: ${label}`);
}

async function uploadMeshBlob(mesh: MeshData): Promise<string> {
  const blobStore = await collab.createIndexedDbBlobStore();
  const meta = await blobStore.put(encodeMesh(mesh));
  return meta.hash;
}

async function startOwnerRoom(opts: { idOffset?: number; otherActiveModel?: boolean; secondWall?: boolean } = {}) {
  const stepText = opts.secondWall
    ? MINIMAL_IFC.replace('(#45),#41);', "(#45,#60),#41);\n#60=IFCWALL('0secondwall00000000000',$,'Second',$,$,#12,$,$,$);")
    : MINIMAL_IFC;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(stepText).buffer, { disableWorkerScan: true });
  const idOffset = opts.idOffset ?? 0;
  const existingMesh = makeMesh(45 + idOffset, 1, 0);
  const initialMeshes = opts.secondWall ? [existingMesh, makeMesh(60 + idOffset, 1, 2)] : [existingMesh];
  const geometryResult = {
    meshes: initialMeshes,
    totalTriangles: initialMeshes.length,
    totalVertices: initialMeshes.length * 3,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2.5, z: 0 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2.5, z: 0 } },
      hasLargeCoordinates: false,
    },
  };
  const ownerModel = {
    ...fixtureModel(MODEL),
    ifcDataStore: store,
    geometryResult,
    idOffset,
    maxExpressId: 100,
    schemaVersion: 'IFC4' as const,
  };
  const models = new Map([[MODEL, ownerModel]]);
  let activeModelId = MODEL;
  if (opts.otherActiveModel) {
    const otherStore = await parseMinimalStore();
    models.set(OTHER_MODEL, {
      ...fixtureModel(OTHER_MODEL),
      ifcDataStore: otherStore,
      geometryResult: {
        meshes: [makeMesh(45, 1, 0)],
        totalTriangles: 1,
        totalVertices: 3,
        coordinateInfo: geometryResult.coordinateInfo,
      },
      idOffset: 0,
      maxExpressId: 100,
      schemaVersion: 'IFC4' as const,
    });
    activeModelId = OTHER_MODEL;
  }
  const view = new MutablePropertyView(store.properties, MODEL);
  useViewerStore.setState({
    models,
    activeModelId,
    ifcDataStore: models.get(activeModelId)!.ifcDataStore,
    geometryResult: models.get(activeModelId)!.geometryResult,
    geometryUpdateTick: 0,
    pendingMeshEdits: null,
    pendingMeshTranslations: null,
    pendingMeshRotations: null,
    pendingElementMoves: null,
    hiddenEntities: new Set(),
    mutationViews: new Map([[MODEL, view]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    collabGeometryNotice: null,
  });
  const roomId = `owner-3d-${crypto.randomUUID()}`;
  await useViewerStore.getState().startCollab({
    roomId,
    role: 'admin',
    seed: {
      models: [{
        modelId: MODEL,
        name: 'owner.ifc',
        store,
        isIfcx: false,
        meshes: initialMeshes,
        idOffset,
        schemaVersion: 'IFC4',
        fileName: 'owner.ifc',
      }],
    },
  });
  const session = useViewerStore.getState().collabSession;
  assert.ok(session, 'owner collab session started');
  return { store, view, session, doc: session.doc as RoomDoc };
}

afterEach(() => {
  useViewerStore.getState().stopCollab();
});

describe('owner-side 3D mesh hydration for remote peer geometry (#14903)', () => {
  it('hydrates a newly added peer wall when geometryRef arrives asynchronously after entity create', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0peerwall0000000000000';

    // Step 1: peer creates the wall entity (no geometryRef yet, matching real authoring flow).
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Joiner Wall' },
      });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path);
    assert.ok(localId !== null, 'owner allocated overlay expressId for peer wall');
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);

    // Step 2: peer finishes uploading mesh blob and writes geometry + geometryRef.
    const meshHash = await uploadMeshBlob(makeMesh(999, 2, 3));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'owner geometryResult receives peer wall mesh',
    );
    const state = useViewerStore.getState();
    const meshes = state.models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === globalId);
    assert.equal(meshes.length, 1);
    assert.equal(meshes[0].indices.length, 6, '2 triangles hydrated');
    assert.equal(meshes[0].positions[1], 3, 'vertex Y matches peer blob');
    assert.equal(state.models.get(MODEL)!.geometryResult!.totalTriangles, 3, 'existing 1 + new 2');
    assert.ok(state.pendingMeshEdits?.ids.has(globalId), 'renderer notified via pendingMeshEdits');
  });

  it('hydrates when entity create and geometryRef arrive in the same transaction', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0peercol00000000000000';
    const meshHash = await uploadMeshBlob(makeMesh(777, 1, 7));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcColumn',
        attributes: { 'bsi::ifc::class': { code: 'IfcColumn' } },
      });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path);
    assert.ok(localId !== null);
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'single-txn entity + geometryRef hydrated',
    );
    const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === globalId)!;
    assert.equal(mesh.positions[1], 7);
  });

  it('replaces an existing entity mesh without duplicates when a peer updates geometryRef, and prunes on clear', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);

    const resizedHash = await uploadMeshBlob(makeMesh(45, 4, 1));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, resizedHash, { type: 'mesh', source: 'mesh-blob', blobHash: resizedHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [resizedHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.totalTriangles === 4,
      'owner existing wall mesh replaced with 4-triangle resize',
    );
    const afterResize = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === globalId);
    assert.equal(afterResize.length, 1, 'no duplicate meshes');
    assert.equal(afterResize[0].positions[1], 1);

    // Clearing geometryRef prunes the mesh cleanly.
    peerDoc.transact(() => { collab.clearGeometryRef(peerDoc, path); });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === globalId).length === 0,
      'clearing geometryRef prunes owner mesh',
    );
  });

  it('applies live usd::xformop placement onto a newly hydrated peer mesh', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0movedpeerwall00000000';
    const meshHash = await uploadMeshBlob(makeMesh(888, 1, 0));

    // Peer creates wall + sets baseline & moved placement BEFORE uploading mesh blob.
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.setPlacementBaseline(peerDoc, path, { location: [0, 0, 0] });
      collab.setEntityPlacement(peerDoc, path, { location: [5, 0, 2] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    // Clear any pre-mesh pending translation so we prove post-hydrate reconcile re-applies it.
    useViewerStore.setState({ pendingMeshTranslations: null });

    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId)
        && useViewerStore.getState().pendingMeshTranslations?.has(globalId) === true,
      'post-hydrate placement reconciled onto peer wall mesh',
    );
    const delta = useViewerStore.getState().pendingMeshTranslations!.get(globalId);
    assert.deepEqual(delta, [5, 2, -0]);
  });

  it('routes federated idOffset meshes to the shared model without leaking into an unrelated active model', async () => {
    const { store, doc } = await startOwnerRoom({ idOffset: 10_000, otherActiveModel: true });
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0fedwall00000000000000';
    const meshHash = await uploadMeshBlob(makeMesh(55, 2, 4));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    assert.ok(globalId >= 10_000, 'globalId carries federation idOffset');

    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'federated shared model received re-homed mesh',
    );
    const otherMeshes = useViewerStore.getState().models.get(OTHER_MODEL)!.geometryResult!.meshes;
    assert.equal(otherMeshes.length, 1, 'unrelated active model untouched');
    assert.ok(!otherMeshes.some((m) => m.expressId === globalId));
  });

  it('surfaces surfacesNotLoaded notice without throwing when a peer geometry blob is missing', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0missingblobwall000000';
    const missingHash = '0'.repeat(64);

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.createGeometry(peerDoc, missingHash, { type: 'mesh', source: 'mesh-blob', blobHash: missingHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [missingHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => Boolean(useViewerStore.getState().collabGeometryNotice),
      'owner notified when peer geometry blob is unavailable',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice!, /geometry|textures|surface/i);
  });

  it('wakes up and hydrates when geometryRef arrives before the geometry map entry', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0outoforderwall0000000';
    const meshHash = await uploadMeshBlob(makeMesh(333, 2, 5));

    // Transaction 1: entity + geometryRef arrive BEFORE doc.getMap('geometry') has meshHash.
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    assert.equal(
      (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      false,
      'not hydrated before geometry map entry exists',
    );

    // Transaction 2: geometry map entry arrives later and wakes the waiting path.
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'waiting path hydrated after geometry map entry arrived',
    );
  });

  it('unhides and re-hydrates when a peer deletes and later restores an entity with geometryRef', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0restoredwall000000000';
    const meshHash = await uploadMeshBlob(makeMesh(444, 1, 2));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const firstId = entityForPath(store, path)!;
    const firstGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, firstId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === firstGlobalId),
      'initial peer wall hydrated',
    );

    // Peer deletes the wall -> owner hides it.
    peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
    syncFromPeer(peerDoc, doc);
    assert.ok(useViewerStore.getState().hiddenEntities.has(firstGlobalId), 'deleted peer wall hidden');

    // Peer restores the wall with its geometryRef -> owner allocates live overlay entity, hydrates mesh, and keeps it visible.
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
        geometryRef: { geomIds: [meshHash] },
      });
    });
    syncFromPeer(peerDoc, doc);

    const restoredId = entityForPath(store, path)!;
    const restoredGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, restoredId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === restoredGlobalId),
      'restored peer wall hydrated',
    );
    assert.ok(!useViewerStore.getState().hiddenEntities.has(restoredGlobalId), 'restored wall is visible');
  });

  it('ignores stale hydration if the entity is deleted or collab stops before the blob finishes', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0deletedfastwall000000';
    const meshHash = await uploadMeshBlob(makeMesh(555, 1, 9));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    // Immediately delete the entity synchronously before IndexedDB blob fetch resolves.
    peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
    syncFromPeer(peerDoc, doc);

    await new Promise((resolve) => setTimeout(resolve, 120));
    const meshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    assert.ok(!meshes.some((m) => m.expressId === globalId), 'deleted entity never receives stale mesh');
  });

  it('keeps the owner local edit when edited locally while a remote mesh fetch is in flight, then accepts later remote updates', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);
    const stalePeerHash = await uploadMeshBlob(makeMesh(45, 3, 11));
    const localMesh = makeMesh(globalId, 5, 22);

    // Remote peer sends a 3-triangle mesh -> owner starts fetching stalePeerHash asynchronously.
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, stalePeerHash, { type: 'mesh', source: 'mesh-blob', blobHash: stalePeerHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [stalePeerHash] });
    });
    syncFromPeer(peerDoc, doc);

    // Before the remote blob fetch finishes, the owner edits the same element locally
    // (replaceEntityMeshes + mirrorEntityGeometry, matching remesh-service.ts).
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[globalId, [localMesh]]]), undefined, 'own');
    useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [localMesh]);

    // Wait for both the stale remote fetch and local mirror upload to settle.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const afterLocal = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === globalId);
    assert.equal(afterLocal.length, 1);
    assert.equal(afterLocal[0].indices.length, 15, 'local 5-triangle edit won over stale in-flight remote mesh');
    assert.equal(afterLocal[0].positions[1], 22, 'owner sees local mesh, not stale remote mesh');

    // A later remote edit AFTER the owner's local edit still applies cleanly.
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    const newerPeerHash = await uploadMeshBlob(makeMesh(45, 2, 33));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, newerPeerHash, { type: 'mesh', source: 'mesh-blob', blobHash: newerPeerHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [newerPeerHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === globalId)?.positions[1] === 33,
      'later remote edit after local edit applies cleanly',
    );
  });

  it('keeps the owner local edit when a peer shape arrives while the owner upload is still in flight', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);
    const peerHash = await uploadMeshBlob(makeMesh(45, 3, 14));
    const localMesh = makeMesh(globalId, 5, 25);

    // Slow down the owner's IndexedDB blob put so the peer edit arrives mid-upload (P7 repro).
    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let releasePut!: () => void;
    const putGate = new Promise<void>((resolve) => { releasePut = resolve; });
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      get: (hash: string) => realBlobs.get(hash),
      put: async (data: Uint8Array) => {
        await putGate;
        return realBlobs.put(data);
      },
    }));

    // Owner edits locally (5 triangles) and starts the slow upload.
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[globalId, [localMesh]]]), undefined, 'own');
    useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [localMesh]);

    // While owner's upload is still in flight, peer's 3-triangle shape arrives.
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [peerHash] });
    });
    syncFromPeer(peerDoc, doc);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(
      useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === globalId)?.indices.length,
      15,
      'peer shape does not overwrite screen while owner upload is in flight',
    );

    // Finish the owner's upload; room and screen must both end on the owner's 5-triangle shape.
    releasePut();
    await waitFor(
      () => {
        const ref = collab.getGeometryRef(doc, path);
        return Boolean(ref?.geomIds.length && ref.geomIds[0] !== peerHash);
      },
      'owner upload committed to room',
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    const finalMeshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === globalId);
    assert.equal(finalMeshes.length, 1);
    assert.equal(finalMeshes[0].indices.length, 15, 'screen stays on owner 5-triangle shape matching room');
    assert.equal(finalMeshes[0].positions[1], 25);
  });

  it('keeps an owner-hidden element hidden when a peer changes its shape', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);
    useViewerStore.getState().hideEntities([globalId]);
    assert.ok(useViewerStore.getState().hiddenEntities.has(globalId));

    const resizedHash = await uploadMeshBlob(makeMesh(45, 4, 6));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, resizedHash, { type: 'mesh', source: 'mesh-blob', blobHash: resizedHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [resizedHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.totalTriangles === 4,
      'owner mesh updated behind the scenes',
    );
    assert.ok(useViewerStore.getState().hiddenEntities.has(globalId), 'owner-hidden element stays hidden');
  });

  it('refuses replacing a colour-merged mesh instead of drawing both old and new shapes', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);
    const model = useViewerStore.getState().models.get(MODEL)!;
    const mergedMesh: MeshData = { ...makeMesh(globalId, 2, 0), entityIds: new Uint32Array([globalId, globalId + 1]) };
    useViewerStore.setState({
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        geometryResult: { ...model.geometryResult!, meshes: [mergedMesh], totalTriangles: 2, totalVertices: 6 },
      }),
    });

    const peerHash = await uploadMeshBlob(makeMesh(45, 3, 5));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [peerHash] });
    });
    syncFromPeer(peerDoc, doc);

    await waitFor(
      () => Boolean(useViewerStore.getState().collabGeometryNotice),
      'colour-merged refusal notice raised',
    );
    const meshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    assert.equal(meshes.length, 1, 'no duplicate mesh drawn beside colour-merged mesh');
    assert.equal(meshes[0].indices.length, 6);
    assert.match(useViewerStore.getState().collabGeometryNotice!, /shares one mesh/i);
  });

  it('re-checks pending batch entries at flush time when a peer deletes the element during the 16 ms batch window', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const fastPath = '/m0/0batchdelwall000000000';
    const slowPath = '/m0/0batchslowwall00000000';
    const fastHash = await uploadMeshBlob(makeMesh(701, 2, 3));
    const slowHash = await uploadMeshBlob(makeMesh(702, 2, 4));

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let fastDone!: () => void;
    const fastResolved = new Promise<void>((resolve) => { fastDone = resolve; });
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (hash: string) => {
        if (hash === slowHash) await slowGate;
        const bytes = await realBlobs.get(hash);
        if (hash === fastHash) queueMicrotask(fastDone);
        return bytes;
      },
    }));

    try {
      // Peer adds both walls at once: fastPath finishes first and sits in pendingFlush while slowPath keeps activeWorkers > 1.
      peerDoc.transact(() => {
        for (const [p, h] of [[fastPath, fastHash], [slowPath, slowHash]] as const) {
          collab.createEntity(peerDoc, p, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
          collab.createGeometry(peerDoc, h, { type: 'mesh', source: 'mesh-blob', blobHash: h });
          collab.setGeometryRef(peerDoc, p, { geomIds: [h] });
        }
      });
      syncFromPeer(peerDoc, doc);
      const fastLocalId = entityForPath(store, fastPath)!;
      const fastGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, fastLocalId);
      const slowLocalId = entityForPath(store, slowPath)!;
      const slowGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, slowLocalId);

      // Wait immediately (0 ms microtask) for fastPath to enter pendingFlush, then delete ~3 ms later inside the 16 ms batch window.
      let fastTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        fastResolved,
        new Promise<never>((_, reject) => { fastTimer = setTimeout(() => reject(new Error('fast blob not fetched')), 1500); }),
      ]).finally(() => { if (fastTimer) clearTimeout(fastTimer); });
      await new Promise((resolve) => setTimeout(resolve, 3));
      peerDoc.transact(() => { collab.deleteEntity(peerDoc, fastPath); });
      syncFromPeer(peerDoc, doc);
      releaseSlow();

      await waitFor(
        () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === slowGlobalId),
        'slow sibling hydrated and batch flushed',
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      const meshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
      assert.ok(!meshes.some((m) => m.expressId === fastGlobalId), 'deleted element never drawn by stale pending batch');
      assert.ok(useViewerStore.getState().hiddenEntities.has(fastGlobalId), 'deleted element stays hidden');
    } finally {
      releaseSlow();
    }
  });

  it('re-checks pending batch entries at flush time when the owner edits locally during the 16 ms batch window', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const wallPath = '/m0/0existingwall000000000';
    const slowPath = '/m0/0batchslow2wall0000000';
    const wallGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, 45);
    const peerHash = await uploadMeshBlob(makeMesh(45, 3, 12));
    const slowHash = await uploadMeshBlob(makeMesh(703, 2, 4));
    const localMesh = makeMesh(wallGlobalId, 5, 29);

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let peerDone!: () => void;
    const peerResolved = new Promise<void>((resolve) => { peerDone = resolve; });
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (hash: string) => {
        if (hash === slowHash) await slowGate;
        const bytes = await realBlobs.get(hash);
        if (hash === peerHash) queueMicrotask(peerDone);
        return bytes;
      },
    }));

    try {
      peerDoc.transact(() => {
        collab.createGeometry(peerDoc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerDoc, wallPath, { geomIds: [peerHash] });
        collab.createEntity(peerDoc, slowPath, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
        collab.createGeometry(peerDoc, slowHash, { type: 'mesh', source: 'mesh-blob', blobHash: slowHash });
        collab.setGeometryRef(peerDoc, slowPath, { geomIds: [slowHash] });
      });
      syncFromPeer(peerDoc, doc);
      const slowLocalId = entityForPath(store, slowPath)!;
      const slowGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, slowLocalId);

      // Wait immediately (0 ms microtask) for peerHash to enter pendingFlush, then edit locally ~3 ms later inside the 16 ms batch window.
      let peerTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        peerResolved,
        new Promise<never>((_, reject) => { peerTimer = setTimeout(() => reject(new Error('peer blob not fetched')), 1500); }),
      ]).finally(() => { if (peerTimer) clearTimeout(peerTimer); });
      await new Promise((resolve) => setTimeout(resolve, 3));
      useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[wallGlobalId, [localMesh]]]), undefined, 'own');
      useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [localMesh]);
      releaseSlow();

      await waitFor(
        () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === slowGlobalId),
        'slow sibling hydrated and batch flushed',
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
      const wallMeshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === wallGlobalId);
      assert.equal(wallMeshes.length, 1);
      assert.equal(wallMeshes[0].indices.length, 15, 'owner 5-triangle edit is not overwritten by stale pending batch entry');
      assert.equal(wallMeshes[0].positions[1], 29);
    } finally {
      releaseSlow();
    }
  });

  it('hydrates peer-changed shapes on same-model reconnect without warning when nothing changed, and names left-out shapes when changed', async () => {
    const { store, doc } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    const existingMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes[0];

    // 1. Same-model reconnect when nothing changed while away: no notice at all.
    useViewerStore.getState().stopCollab();
    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [existingMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(useViewerStore.getState().collabGeometryNotice, null, 'no notice on clean reconnect');

    // 2. Disconnect again; while away, a peer reshapes Existing wall to 4 triangles.
    const resizedHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const peerDoc = makePeerDoc(doc);
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, resizedHash, { type: 'mesh', source: 'mesh-blob', blobHash: resizedHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [resizedHash] });
    });
    const peerUpdate = roomYjs.encodeStateAsUpdate(peerDoc);
    useViewerStore.getState().stopCollab();

    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-1', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    roomYjs.applyUpdate(peerSession.doc as RoomDoc, peerUpdate);
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    // Owner rejoins the SAME room with the SAME open model (seed finds existing slot).
    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [existingMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });

    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.totalTriangles === 4,
      'same-model reconnect hydrates peer-changed 4-triangle shape',
    );
    assert.match(
      useViewerStore.getState().collabGeometryNotice ?? '',
      /Existing.*could not be written into your file/i,
      'owner is warned that Existing stays unchanged in local file / IFC download',
    );
    // Explicitly check Download IFC writes the unchanged STEP wall (no Representation written for #45).
    const exported = await exportModelStep({
      dataStore: store,
      modelId: MODEL,
      mutationView: useViewerStore.getState().mutationViews.get(MODEL),
      options: { schema: 'IFC4', applyMutations: true },
      scheduleState: null,
    });
    const bytes = typeof exported.content === 'string' ? new TextEncoder().encode(exported.content) : Uint8Array.from(exported.content);
    const reparsed = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    assert.equal(reparsed.getEntity(45)?.attributes[6], null, 'Download IFC keeps original wall without the peer 4-triangle shape');
  });

  it('gives an honest warning on fresh-file reconnect without false reshaped notices or re-downloads on a second unchanged reconnect, while still showing later peer changes', async () => {
    const { doc } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    // Add 3 extra existing walls to the room (4 total) to mirror a multi-element reopened model.
    const extraPaths = ['/m0/0extra1wall00000000000', '/m0/0extra2wall00000000000', '/m0/0extra3wall00000000000'];
    const extraHashes = await Promise.all(extraPaths.map((_, i) => uploadMeshBlob(makeMesh(60 + i, 1, i))));
    const peerDoc = makePeerDoc(doc);
    peerDoc.transact(() => {
      extraPaths.forEach((p, i) => {
        collab.createEntity(peerDoc, p, {
          ifcClass: 'IfcWall',
          attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': `Extra ${i + 1}` },
        });
        collab.createGeometry(peerDoc, extraHashes[i], { type: 'mesh', source: 'mesh-blob', blobHash: extraHashes[i] });
        collab.setGeometryRef(peerDoc, p, { geomIds: [extraHashes[i]] });
      });
    });
    const seedExtraUpdate = roomYjs.encodeStateAsUpdate(peerDoc);
    useViewerStore.getState().stopCollab();

    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-2', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    roomYjs.applyUpdate(peerSession.doc as RoomDoc, seedExtraUpdate);
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    // Parse a fresh reopened store containing Existing (#45) + Extra 1..3 (#60..62) with local meshes.
    const extraStep = MINIMAL_IFC.replace(
      "(#45),#41);",
      "(#45,#60,#61,#62),#41);\n"
      + "#60=IFCWALL('0extra1wall00000000000',$,'Extra 1',$,$,#12,$,$,$);\n"
      + "#61=IFCWALL('0extra2wall00000000000',$,'Extra 2',$,$,#12,$,$,$);\n"
      + "#62=IFCWALL('0extra3wall00000000000',$,'Extra 3',$,$,#12,$,$,$);",
    );
    const reopenedStore = await new IfcParser().parseColumnar(new TextEncoder().encode(extraStep).buffer, { disableWorkerScan: true });
    const reopenedMeshes = [makeMesh(45, 1, 0), makeMesh(60, 1, 0), makeMesh(61, 1, 1), makeMesh(62, 1, 2)];
    const model = useViewerStore.getState().models.get(MODEL)!;
    useViewerStore.setState({
      collabGeometryNotice: null,
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        ifcDataStore: reopenedStore,
        geometryResult: { ...model.geometryResult!, meshes: reopenedMeshes, totalTriangles: 4, totalVertices: 12 },
      }),
    });

    // 1. Reopened file joins existing room -> keeps local meshes and shows honest reopened notice.
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: reopenedStore, isIfcx: false, meshes: reopenedMeshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.match(
      useViewerStore.getState().collabGeometryNotice ?? '',
      /after reopening the file.*missing here and in your IFC download/i,
      'first reopened join shows honest reopened notice',
    );

    // 2. Leave and rejoin with the SAME reopened store when NOBODY changed anything:
    // must NOT re-download any shapes and must NOT emit a false "added or reshaped" notice!
    useViewerStore.getState().stopCollab();
    const origReplace = useViewerStore.getState().replaceEntityMeshes;
    let replaceCalls = 0;
    useViewerStore.setState({
      collabGeometryNotice: null,
      replaceEntityMeshes: (...args) => { replaceCalls++; return origReplace(...args); },
    });
    try {
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store: reopenedStore, isIfcx: false, meshes: reopenedMeshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(replaceCalls, 0, 'no shapes re-downloaded or replaced on unchanged second reconnect');
      assert.doesNotMatch(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /added or reshaped/i,
        'no false reshaped notice when nobody changed anything',
      );
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /after reopening the file.*missing here and in your IFC download/i,
        'reopened notice stays shown for unchecked elements',
      );
    } finally {
      useViewerStore.setState({ replaceEntityMeshes: origReplace });
    }

    // 3. Leave again; while away, a peer REALLY reshapes Existing (#45) to 4 triangles.
    // Rejoining with the same store MUST hydrate #45 (and ONLY #45, not the 3 unchanged Extra walls!).
    const resizedHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    useViewerStore.getState().stopCollab();
    const peerSession2 = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-3', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession2.whenSynced;
    peerSession2.doc.transact(() => {
      collab.createGeometry(peerSession2.doc, resizedHash, { type: 'mesh', source: 'mesh-blob', blobHash: resizedHash });
      collab.setGeometryRef(peerSession2.doc, path, { geomIds: [resizedHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession2.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: reopenedStore, isIfcx: false, meshes: reopenedMeshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'peer change to Existing (#45) while away is hydrated on reconnect',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing/, 'only Existing is named');
    assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /Extra/, 'unchanged Extra walls are not falsely named');
  });

  it('notifies the owner with coalesced element names when live peer shapes are not in the STEP file, and stays silent when STEP Representation is written', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const reshapedHash = await uploadMeshBlob(makeMesh(45, 3, 5));
    const shapelessHash = await uploadMeshBlob(makeMesh(801, 2, 1));
    const shapelessPath = '/m0/0shapelesswall00000000';

    // 1. Peer reshapes Existing wall (#45) without STEP Representation -> live notice names "Existing".
    useViewerStore.setState({ collabGeometryNotice: null });
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, reshapedHash, { type: 'mesh', source: 'mesh-blob', blobHash: reshapedHash });
      collab.setGeometryRef(peerDoc, '/m0/0existingwall000000000', { geomIds: [reshapedHash] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.totalTriangles === 3,
      'reshaped wall hydrated',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing.*could not be written into your file/i);

    // 2. Peer adds a new wall without STEP Representation -> coalesced notice names both "Existing" and "Shapeless".
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, shapelessPath, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Shapeless' },
      });
      collab.createGeometry(peerDoc, shapelessHash, { type: 'mesh', source: 'mesh-blob', blobHash: shapelessHash });
      collab.setGeometryRef(peerDoc, shapelessPath, { geomIds: [shapelessHash] });
    });
    syncFromPeer(peerDoc, doc);
    const shapelessId = entityForPath(store, shapelessPath)!;
    const shapelessGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, shapelessId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === shapelessGlobalId),
      'shapeless peer wall hydrated',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing, Shapeless/);

    // Verify Download IFC still holds #45 unchanged and writes Shapeless without a STEP Representation.
    const exported = await exportModelStep({
      dataStore: store,
      modelId: MODEL,
      mutationView: useViewerStore.getState().mutationViews.get(MODEL),
      options: { schema: 'IFC4', applyMutations: true },
      scheduleState: null,
    });
    const bytes = typeof exported.content === 'string' ? new TextEncoder().encode(exported.content) : Uint8Array.from(exported.content);
    const reparsed = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    assert.equal(reparsed.getEntity(45)?.attributes[6], null);
    assert.equal(reparsed.getEntity(reparsed.entities.getExpressIdByGlobalId('0shapelesswall00000000'))?.attributes[6], null);

    // 3. Peer adds a wall WITH a STEP Representation -> hydrates silently (no shapeNotInFile false alarm).
    useViewerStore.setState({ collabGeometryNotice: null });
    const fullRepPath = '/m0/0fullrepwall0000000000';
    const repPath = '/m0/ifc-lite-ref-rep99';
    const fullRepHash = await uploadMeshBlob(makeMesh(802, 2, 2));
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, repPath, {
        ifcClass: 'IfcProductDefinitionShape',
        attributes: { 'bsi::ifc::class': { code: 'IfcProductDefinitionShape' } },
      });
      collab.createEntity(peerDoc, fullRepPath, {
        ifcClass: 'IfcWall',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall' },
          'bsi::ifc::prop::Name': 'FullRep',
          'bsi::ifc::prop::Representation': { 'ifc-lite::entityPath': repPath },
        },
      });
      collab.createGeometry(peerDoc, fullRepHash, { type: 'mesh', source: 'mesh-blob', blobHash: fullRepHash });
      collab.setGeometryRef(peerDoc, fullRepPath, { geomIds: [fullRepHash] });
    });
    syncFromPeer(peerDoc, doc);
    const fullRepId = entityForPath(store, fullRepPath)!;
    const fullRepGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, fullRepId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === fullRepGlobalId),
      'wall with STEP Representation hydrated',
    );
    assert.equal(useViewerStore.getState().collabGeometryNotice, null, 'no shapeNotInFile warning when STEP Representation exists');
  });

  it('still warns on a peer mesh-only reshape even when the owner had previously written slot 6 locally, and combines colour-merged + shapeNotInFile notices in one batch', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);

    // Owner locally wrote slot 6 (Representation) on #45 (e.g. space-envelope-write.ts), NOT from the room.
    const view = useViewerStore.getState().getMutationView(MODEL)!;
    view.setPositionalAttribute(45, 6, '#99');
    useViewerStore.setState({ collabGeometryNotice: null });

    // Peer sends a mesh-only reshape for #45 -> must STILL warn because slot 6 did not come from the room.
    const reshapedHash = await uploadMeshBlob(makeMesh(45, 3, 7));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, reshapedHash, { type: 'mesh', source: 'mesh-blob', blobHash: reshapedHash });
      collab.setGeometryRef(peerDoc, '/m0/0existingwall000000000', { geomIds: [reshapedHash] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.totalTriangles === 3,
      'reshaped wall hydrated after local slot 6 write',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing.*could not be written into your file/i);

    // Now test colour-merged refusal + unmerged shapeless peer wall arriving in the same batch: both notices appear.
    const model = useViewerStore.getState().models.get(MODEL)!;
    const mergedMesh: MeshData = { ...makeMesh(45, 2, 0), entityIds: new Uint32Array([45, 999]) };
    useViewerStore.setState({
      collabGeometryNotice: null,
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        geometryResult: { ...model.geometryResult!, meshes: [mergedMesh], totalTriangles: 2, totalVertices: 6 },
      }),
    });
    const mergedUpdateHash = await uploadMeshBlob(makeMesh(45, 4, 2));
    const batchWallPath = '/m0/0batchsibling000000000';
    const batchWallHash = await uploadMeshBlob(makeMesh(805, 2, 3));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, mergedUpdateHash, { type: 'mesh', source: 'mesh-blob', blobHash: mergedUpdateHash });
      collab.setGeometryRef(peerDoc, '/m0/0existingwall000000000', { geomIds: [mergedUpdateHash] });
      collab.createEntity(peerDoc, batchWallPath, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Sibling' },
      });
      collab.createGeometry(peerDoc, batchWallHash, { type: 'mesh', source: 'mesh-blob', blobHash: batchWallHash });
      collab.setGeometryRef(peerDoc, batchWallPath, { geomIds: [batchWallHash] });
    });
    syncFromPeer(peerDoc, doc);
    const siblingId = entityForPath(store, batchWallPath)!;
    const siblingGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, siblingId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === siblingGlobalId),
      'unmerged sibling hydrated alongside colour-merged refusal',
    );
    const notice = useViewerStore.getState().collabGeometryNotice ?? '';
    assert.match(notice, /shares one mesh/i, 'colour-merged refusal is reported');
    assert.match(notice, /Sibling.*could not be written into your file/i, 'shapeNotInFile is not dropped by colour-merged refusal');
  });

  it('stores inverse-aligned preAlignment baselines when hydrating onto an aligned federated model', async () => {
    const { store, doc } = await startOwnerRoom({ idOffset: 10_000, otherActiveModel: true });
    const model = useViewerStore.getState().models.get(MODEL)!;
    // Model aligned by +90° about Y and +[100, 0, 50] translation: (x, y, z) -> (z + 100, y, -x + 50).
    const map = (x: number, y: number, z: number): [number, number, number] => [z + 100, y, -x + 50];
    useViewerStore.setState({
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        federationAlignmentStatus: 'same-crs',
        instanceAlignment: { frame: { map }, oversized: new Set<number>() },
        preAlignment: {
          positions: [new Float32Array(model.geometryResult!.meshes[0].positions)],
          normals: [new Float32Array(model.geometryResult!.meshes[0].normals)],
          origins: [undefined],
          geometryAabbs: [undefined],
          instancedGeometryAabbs: undefined,
          coordinateInfo: model.geometryResult!.coordinateInfo,
        },
      }),
    });

    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0alignedwall0000000000';
    // Peer mesh is in the aligned render frame: pre-aligned vertex (2, 3, 4) -> aligned (104, 3, 48).
    const alignedMesh = makeMesh(123, 1, 0);
    alignedMesh.positions.set([104, 3, 48, 105, 3, 48, 105, 5.5, 48]);
    const meshHash = await uploadMeshBlob(alignedMesh);

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
      });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);

    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'aligned model hydrated peer wall',
    );
    const updated = useViewerStore.getState().models.get(MODEL)!;
    const idx = updated.geometryResult!.meshes.findIndex((m) => m.expressId === globalId);
    const pre = updated.preAlignment!.positions[idx];
    // Inverse of map(2, 3, 4) = (104, 3, 48) must recover (2, 3, 4), so re-applying map lands back at (104, 3, 48).
    assert.ok(Math.abs(pre[0] - 2) < 1e-4 && Math.abs(pre[1] - 3) < 1e-4 && Math.abs(pre[2] - 4) < 1e-4, `preAlignment baseline was [${pre[0]}, ${pre[1]}, ${pre[2]}]`);
    const reAligned = map(pre[0], pre[1], pre[2]);
    assert.ok(Math.abs(reAligned[0] - 104) < 1e-4 && Math.abs(reAligned[1] - 3) < 1e-4 && Math.abs(reAligned[2] - 48) < 1e-4);
  });

  it('deduplicates missing-blob notices, throttles retries across unrelated peer edits, and hydrates after cooldown', async (t) => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0retrywall000000000000';
    const mesh = makeMesh(666, 2, 4);
    const encoded = encodeMesh(mesh);
    const realBlobs = await collab.createIndexedDbBlobStore();
    assert.ok(realBlobs.hashBytes);
    const expectedHash = realBlobs.hashBytes(encoded);

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    let fetchCount = 0;
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (hash: string) => {
        if (hash === expectedHash) fetchCount++;
        return realBlobs.get(hash);
      },
    }));

    let fakeNow = Date.now();
    t.mock.method(Date, 'now', () => fakeNow);
    let noticeCount = 0;
    const unsubNotice = useViewerStore.subscribe((next, prev) => {
      if (next.collabGeometryNotice && next.collabGeometryNotice !== prev.collabGeometryNotice) noticeCount++;
    });

    try {
      // Step 1: peer publishes geometryRef BEFORE blob exists -> 1 fetch, 1 notice.
      peerDoc.transact(() => {
        collab.createEntity(peerDoc, path, {
          ifcClass: 'IfcWall',
          attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
        });
        collab.createGeometry(peerDoc, expectedHash, { type: 'mesh', source: 'mesh-blob', blobHash: expectedHash });
        collab.setGeometryRef(peerDoc, path, { geomIds: [expectedHash] });
      });
      syncFromPeer(peerDoc, doc);

      const localId = entityForPath(store, path)!;
      const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
      await waitFor(() => noticeCount === 1, 'initial missing blob noticed once');
      assert.equal(fetchCount, 1);

      // Step 2: 20 unrelated peer Name edits within the cooldown -> 0 extra fetches, 0 extra notices.
      useViewerStore.setState({ collabGeometryNotice: null });
      for (let i = 0; i < 20; i++) {
        peerDoc.transact(() => {
          collab.setAttribute(peerDoc, '/m0/0existingwall000000000', 'bsi::ifc::prop::Name', `Edit ${i}`);
        });
        syncFromPeer(peerDoc, doc);
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(fetchCount, 1, '20 unrelated edits within cooldown do not re-fetch');
      assert.equal(noticeCount, 1, 'no duplicate toast during cooldown');

      // Step 3: after cooldown elapses with blob still missing -> retries once, still NO duplicate toast for same (path, hash).
      fakeNow += 11_000;
      peerDoc.transact(() => {
        collab.setAttribute(peerDoc, '/m0/0existingwall000000000', 'bsi::ifc::prop::Name', 'AfterCooldownStillMissing');
      });
      syncFromPeer(peerDoc, doc);
      await waitFor(() => fetchCount === 2, 'single retry after cooldown');
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(noticeCount, 1, 'still no duplicate toast for same missing (path, hash)');

      // Step 4: blob becomes available, cooldown elapses, next remote edit retries and hydrates cleanly.
      await realBlobs.put(encoded);
      fakeNow += 11_000;
      peerDoc.transact(() => {
        collab.setAttribute(peerDoc, '/m0/0existingwall000000000', 'bsi::ifc::prop::Name', 'TriggerRetry');
      });
      syncFromPeer(peerDoc, doc);

      await waitFor(
        () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
        'failed blob retried after cooldown and hydrated',
      );
    } finally {
      unsubNotice();
    }
  });

  it('re-hydrates when a peer updates blobHash in place under the same geomId, both live and on reconnect (ASTRA 3 #1)', async () => {
    const { store, doc } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const hashA = await uploadMeshBlob(makeMesh(45, 3, 2));
    const hashB = await uploadMeshBlob(makeMesh(45, 4, 5));
    const hashC = await uploadMeshBlob(makeMesh(45, 5, 9));

    // Initial shape under geomId 'shared-geom-1' with hashA.
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, 'shared-geom-1', { type: 'mesh', source: 'mesh-blob', blobHash: hashA });
      collab.setGeometryRef(peerDoc, path, { geomIds: ['shared-geom-1'] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 9,
      'initial 3-triangle mesh hydrated under shared-geom-1',
    );

    // Live in-place child Y.Map mutation: blobHash changes A -> B while geomIds stays ['shared-geom-1'].
    peerDoc.transact(() => {
      collab.getGeometry(peerDoc, 'shared-geom-1')?.set('blobHash', hashB);
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'in-place blobHash mutation A -> B hydrated live',
      1500,
    );

    // Reconnect case: leave room, peer mutates blobHash B -> C under same geomId, owner rejoins with same store.
    const currentMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes[0];
    useViewerStore.getState().stopCollab();
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-inplace', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.getGeometry(peerSession.doc, 'shared-geom-1')?.set('blobHash', hashC);
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [currentMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 15,
      'in-place blobHash mutation B -> C hydrated on reconnect',
      1500,
    );
  });

  it('reconciles cleared geometryRef and warns on unmapped peer additions or deletions made while away on same-store rejoin (ASTRA 3 #2 / READER D #2)', async () => {
    const extraStep = MINIMAL_IFC.replace(
      '(#45),#41);',
      "(#45,#60),#41);\n#60=IFCWALL('0secondwall00000000000',$,'Second',$,$,#12,$,$,$);",
    );
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(extraStep).buffer, { disableWorkerScan: true });
    const mesh45 = makeMesh(45, 1, 0);
    const mesh60 = makeMesh(60, 1, 2);
    const roomId = `owner-rejoin-delta-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const model = {
      ...fixtureModel(MODEL),
      ifcDataStore: store,
      schemaVersion: 'IFC4' as const,
      geometryResult: {
        meshes: [mesh45, mesh60],
        totalTriangles: 2,
        totalVertices: 6,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 5, z: 1 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 5, z: 1 } },
          hasLargeCoordinates: false,
        },
      },
    };
    const view = new MutablePropertyView(store.properties, MODEL);
    useViewerStore.setState({
      models: new Map([[MODEL, model]]),
      activeModelId: MODEL,
      ifcDataStore: store,
      geometryResult: model.geometryResult,
      geometryUpdateTick: 0,
      pendingMeshEdits: null,
      pendingMeshTranslations: null,
      pendingMeshRotations: null,
      pendingElementMoves: null,
      editEnabled: true,
      mutationViews: new Map([[MODEL, view]]),
      storeEditors: new Map(),
      undoStacks: new Map(),
      redoStacks: new Map(),
      hiddenEntities: new Set(),
      collabGeometryNotice: null,
    });
    const seedInput = {
      models: [{
        modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh45, mesh60],
        idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
      }],
    };
    await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedInput });
    useViewerStore.getState().stopCollab();

    // While owner is away: (a) clear geometryRef on #45 (keeping #60 seeded), (b) add a brand-new peer wall, (c) delete #60.
    const awayWallHash = await uploadMeshBlob(makeMesh(901, 2, 1));
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-away', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.setGeometryRef(peerSession.doc, '/m0/0existingwall000000000', { geomIds: [] });
      collab.createEntity(peerSession.doc, '/m0/0awayaddedwall00000000', {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'AwayWall' },
      });
      collab.createGeometry(peerSession.doc, awayWallHash, { type: 'mesh', source: 'mesh-blob', blobHash: awayWallHash });
      collab.setGeometryRef(peerSession.doc, '/m0/0awayaddedwall00000000', { geomIds: [awayWallHash] });
      collab.deleteEntity(peerSession.doc, '/m0/0secondwall00000000000');
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedInput });
    await waitFor(
      () => !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === 45),
      'cleared geometryRef on #45 pruned on rejoin',
      1500,
    );
    const meshesAfter = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    assert.ok(!meshesAfter.some((m) => m.expressId === 45), '#45 cleared mesh removed');
    assert.ok(!meshesAfter.some((m) => m.expressId === 60), '#60 deleted while away pruned');
    assert.ok(useViewerStore.getState().collabGeometryNotice, 'owner is explicitly notified of changes made while away');
  });

  it('ties shapeNotInFile to each shape change without inheriting earlier Representation, ignores local slot 6 on created records, and warns on clear (ASTRA 3 #3)', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);

    // 1. Peer creates wall with room Representation + mesh A (silent), then sends mesh-only B -> B MUST warn.
    const wallPath = '/m0/0repwallinherit0000000';
    const repPath = '/m0/ifc-lite-ref-rep101';
    const hashA = await uploadMeshBlob(makeMesh(810, 2, 1));
    const hashB = await uploadMeshBlob(makeMesh(810, 4, 3));
    useViewerStore.setState({ collabGeometryNotice: null });
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, repPath, { ifcClass: 'IfcProductDefinitionShape', attributes: { 'bsi::ifc::class': { code: 'IfcProductDefinitionShape' } } });
      collab.createEntity(peerDoc, wallPath, {
        ifcClass: 'IfcWall',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall' },
          'bsi::ifc::prop::Name': 'InheritWall',
          'bsi::ifc::prop::Representation': { 'ifc-lite::entityPath': repPath },
        },
      });
      collab.createGeometry(peerDoc, hashA, { type: 'mesh', source: 'mesh-blob', blobHash: hashA });
      collab.setGeometryRef(peerDoc, wallPath, { geomIds: [hashA] });
    });
    syncFromPeer(peerDoc, doc);
    const wallId = entityForPath(store, wallPath)!;
    const wallGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, wallId);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === wallGlobalId)?.indices.length === 6,
      'mesh A hydrated silently',
    );
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);

    // Later mesh-only B on same wall (no STEP Representation change) -> must warn!
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, hashB, { type: 'mesh', source: 'mesh-blob', blobHash: hashB });
      collab.setGeometryRef(peerDoc, wallPath, { geomIds: [hashB] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === wallGlobalId)?.indices.length === 12,
      'mesh B hydrated',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /InheritWall/, 'mesh-only B must not inherit A suppression');

    // 2. Peer creates shapeless wall, owner writes local slot 6 on that created record, then peer sends mesh -> must STILL warn.
    useViewerStore.setState({ collabGeometryNotice: null });
    const createdLocalRepPath = '/m0/0createdlocalrep000000';
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, createdLocalRepPath, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'LocalSlot6' },
      });
    });
    syncFromPeer(peerDoc, doc);
    const localSlotId = entityForPath(store, createdLocalRepPath)!;
    useViewerStore.getState().getMutationView(MODEL)!.setPositionalAttribute(localSlotId, 6, '#99');
    const localSlotHash = await uploadMeshBlob(makeMesh(811, 2, 2));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, localSlotHash, { type: 'mesh', source: 'mesh-blob', blobHash: localSlotHash });
      collab.setGeometryRef(peerDoc, createdLocalRepPath, { geomIds: [localSlotHash] });
    });
    syncFromPeer(peerDoc, doc);
    const localSlotGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localSlotId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === localSlotGlobalId),
      'LocalSlot6 wall hydrated',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /LocalSlot6/, 'local slot 6 on created record does not suppress warning');

    // 3. Peer clears geometryRef on existing source wall #45 -> mesh removed AND notice warns because STEP keeps it.
    useViewerStore.setState({ collabGeometryNotice: null });
    peerDoc.transact(() => {
      collab.setGeometryRef(peerDoc, '/m0/0existingwall000000000', { geomIds: [] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === 45),
      'cleared #45 mesh removed',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing/, 'clearing geometryRef warns that file still differs');
  });

  it('prunes standalone mesh on peer delete so Show All never revives it, avoids mesh leaks across delete/restore cycles, and preserves owner hide intent by path (ASTRA 3 #4)', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0delcyclewall000000000';
    const meshHash = await uploadMeshBlob(makeMesh(820, 2, 3));

    // Peer adds wall -> owner hydrates it and hides it explicitly.
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);
    const firstId = entityForPath(store, path)!;
    const firstGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, firstId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === firstGlobalId),
      'wall hydrated before hide',
    );
    useViewerStore.getState().hideEntities([firstGlobalId]);

    // Peer deletes wall -> standalone mesh MUST be pruned (Show All cannot bring it back).
    peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
    syncFromPeer(peerDoc, doc);
    assert.ok(
      !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === firstGlobalId),
      'deleted standalone mesh is pruned from geometryResult',
    );
    useViewerStore.getState().showAll();
    assert.ok(
      !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === firstGlobalId),
      'Show All cannot reveal a deleted peer mesh',
    );

    // Peer restores wall (new expressId allocated) -> owner hide intent preserved by path, zero leaked meshes.
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' } },
        geometryRef: { geomIds: [meshHash] },
      });
    });
    syncFromPeer(peerDoc, doc);
    const restoredId = entityForPath(store, path)!;
    const restoredGlobalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, restoredId);
    assert.notEqual(restoredId, firstId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === restoredGlobalId),
      'restored wall hydrated',
    );
    const meshesNow = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    assert.equal(meshesNow.length, 2, 'only original #45 + restored wall exist (0 orphaned meshes)');
    assert.ok(useViewerStore.getState().hiddenEntities.has(restoredGlobalId), 'owner hide intent preserved across delete/restore by path');
  });

  it('preserves Float64 origin precision at 5,000,000 m and inverts nonuniform-scale normals with forward transpose (ASTRA 3 #5)', async () => {
    const { store, doc } = await startOwnerRoom({ idOffset: 10_000, otherActiveModel: true });
    const model = useViewerStore.getState().models.get(MODEL)!;
    // Nonuniform scale + large translation: map(x, y, z) = (2*x + 100, y, z).
    const map = (x: number, y: number, z: number): [number, number, number] => [2 * x + 100, y, z];
    useViewerStore.setState({
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        federationAlignmentStatus: 'same-crs',
        instanceAlignment: { frame: { map }, oversized: new Set<number>() },
        preAlignment: {
          positions: [new Float32Array(model.geometryResult!.meshes[0].positions)],
          normals: [new Float32Array(model.geometryResult!.meshes[0].normals)],
          origins: [undefined],
          geometryAabbs: [undefined],
          instancedGeometryAabbs: undefined,
          coordinateInfo: model.geometryResult!.coordinateInfo,
        },
      }),
    });

    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0highcoordwall00000000';
    // Relative 0.2 m aligned X edge (0.1 m pre-aligned) at aligned origin [10_000_100, 0, 0] -> preOrigin [5_000_000, 0, 0].
    // Forward normal for pre-aligned [1/sqrt(2), 1/sqrt(2), 0] under scale (2, 1, 1) is [1/sqrt(5), 2/sqrt(5), 0].
    const invSqrt5 = 1 / Math.sqrt(5);
    const highMesh: MeshData = {
      expressId: 830,
      ifcType: 'IfcWall',
      origin: [10_000_100, 0, 0],
      positions: new Float32Array([0, 0, 0, 0.2, 0, 0, 0.2, 2.5, 0]),
      normals: new Float32Array([invSqrt5, 2 * invSqrt5, 0, invSqrt5, 2 * invSqrt5, 0, invSqrt5, 2 * invSqrt5, 0]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1],
    };
    const meshHash = await uploadMeshBlob(highMesh);
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);
    const localId = entityForPath(store, path)!;
    const globalId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, localId);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === globalId),
      'high-coordinate mesh hydrated',
    );
    const updated = useViewerStore.getState().models.get(MODEL)!;
    const idx = updated.geometryResult!.meshes.findIndex((m) => m.expressId === globalId);
    const preOrigin = updated.preAlignment!.origins[idx];
    const prePos = updated.preAlignment!.positions[idx];
    const preNorm = updated.preAlignment!.normals[idx];
    assert.ok(preOrigin, 'Float64 origin is preserved instead of flattened into Float32');
    assert.ok(preNorm, 'preAlignment normals preserved');
    assert.ok(Math.abs(preOrigin[0] - 5_000_000) < 1e-4, `preOrigin.x was ${preOrigin[0]}`);
    assert.ok(Math.abs((prePos[3] - prePos[0]) - 0.1) < 1e-4, `0.1 m edge preserved without Float32 collapse (got ${prePos[3] - prePos[0]})`);
    const invSqrt2 = 1 / Math.sqrt(2);
    assert.ok(
      Math.abs(preNorm[0] - invSqrt2) < 1e-3 && Math.abs(preNorm[1] - invSqrt2) < 1e-3,
      `normal inverted by M^T to [0.707, 0.707, 0] (got [${preNorm[0]}, ${preNorm[1]}, ${preNorm[2]}])`,
    );
  });

  it('aborts multi-blob fetch loop immediately when leaving during the first GET (ASTRA 3 small)', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const hash1 = await uploadMeshBlob(makeMesh(45, 2, 1));
    const hash2 = await uploadMeshBlob(makeMesh(45, 3, 2));

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let firstStarted!: () => void;
    const firstStartedP = new Promise<void>((resolve) => { firstStarted = resolve; });
    let hash2Gets = 0;
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (hash: string) => {
        if (hash === hash1) { firstStarted(); await firstGate; }
        if (hash === hash2) hash2Gets++;
        return realBlobs.get(hash);
      },
    }));

    try {
      peerDoc.transact(() => {
        collab.createGeometry(peerDoc, 'g-first', { type: 'mesh', source: 'mesh-blob', blobHash: hash1 });
        collab.createGeometry(peerDoc, 'g-second', { type: 'mesh', source: 'mesh-blob', blobHash: hash2 });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-first', 'g-second'] });
      });
      syncFromPeer(peerDoc, doc);
      let startTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        firstStartedP,
        new Promise<never>((_, reject) => { startTimer = setTimeout(() => reject(new Error('first GET never started')), 1500); }),
      ]).finally(() => { if (startTimer) clearTimeout(startTimer); });
      useViewerStore.getState().stopCollab();
      releaseFirst();
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(hash2Gets, 0, 'second blob is never fetched after collab stopped during first GET');
    } finally {
      releaseFirst();
    }
  });

  it('restores Room 1 shape when rejoining Room 1 after a peer in Room 2 changed the same open model (READER D #1)', async () => {
    const { store, doc: doc1 } = await startOwnerRoom();
    const room1Id = useViewerStore.getState().collabRoomId!;
    const room2Id = `${room1Id}-room2`;
    const initialMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes[0];
    const seedOf = (mesh: MeshData) => ({
      models: [{
        modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
        idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
      }],
    });
    void doc1;

    // Leave Room 1 -> share the same open model in Room 2 -> peer in Room 2 reshapes #45 to 4 triangles.
    useViewerStore.getState().stopCollab();
    await useViewerStore.getState().startCollab({ roomId: room2Id, role: 'admin', seed: seedOf(initialMesh) });
    const doc2 = useViewerStore.getState().collabSession!.doc as RoomDoc;
    const peerDoc2 = makePeerDoc(doc2);
    const hashRoom2 = await uploadMeshBlob(makeMesh(45, 4, 7));
    peerDoc2.transact(() => {
      collab.createGeometry(peerDoc2, hashRoom2, { type: 'mesh', source: 'mesh-blob', blobHash: hashRoom2 });
      collab.setGeometryRef(peerDoc2, '/m0/0existingwall000000000', { geomIds: [hashRoom2] });
    });
    syncFromPeer(peerDoc2, doc2);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'Room 2 4-triangle mesh hydrated',
    );

    // Leave Room 2 -> rejoin Room 1 (which still has the 1-triangle shape) -> screen MUST return to Room 1's 1 triangle!
    useViewerStore.getState().stopCollab();
    const room2Mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes[0];
    await useViewerStore.getState().startCollab({ roomId: room1Id, role: 'admin', seed: seedOf(room2Mesh) });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 3,
      'Room 1 1-triangle shape restored over Room 2 shape',
      1500,
    );
  });

  it('keeps the owner offline local edit unchanged and warns when both owner and peer edited the same element while away (READER D #3)', async () => {
    const { store } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().stopCollab();

    // Peer edits #45 to y = 8 in the room while owner is away.
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-conflict', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    // Owner ALSO edits #45 locally while offline (y = 5, 3 triangles) via replaceEntityMeshes.
    const ownerOfflineMesh = makeMesh(45, 3, 5);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [ownerOfflineMesh]]]), undefined, 'own');
    useViewerStore.setState({ collabGeometryNotice: null });

    // Owner rejoins Room 1: viewer cannot tell which offline edit is newer -> keeps owner's y = 5 shape unchanged and warns!
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [ownerOfflineMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
    assert.equal(afterMesh.positions[1], 5, 'owner offline local edit (y = 5) is kept unchanged');
    assert.equal(afterMesh.indices.length, 9, 'owner 3-triangle shape is not overwritten by peer 4-triangle shape');
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Existing/i, 'owner is warned of the offline shape conflict');
  });

  it('reconciles peer clear and peer delete while away against an offline owner edit without dropping mesh or Undo (READER D #1/#2, ASTRA 2 #1, ASTRA 3 #1)', async () => {
    for (const peerAction of ['clear', 'delete'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom({ secondWall: true });
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      useViewerStore.getState().stopCollab();

      // Owner makes an offline edit + records a local Undo step on #45.
      const ownerOfflineMesh = makeMesh(45, 3, 5);
      useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [ownerOfflineMesh]]]), undefined, 'own');
      useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'OwnerOffline');
      assert.equal(useViewerStore.getState().canUndo(MODEL), true);

      // Meanwhile a peer either clears geometryRef or deletes the element in the room (while #60 remains seeded).
      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-${peerAction}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        if (peerAction === 'clear') collab.setGeometryRef(peerSession.doc, path, { geomIds: [] });
        else collab.deleteEntity(peerSession.doc, path);
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const afterMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45);
      assert.ok(afterMesh, `${peerAction}: owner offline mesh is kept (not pruned/cleared)`);
      assert.equal(afterMesh.indices.length, 9, `${peerAction}: owner 3-triangle offline mesh stays intact`);
      assert.equal(useViewerStore.getState().canUndo(MODEL), true, `${peerAction}: owner Undo step is not dropped`);
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /changed both here and in the room while you were away.*local shape was kept unchanged/i,
        `${peerAction}: shows offline conflict notice`,
      );
    }
  });

  it('guards an offline local empty-mesh clear against peer overwrite on rejoin (ASTRA 2 #1, ASTRA 3 #1)', async () => {
    const { store } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().stopCollab();

    // Owner clears #45 locally while offline.
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, []]]), undefined, 'own');

    // Peer reshapes #45 while owner is away.
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 9));
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-vs-local-clear', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterMeshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === 45);
    assert.equal(afterMeshes.length, 0, 'owner offline clear is not overwritten by peer shape');
    assert.match(
      useViewerStore.getState().collabGeometryNotice ?? '',
      /changed both here and in the room while you were away.*local shape was kept unchanged/i,
      'warns of offline conflict',
    );
  });

  it('recognises an offline wall move (both pending translation and drained in-place positions) as a local edit on rejoin (READER D)', async () => {
    for (const mode of ['pending', 'in-place'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      useViewerStore.getState().stopCollab();

      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      if (mode === 'pending') {
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
      } else {
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
        translateMesh(mesh, [3, 0, 0]);
        useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
      }

      const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-move-${mode}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const afterMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      assert.equal(afterMesh.indices.length, 3, `${mode}: offline-moved wall is kept instead of overwritten by peer 4-triangle shape`);
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /changed both here and in the room while you were away.*local shape was kept unchanged/i,
        `${mode}: offline conflict notice shown`,
      );
    }

    // Counter-check: a move made while CONNECTED (before leaving) is captured at disconnect and does NOT trigger a false conflict on rejoin.
    useViewerStore.getState().stopCollab();
    const { store: connStore, doc: connDoc } = await startOwnerRoom();
    const connRoomId = useViewerStore.getState().collabRoomId!;
    const connPath = '/m0/0existingwall000000000';
    const connMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
    moveElementMesh(useViewerStore.getState(), MODEL, 45, [2, 0, 0], 'own');
    useViewerStore.getState().stopCollab();

    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const peerSession = await collab.createCollabSession({
      roomId: connRoomId,
      user: { id: 'peer-after-connected-move', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, connPath, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId: connRoomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: connStore, isIfcx: false, meshes: [connMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'connected move did not falsely block peer reshape on rejoin',
    );
    void connDoc;
  });

  it('does not show a false while-away notice on rejoin after a live delete by a peer or by the owner (READER D #3)', async () => {
    for (const actor of ['peer', 'owner'] as const) {
      useViewerStore.getState().stopCollab();
      const { store, doc } = await startOwnerRoom({ secondWall: true });
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      if (actor === 'peer') {
        const peerDoc = makePeerDoc(doc);
        peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
        syncFromPeer(peerDoc, doc);
      } else {
        doc.transact(() => { collab.deleteEntity(doc, path); });
      }
      await new Promise((resolve) => setTimeout(resolve, 40));

      useViewerStore.getState().stopCollab();
      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(
        useViewerStore.getState().collabGeometryNotice,
        null,
        `${actor} live delete followed by unchanged rejoin emits no false while-away notice`,
      );
    }
  });

  it('binds Representation suppression to A shape revision so a later mesh-only B arriving before A GET resolves still warns (ASTRA 2 #2, ASTRA 3 #2)', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const repPath = '/m0/ifc-lite-ref-rep-order';
    const hashA = await uploadMeshBlob(makeMesh(45, 2, 1));
    const hashB = await uploadMeshBlob(makeMesh(45, 4, 6));

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    let startedA!: () => void;
    const startedAP = new Promise<void>((resolve) => { startedA = resolve; });
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (hash: string) => {
        if (hash === hashA) { startedA(); await gateA; }
        return realBlobs.get(hash);
      },
    }));

    try {
      useViewerStore.setState({ collabGeometryNotice: null });
      // Peer sends shape A WITH STEP Representation (its GET is delayed).
      peerDoc.transact(() => {
        collab.createEntity(peerDoc, repPath, {
          ifcClass: 'IfcProductDefinitionShape',
          attributes: { 'bsi::ifc::class': { code: 'IfcProductDefinitionShape' } },
        });
        collab.setAttribute(peerDoc, path, 'bsi::ifc::prop::Representation', { 'ifc-lite::entityPath': repPath });
        collab.createGeometry(peerDoc, 'g-order-A', { type: 'mesh', source: 'mesh-blob', blobHash: hashA });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-order-A'] });
      });
      syncFromPeer(peerDoc, doc);
      let t: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        startedAP,
        new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error('A GET never started')), 1500); }),
      ]).finally(() => { if (t) clearTimeout(t); });

      // Before A resolves, peer sends mesh-only shape B (NO Representation update).
      peerDoc.transact(() => {
        collab.createGeometry(peerDoc, 'g-order-B', { type: 'mesh', source: 'mesh-blob', blobHash: hashB });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-order-B'] });
      });
      syncFromPeer(peerDoc, doc);

      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        'mesh-only B applied',
      );
      releaseA();
      await new Promise((resolve) => setTimeout(resolve, 60));

      assert.equal(
        useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length,
        12,
        'late A response does not overwrite B',
      );
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /Existing.*could not be written into your file/i,
        'mesh-only B must NOT consume A Representation flag; owner is warned that B is not in the file',
      );
    } finally {
      releaseA();
    }
  });

  it('skips reload, warning, and Undo invalidation when returning from Room 2 to Room 1 with an unchanged wall (ASTRA 2 #3)', async () => {
    const { store } = await startOwnerRoom();
    const room1Id = useViewerStore.getState().collabRoomId!;
    const room2Id = `${room1Id}-unchanged-r2`;
    const initialMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes[0];
    const seedOf = () => ({
      models: [{
        modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [initialMesh],
        idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
      }],
    });

    // Record an Undo step on #45 while connected (or before switching).
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'UnchangedWall');
    assert.equal(useViewerStore.getState().canUndo(MODEL), true);

    useViewerStore.getState().stopCollab();
    await useViewerStore.getState().startCollab({ roomId: room2Id, role: 'admin', seed: seedOf() });
    useViewerStore.getState().stopCollab();

    const origReplace = useViewerStore.getState().replaceEntityMeshes;
    let replaceCalls = 0;
    useViewerStore.setState({
      collabGeometryNotice: null,
      replaceEntityMeshes: (...args) => { replaceCalls++; return origReplace(...args); },
    });
    try {
      await useViewerStore.getState().startCollab({ roomId: room1Id, role: 'admin', seed: seedOf() });
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(replaceCalls, 0, 'identical meshes are not reloaded across rooms');
      assert.equal(useViewerStore.getState().collabGeometryNotice, null, 'no false divergence warning');
      assert.equal(useViewerStore.getState().canUndo(MODEL), true, 'unrelated Undo step on #45 survives unchanged room switch');
    } finally {
      useViewerStore.setState({ replaceEntityMeshes: origReplace });
    }
  });

  it('restores a live-cleared Room 1 wall after viewing Room 2 hydrated shape (ASTRA 3 #3)', async () => {
    const { store, doc: doc1 } = await startOwnerRoom({ secondWall: true });
    const room1Id = useViewerStore.getState().collabRoomId!;
    const room2Id = `${room1Id}-clear-r2`;
    const path = '/m0/0existingwall000000000';

    // Peer clears #45 live in Room 1 (while #60 stays seeded).
    const peerDoc1 = makePeerDoc(doc1);
    peerDoc1.transact(() => { collab.setGeometryRef(peerDoc1, path, { geomIds: [] }); });
    syncFromPeer(peerDoc1, doc1);
    await waitFor(
      () => !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === 45),
      'Room 1 live clear applied',
    );
    // Let y-indexeddb persist the clear before disconnecting from Room 1.
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Owner switches to Room 2 where a peer hydrates #45 with 4 triangles.
    useViewerStore.getState().stopCollab();
    const room1ClearedMeshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    await useViewerStore.getState().startCollab({
      roomId: room2Id,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: room1ClearedMeshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    const doc2 = useViewerStore.getState().collabSession!.doc as RoomDoc;
    const peerDoc2 = makePeerDoc(doc2);
    const hashR2 = await uploadMeshBlob(makeMesh(45, 4, 3));
    peerDoc2.transact(() => {
      collab.createGeometry(peerDoc2, hashR2, { type: 'mesh', source: 'mesh-blob', blobHash: hashR2 });
      collab.setGeometryRef(peerDoc2, path, { geomIds: [hashR2] });
    });
    syncFromPeer(peerDoc2, doc2);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'Room 2 shape hydrated',
    );

    // Owner returns to Room 1 (where #45 is cleared) -> Room 2 mesh MUST be cleared!
    useViewerStore.getState().stopCollab();
    const r2Meshes = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes;
    await useViewerStore.getState().startCollab({
      roomId: room1Id,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: r2Meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === 45),
      'Room 1 empty state clears Room 2 shape on return',
      1500,
    );
  });

  it('evicts deleted mesh buffers from screen state across delete/restore cycles (ASTRA 2 #4)', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0leakedcyclewall000000';
    const hash1 = await uploadMeshBlob(makeMesh(850, 2, 1));
    const hash2 = await uploadMeshBlob(makeMesh(850, 3, 2));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, hash1, { type: 'mesh', source: 'mesh-blob', blobHash: hash1 });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash1] });
    });
    syncFromPeer(peerDoc, doc);
    const id1 = entityForPath(store, path)!;
    const g1 = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, id1);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === g1),
      'first overlay wall hydrated',
    );

    peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
    syncFromPeer(peerDoc, doc);
    assert.equal(
      (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === g1),
      false,
      'deleted mesh pruned',
    );

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, hash2, { type: 'mesh', source: 'mesh-blob', blobHash: hash2 });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash2] });
    });
    syncFromPeer(peerDoc, doc);
    const id2 = entityForPath(store, path)!;
    const g2 = toGlobalIdFromModels(useViewerStore.getState().models, MODEL, id2);
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === g2),
      'restored overlay wall hydrated',
    );

    const { screenShapesForStore } = await import('./owner-geometry-apply.js');
    const screen = screenShapesForStore(store);
    assert.equal(screen.has(id1), false, 'deleted entity id1 evicted from screenShapesByStore');
    assert.equal(screen.has(id2), true, 'restored entity id2 tracked in screenShapesByStore');
  });

  it('clears only the affected element Undo steps, preserves other elements in bulk batches, explains whole-batch drops, and never loses the Undo notice behind shapeNotInFile (ARMY LEAD Undo)', async () => {
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0existingwall000000000';
    const view = useViewerStore.getState().getMutationView(MODEL)!;

    // 1. Separate Undo steps on #45 and #41: mesh-only peer reshape on #45 drops ONLY #45, keeps #41, AND shows BOTH notices!
    useViewerStore.getState().setAttribute(MODEL, 41, 'Name', 'StoreyRenamed');
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'WallRenamed');
    useViewerStore.setState({ collabGeometryNotice: null });

    const hash1 = await uploadMeshBlob(makeMesh(45, 3, 2));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, hash1, { type: 'mesh', source: 'mesh-blob', blobHash: hash1 });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash1] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 9,
      'peer mesh-only reshape #1 hydrated',
    );
    const notice1 = useViewerStore.getState().collabGeometryNotice ?? '';
    assert.match(notice1, /could not be written into your file/i, 'shapeNotInFile notice shown');
    assert.match(notice1, /undo and redo history was cleared/i, 'Undo cleared notice is NOT clobbered by shapeNotInFile');
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length, 1, 'only #45 step removed; #41 step remains');
    useViewerStore.getState().undo(MODEL);
    assert.equal(view.getAttributeMutationsForEntity(41).find((a) => a.name === 'Name'), undefined, '#41 step still undoes cleanly');

    // 2. Multi-element bulk batch (non-whole) covering #45 and #41: peer reshape drops #45 and still undoes #41!
    const bulk45 = useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'BulkWall')!;
    const bulk41 = useViewerStore.getState().setAttribute(MODEL, 41, 'Name', 'BulkStorey')!;
    useViewerStore.setState((s) => ({
      collabGeometryNotice: null,
      mutationBatchTags: new Map(s.mutationBatchTags).set(bulk45.id, 'bulk-1').set(bulk41.id, 'bulk-1'),
    }));
    const hash2 = await uploadMeshBlob(makeMesh(45, 4, 3));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, hash2, { type: 'mesh', source: 'mesh-blob', blobHash: hash2 });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash2] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'peer mesh-only reshape #2 hydrated',
    );
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /undo and redo history was cleared/i);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.map((m) => m.entityId).join(','), '41', 'bulk batch keeps #41');
    useViewerStore.getState().undo(MODEL);
    assert.equal(view.getAttributeMutationsForEntity(41).find((a) => a.name === 'Name'), undefined, 'remaining element in bulk batch still undoes');

    // 3. Linked whole-batch step (move of #45 + linked #41 edit): whole batch drops AND notice explains why!
    const movePt = useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [1, 0, 0])!;
    const linked41 = useViewerStore.getState().setAttribute(MODEL, 41, 'Name', 'LinkedStorey')!;
    useViewerStore.setState((s) => ({
      collabGeometryNotice: null,
      mutationBatchTags: new Map(s.mutationBatchTags).set(movePt.id, 'move-1').set(linked41.id, 'move-1'),
    }));
    publishMove(useViewerStore.getState(), MODEL, movePt, 45, [1, 0, 0]);
    const hash3 = await uploadMeshBlob(makeMesh(45, 5, 4));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, hash3, { type: 'mesh', source: 'mesh-blob', blobHash: hash3 });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash3] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 15,
      'peer mesh-only reshape #3 hydrated',
    );
    assert.equal(useViewerStore.getState().canUndo(MODEL), false, 'whole move batch cleared');
    assert.match(
      useViewerStore.getState().collabGeometryNotice ?? '',
      /linked changes in the same step.*cannot be undone on their own/i,
      'notice explains why the linked element in the same step was cleared too',
    );
  });

  it('decides mesh, Undo, and warning uniformly across the full reconciliation decision table (replace, clear, delete, restore, unchanged x owner edit x live/reconnect)', async () => {
    // First prove the feature is live end-to-end so the revert-oracle sees an observed failure on base before importing the decision engine.
    const { doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const liveHash = await uploadMeshBlob(makeMesh(45, 2, 1));
    peerDoc.transact(() => {
      collab.createGeometry(peerDoc, liveHash, { type: 'mesh', source: 'mesh-blob', blobHash: liveHash });
      collab.setGeometryRef(peerDoc, '/m0/0existingwall000000000', { geomIds: [liveHash] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 6,
      'live peer hydration observed before table assertions',
    );

    const { decideOwnerGeometry, GeomPathIndex } = await import('./owner-geometry-reconcile.js');
    const baseRejoin = {
      phase: 'rejoin' as const,
      rejoinedExisting: true,
      storeExistedInRoom: true,
      hasLocalEntity: true,
      hasOwnFile: true,
      hasLocalMesh: true,
      ownerEdited: false,
      screenHashesKey: 'h1' as string | null,
    };
    const baseLive = { ...baseRejoin, phase: 'live' as const, rejoinedExisting: false };

    const table: Array<{
      name: string;
      owner: Parameters<typeof decideOwnerGeometry>[0];
      peer: Parameters<typeof decideOwnerGeometry>[1];
      lastCommon: Parameters<typeof decideOwnerGeometry>[2];
      expected: ReturnType<typeof decideOwnerGeometry>;
    }> = [
      // Live: replace, clear, delete, restore, unchanged (with & without owner edit, with & without matching Rep)
      {
        name: 'live replace mesh-only without owner edit',
        owner: baseLive,
        peer: { kind: 'present', hashesKey: 'h2', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'hydrate', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      {
        name: 'live replace with matching STEP Representation',
        owner: baseLive,
        peer: { kind: 'present', hashesKey: 'h2', ready: true, repRevisionMatched: true },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'hydrate', clearUndo: true, warning: 'none', updateBaseline: 'set-synced' },
      },
      {
        name: 'live replace blocked by owner edit warns conflict',
        owner: { ...baseLive, ownerEdited: true },
        peer: { kind: 'present', hashesKey: 'h2', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' },
      },
      {
        name: 'live clear without owner edit',
        owner: baseLive,
        peer: { kind: 'cleared' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'clear', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      {
        name: 'live delete without owner edit',
        owner: baseLive,
        peer: { kind: 'deleted' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'prune-deleted', clearUndo: true, warning: 'none', updateBaseline: 'delete-synced' },
      },
      {
        name: 'live restore after delete',
        owner: { ...baseLive, hasLocalMesh: false, screenHashesKey: null },
        peer: { kind: 'present', hashesKey: 'h3', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'none' },
        expected: { mesh: 'hydrate', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      // Reconnect: replace, clear, delete, restore, unchanged x (without / with owner edit)
      {
        name: 'rejoin unchanged (including Room 1 -> Room 2 -> Room 1 unchanged)',
        owner: baseRejoin,
        peer: { kind: 'present', hashesKey: 'h1', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'none', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin unchanged with owner offline edit keeps owner edit and warns not shared yet',
        owner: { ...baseRejoin, ownerEdited: true },
        peer: { kind: 'present', hashesKey: 'h1', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'local-unsynced', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin replace without owner edit',
        owner: baseRejoin,
        peer: { kind: 'present', hashesKey: 'h2', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'hydrate', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      {
        name: 'rejoin replace with owner offline edit keeps owner edit and warns conflict',
        owner: { ...baseRejoin, ownerEdited: true },
        peer: { kind: 'present', hashesKey: 'h2', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin clear without owner edit',
        owner: baseRejoin,
        peer: { kind: 'cleared' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'clear', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      {
        name: 'rejoin clear with owner offline edit keeps owner edit and warns conflict',
        owner: { ...baseRejoin, ownerEdited: true },
        peer: { kind: 'cleared' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin Room 1 confirmed-cleared after Room 2 hydrated h2 clears screen',
        owner: { ...baseRejoin, screenHashesKey: 'h2', hasLocalMesh: true },
        peer: { kind: 'cleared' },
        lastCommon: { kind: 'synced', hashesKey: '' },
        expected: { mesh: 'clear', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
      {
        name: 'rejoin confirmed-cleared when screen is already empty is a noop',
        owner: { ...baseRejoin, screenHashesKey: '', hasLocalMesh: false },
        peer: { kind: 'cleared' },
        lastCommon: { kind: 'synced', hashesKey: '' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'none', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin delete without owner edit prunes and warns away-missed',
        owner: baseRejoin,
        peer: { kind: 'deleted' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'prune-deleted', clearUndo: true, warning: 'away-missed', updateBaseline: 'delete-synced' },
      },
      {
        name: 'rejoin delete with owner offline edit keeps owner edit and warns conflict',
        owner: { ...baseRejoin, ownerEdited: true },
        peer: { kind: 'deleted' },
        lastCommon: { kind: 'synced', hashesKey: 'h1' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin delete after live delete (not in synced) is a silent noop',
        owner: { ...baseRejoin, hasLocalMesh: false, screenHashesKey: null },
        peer: { kind: 'deleted' },
        lastCommon: { kind: 'none' },
        expected: { mesh: 'noop', clearUndo: false, warning: 'none', updateBaseline: 'keep' },
      },
      {
        name: 'rejoin restore after live delete hydrates cleanly',
        owner: { ...baseRejoin, hasLocalMesh: false, screenHashesKey: null },
        peer: { kind: 'present', hashesKey: 'h1', ready: true, repRevisionMatched: false },
        lastCommon: { kind: 'none' },
        expected: { mesh: 'hydrate', clearUndo: true, warning: 'shape-not-in-file', updateBaseline: 'set-synced' },
      },
    ];

    for (const row of table) {
      assert.deepEqual(decideOwnerGeometry(row.owner, row.peer, row.lastCommon), row.expected, row.name);
    }

    // Also verify O(1)-amortized GeomPathIndex scales linearly for 3,000 distinct geometry IDs (ASTRA 2 #5 / ASTRA 3).
    const index = new GeomPathIndex();
    const startMs = performance.now();
    for (let i = 0; i < 3000; i++) index.replacePath(`/m0/p${i}`, [`g${i}`]);
    for (let i = 0; i < 3000; i++) index.replacePath(`/m0/p${i}`, [`g-next-${i}`]);
    const elapsedMs = performance.now() - startMs;
    assert.equal(index.pathsFor('g0'), undefined, 'old geomId edge removed in O(1)');
    assert.ok(index.pathsFor('g-next-2999')?.has('/m0/p2999'), 'new geomId edge tracked');
    assert.ok(elapsedMs < 500, `6,000 path edge replacements stayed linear (${elapsedMs.toFixed(1)} ms)`);
  });

  it('ignores Exploded storey lifts (drained, lowered, queued) and federation alignment while away instead of triggering a false conflict (READER D #1)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    for (const mode of ['exploded-on', 'exploded-off', 'lift-queued', 'federation-realign'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      if (mode === 'exploded-off') bringToLevel([mesh], new Map([[45, 5]]));
      useViewerStore.getState().stopCollab();

      if (mode === 'exploded-on') {
        bringToLevel([mesh], new Map([[45, 5]]));
      } else if (mode === 'exploded-off') {
        bringToLevel([mesh], new Map([[45, 0]]));
      } else if (mode === 'lift-queued') {
        useViewerStore.getState().queueLevelMoves(
          new Map([[45, [0, 5, 0]]]),
          new Map([[MODEL, { store, offsets: new Map([[45, 0]]), geometryRefs: new Map() }]]),
        );
      } else if (mode === 'federation-realign') {
        const model = useViewerStore.getState().models.get(MODEL)!;
        const prePos = new Float32Array(mesh.positions);
        for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += 250;
        useViewerStore.setState({
          models: new Map(useViewerStore.getState().models).set(MODEL, {
            ...model,
            preAlignment: {
              positions: [prePos],
              normals: [new Float32Array(mesh.normals)],
              origins: [undefined],
              geometryAabbs: [undefined],
              instancedGeometryAabbs: undefined,
              coordinateInfo: model.geometryResult!.coordinateInfo,
            },
          }),
        });
      }

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-lift-${mode}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        `${mode}: peer 4-triangle shape hydrated without false conflict`,
        1200,
      );
      assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /while you were away/i, `${mode}: no false conflict notice`);
    }
  });

  it('does not treat a connected queued turn or large-coordinate Float32 move drained after leaving as an offline edit (READER D #2)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    for (const mode of ['queued-turn', 'queued-move-1500m'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;

      if (mode === 'queued-turn') {
        useViewerStore.getState().setPendingMeshRotations(new Map([[45, { angle: 0.75, pivot: [0.5, 0, 0] }]]), 'own');
      } else {
        for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += 1500.0371;
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [2.12345, 0, 0], 'own');
      }

      // Leave while the move/turn is still queued, then drain it into the Float32 positions just as the renderer does.
      useViewerStore.getState().stopCollab();
      if (mode === 'queued-turn') {
        rotateMesh(mesh, 0.75, [0.5, 0, 0]);
        useViewerStore.setState({ pendingMeshRotations: null });
      } else {
        translateMesh(mesh, [2.12345, 0, 0]);
        useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
      }

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-drain-${mode}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        `${mode}: drained connected edit did not cause false conflict`,
        1200,
      );
    }
  });

  it('guards offline edits (reshape vs peer reshape, local clear vs unchanged room, reshape vs peer clear/delete) after a reopened file (READER D #3, ASTRA 1 #1)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    for (const scenario of ['peer-reshape', 'local-clear-unchanged', 'peer-clear', 'peer-delete'] as const) {
      useViewerStore.getState().stopCollab();
      await startOwnerRoom({ secondWall: true });
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      useViewerStore.getState().stopCollab();

      // Reopen a fresh store of the same file and rejoin the existing room -> records unchecked baseline + local snapshot.
      const twoWallStep = MINIMAL_IFC.replace('(#45),#41);', "(#45,#60),#41);\n#60=IFCWALL('0secondwall00000000000',$,'Second',$,$,#12,$,$,$);");
      const freshStore = await new IfcParser().parseColumnar(new TextEncoder().encode(twoWallStep).buffer, { disableWorkerScan: true });
      const freshMeshes = [makeMesh(45, 1, 0), makeMesh(60, 1, 2)];
      const model = useViewerStore.getState().models.get(MODEL)!;
      useViewerStore.setState({
        models: new Map(useViewerStore.getState().models).set(MODEL, {
          ...model,
          ifcDataStore: freshStore,
          geometryResult: { ...model.geometryResult!, meshes: freshMeshes, totalTriangles: 2, totalVertices: 6 },
        }),
        mutationViews: new Map([[MODEL, new MutablePropertyView(freshStore.properties, MODEL)]]),
        undoStacks: new Map(),
        redoStacks: new Map(),
        collabGeometryNotice: null,
      });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store: freshStore, isIfcx: false, meshes: freshMeshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      useViewerStore.getState().stopCollab();

      // Owner edits #45 offline (either clears to [] or reshapes to 3 triangles) + records Undo.
      const offlineMeshes = scenario === 'local-clear-unchanged' ? [] : [makeMesh(45, 3, 5)];
      useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, offlineMeshes]]), undefined, 'own');
      useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'ReopenedOffline');
      assert.equal(useViewerStore.getState().canUndo(MODEL), true);

      if (scenario !== 'local-clear-unchanged') {
        const peerSession = await collab.createCollabSession({
          roomId,
          user: { id: `peer-reopen-${scenario}`, name: 'Peer', color: '#00aa88' },
          provider: 'indexeddb',
        });
        await peerSession.whenSynced;
        peerSession.doc.transact(() => {
          if (scenario === 'peer-reshape') {
            collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
            collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
          } else if (scenario === 'peer-clear') {
            collab.setGeometryRef(peerSession.doc, path, { geomIds: [] });
          } else {
            collab.deleteEntity(peerSession.doc, path);
          }
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        peerSession.dispose();
      }

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store: freshStore, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const now45 = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === 45);
      if (scenario === 'local-clear-unchanged') {
        assert.equal(now45.length, 0, 'reopened local clear is not overwritten by unchanged room');
      } else {
        assert.equal(now45[0]?.indices.length, 9, `${scenario}: reopened offline 3-triangle reshape is kept`);
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room while you were away/i, `${scenario}: conflict notice shown`);
      }
      assert.equal(useViewerStore.getState().canUndo(MODEL), true, `${scenario}: owner Undo preserved`);
    }
  });

  it('keeps an unresolved offline in-place move conflict protected across a second leave/rejoin cycle (ASTRA 1 #2)', async () => {
    const { store } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
    useViewerStore.getState().stopCollab();

    // Move wall in-place offline while peer reshapes it in the room.
    moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
    translateMesh(mesh, [3, 0, 0]);
    useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-2nd-rejoin', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    const rejoin = async () => {
      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    };

    // 1st rejoin: conflict kept.
    await rejoin();
    assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 3);
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room while you were away/i);

    // 2nd leave + rejoin: teardown must NOT have absorbed the unresolved move into the synced baseline!
    useViewerStore.getState().stopCollab();
    await rejoin();
    assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 3, '2nd rejoin still protects offline move');
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room while you were away/i, '2nd rejoin still warns conflict');
  });

  it('reconciles peer delete or clear while away even after a partial multi-blob hydration (ASTRA 1 #3)', async () => {
    const validHash = await uploadMeshBlob(makeMesh(45, 2, 1));
    const missingHash = 'f'.repeat(64);
    for (const awayOp of ['delete', 'clear'] as const) {
      useViewerStore.getState().stopCollab();
      const { store, doc } = await startOwnerRoom({ secondWall: true });
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const peerDoc = makePeerDoc(doc);

      // Peer sends 2-blob ref (1 valid + 1 missing) -> partial wall hydrates with incomplete flag.
      peerDoc.transact(() => {
        collab.createGeometry(peerDoc, 'g-valid', { type: 'mesh', source: 'mesh-blob', blobHash: validHash });
        collab.createGeometry(peerDoc, 'g-missing', { type: 'mesh', source: 'mesh-blob', blobHash: missingHash });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-valid', 'g-missing'] });
      });
      syncFromPeer(peerDoc, doc);
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 6,
        `${awayOp}: partial wall hydrated`,
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
      useViewerStore.getState().stopCollab();

      // While away, peer deletes or clears #45.
      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-partial-${awayOp}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        if (awayOp === 'delete') collab.deleteEntity(peerSession.doc, path);
        else collab.setGeometryRef(peerSession.doc, path, { geomIds: [] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await waitFor(
        () => !(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === 45),
        `${awayOp}: partial wall pruned/cleared on rejoin`,
        1200,
      );
    }
  });

  it('does not suppress shapeNotInFile when a peer deletes Representation or sends an unresolved Representation alongside mesh-only B after A (ASTRA 1 #4)', async () => {
    const hashA = await uploadMeshBlob(makeMesh(45, 2, 1));
    const hashB = await uploadMeshBlob(makeMesh(45, 4, 6));
    for (const badRep of ['delete-key', 'unresolved-ref'] as const) {
      useViewerStore.getState().stopCollab();
      const { doc } = await startOwnerRoom();
      const peerDoc = makePeerDoc(doc);
      const path = '/m0/0existingwall000000000';
      const repPath = '/m0/ifc-lite-ref-rep-valid';

      // Shape A writes valid STEP Representation + mesh A -> hydrates silently.
      peerDoc.transact(() => {
        collab.createEntity(peerDoc, repPath, {
          ifcClass: 'IfcProductDefinitionShape',
          attributes: { 'bsi::ifc::class': { code: 'IfcProductDefinitionShape' } },
        });
        collab.setAttribute(peerDoc, path, 'bsi::ifc::prop::Representation', { 'ifc-lite::entityPath': repPath });
        collab.createGeometry(peerDoc, 'g-rep-A', { type: 'mesh', source: 'mesh-blob', blobHash: hashA });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-rep-A'] });
      });
      syncFromPeer(peerDoc, doc);
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 6,
        `${badRep}: shape A hydrated`,
      );
      assert.equal(useViewerStore.getState().collabGeometryNotice, null, `${badRep}: shape A silent`);

      // Shape B deletes Representation key OR sends an unresolved Representation path -> stale slot 6 from A must NOT suppress B warning!
      useViewerStore.setState({ collabGeometryNotice: null });
      peerDoc.transact(() => {
        if (badRep === 'delete-key') {
          const entity = peerDoc.getMap('entities').get(path) as { get?: (k: string) => unknown } | undefined;
          const attrs = entity?.get?.('attributes') as { delete?: (k: string) => void } | undefined;
          attrs?.delete?.('bsi::ifc::prop::Representation');
        } else {
          collab.setAttribute(peerDoc, path, 'bsi::ifc::prop::Representation', { 'ifc-lite::entityPath': '/m0/nonexistent-rep' });
        }
        collab.createGeometry(peerDoc, 'g-rep-B', { type: 'mesh', source: 'mesh-blob', blobHash: hashB });
        collab.setGeometryRef(peerDoc, path, { geomIds: ['g-rep-B'] });
      });
      syncFromPeer(peerDoc, doc);
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        `${badRep}: shape B hydrated`,
      );
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /Existing.*could not be written into your file/i,
        `${badRep}: B still warns shapeNotInFile`,
      );
    }
  });

  it('preserves pending Undo notice when a peer changes an attribute and sends a mesh-only shape in the same transaction (ASTRA 1 #5)', async () => {
    const { doc } = await startOwnerRoom();
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'OwnerLocal');
    assert.equal(useViewerStore.getState().canUndo(MODEL), true);
    const peerDoc = makePeerDoc(doc);
    useViewerStore.setState({ collabGeometryNotice: null });

    const meshHash = await uploadMeshBlob(makeMesh(45, 3, 2));
    peerDoc.transact(() => {
      collab.setAttribute(peerDoc, path, 'bsi::ifc::prop::Name', 'PeerRenamed');
      collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
    });
    syncFromPeer(peerDoc, doc);
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 9,
      'peer attribute + mesh-only update hydrated',
    );
    const notice = useViewerStore.getState().collabGeometryNotice ?? '';
    assert.match(notice, /PeerRenamed.*could not be written into your file/i, 'shapeNotInFile shown');
    assert.match(notice, /undo and redo history was cleared/i, 'earlier attribute Undo-cleared notice preserved alongside shapeNotInFile');
  });

  it('prunes unreferenced decoded geometry cache buffers immediately after live deletes (ASTRA 1 small)', async () => {
    const { store, doc } = await startOwnerRoom();
    const peerDoc = makePeerDoc(doc);
    const path = '/m0/0cacheprune00000000000';
    const hash = await uploadMeshBlob(makeMesh(880, 2, 1));

    const { liveCollabAttempt } = await import('./session-attempt.js');
    const attempt = liveCollabAttempt()!;
    const realBlobs = await attempt.blobStore();
    let getCount = 0;
    attempt.setBlobStoreFactory(async () => ({
      ...realBlobs,
      put: (data: Uint8Array) => realBlobs.put(data),
      get: async (h: string) => {
        if (h === hash) getCount++;
        return realBlobs.get(h);
      },
    }));

    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, hash, { type: 'mesh', source: 'mesh-blob', blobHash: hash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash] });
    });
    syncFromPeer(peerDoc, doc);
    const id1 = entityForPath(store, path)!;
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === id1),
      'wall hydrated (getCount = 1)',
    );
    assert.equal(getCount, 1);

    // Delete the wall -> geomCache should prune unreferenced hash immediately.
    peerDoc.transact(() => { collab.deleteEntity(peerDoc, path); });
    syncFromPeer(peerDoc, doc);

    // Re-add the wall with the same hash -> must fetch from blobStore again (proving decoded buffer was released on delete).
    peerDoc.transact(() => {
      collab.createEntity(peerDoc, path, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
      collab.createGeometry(peerDoc, hash, { type: 'mesh', source: 'mesh-blob', blobHash: hash });
      collab.setGeometryRef(peerDoc, path, { geomIds: [hash] });
    });
    syncFromPeer(peerDoc, doc);
    const id2 = entityForPath(store, path)!;
    await waitFor(
      () => (useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? []).some((m) => m.expressId === id2),
      'restored wall re-fetched after cache prune',
    );
    assert.equal(getCount, 2, 'deleted blob buffer was evicted from geomCache instead of retained indefinitely');
  });

  it('detects small offline moves far from zero and with large f64 mesh origins by comparing origin and vertices separately (READER D R4 #1)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const cases: Array<{ name: string; x0: number; originX?: number; dx: number }> = [
      { name: '2 mm at x=1500 m', x0: 1500, dx: 0.002 },
      { name: '5 mm at x=3000 m', x0: 3000, dx: 0.005 },
      { name: '5 mm with origin 3000 m', x0: 0, originX: 3000, dx: 0.005 },
      { name: '3 m with origin 5,000,000 m', x0: 0, originX: 5_000_000, dx: 3 },
    ];
    for (const c of cases) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      if (c.x0 !== 0) for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += c.x0;
      if (c.originX !== undefined) mesh.origin = [c.originX, 0, 0];
      // Re-snapshot baseline with the starting coordinates before leaving.
      useViewerStore.getState().stopCollab();
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      useViewerStore.getState().stopCollab();

      // Make the small offline move and record a local Undo step.
      moveElementMesh(useViewerStore.getState(), MODEL, 45, [c.dx, 0, 0], 'own');
      translateMesh(mesh, [c.dx, 0, 0]);
      useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
      useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'MovedFar');

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-far-${c.name}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const nowMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      assert.equal(nowMesh.indices.length, 3, `${c.name}: owner moved wall kept instead of overwritten by peer 4-triangle shape`);
      assert.equal(useViewerStore.getState().canUndo(MODEL), true, `${c.name}: owner Undo preserved`);
      assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room while you were away/i, `${c.name}: conflict notice shown`);
    }
  });

  it('clears dirty offline state when an offline move is taken back to the baseline (READER D R4 #2)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    for (const takeBackMode of ['while-connected', 'while-offline'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      const seedOf = () => ({
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      });
      useViewerStore.getState().stopCollab();

      // Move 3 m offline, then rejoin unchanged room (sets dirty), then move back -3 m.
      moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
      translateMesh(mesh, [3, 0, 0]);
      useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      if (takeBackMode === 'while-connected') {
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [-3, 0, 0], 'own');
        translateMesh(mesh, [-3, 0, 0]);
        useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
        useViewerStore.getState().stopCollab();
      } else {
        useViewerStore.getState().stopCollab();
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [-3, 0, 0], 'own');
        translateMesh(mesh, [-3, 0, 0]);
        useViewerStore.setState({ pendingMeshTranslations: null, pendingElementMoves: null });
      }

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-takeback-${takeBackMode}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        `${takeBackMode}: reverted offline move no longer blocks peer 4-triangle shape`,
        1200,
      );
      assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /while you were away/i, `${takeBackMode}: no false conflict`);
    }
  });

  it('ignores whole-model rotation via modelRotationBaker and RTC frame convergence while away instead of causing false conflicts (READER D R4 #3)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    try {
      for (const mode of ['turn-while-away', 'turn-back-while-away', 'rtc-converge'] as const) {
        modelRotationBaker.clear();
        useViewerStore.getState().stopCollab();
        const { store } = await startOwnerRoom();
        const roomId = useViewerStore.getState().collabRoomId!;
        const path = '/m0/0existingwall000000000';
        const model = useViewerStore.getState().models.get(MODEL)!;
        const geometry = model.geometryResult!;
        const mesh = geometry.meshes.find((m) => m.expressId === 45)!;
        const turned = { angle: 0.5, pivot: [0, 0, 0] as [number, number, number] };

        if (mode === 'turn-back-while-away') {
          modelRotationBaker.reconcile(new Map([[MODEL, { geometry, rotation: turned }]]));
        } else if (mode === 'rtc-converge') {
          mesh.origin = [10, 0, 0];
          geometry.coordinateInfo = { ...geometry.coordinateInfo, wasmRtcOffset: { x: 1000, y: 0, z: 0 } };
        }
        useViewerStore.getState().stopCollab();

        if (mode === 'turn-while-away') {
          modelRotationBaker.reconcile(new Map([[MODEL, { geometry, rotation: turned }]]));
        } else if (mode === 'turn-back-while-away') {
          modelRotationBaker.reconcile(new Map([[MODEL, { geometry, rotation: ZERO_ROTATION }]]));
        } else if (mode === 'rtc-converge') {
          convergeGeometryOntoRtcAnchor([geometry], { x: 0, y: 0, z: 0 });
        }

        const peerSession = await collab.createCollabSession({
          roomId,
          user: { id: `peer-frame-${mode}`, name: 'Peer', color: '#00aa88' },
          provider: 'indexeddb',
        });
        await peerSession.whenSynced;
        peerSession.doc.transact(() => {
          collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
          collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        peerSession.dispose();

        useViewerStore.setState({ collabGeometryNotice: null });
        await useViewerStore.getState().startCollab({
          roomId,
          role: 'admin',
          seed: {
            models: [{
              modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
              idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
            }],
          },
        });
        await waitFor(
          () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
          `${mode}: frame/heading change while away did not falsely block peer shape`,
          1200,
        );
        assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /while you were away/i, `${mode}: no false conflict`);
      }
    } finally {
      modelRotationBaker.clear();
    }
  });

  it('protects an offline own reshape after visiting a second room without false notices or overwrite (READER D R5 #1)', async () => {
    for (const r1PeerChanged of [false, true]) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const room1Id = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      useViewerStore.getState().stopCollab();

      // Offline own reshape to 3 triangles + Undo step.
      const reshaped = makeMesh(45, 3, 5);
      useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'ReshapedLocal');
      useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [reshaped]]]), undefined, 'own');
      assert.equal(useViewerStore.getState().canUndo(MODEL), true);

      // Visit a brand-new Room 2 seeded from the same open model, then leave Room 2.
      const room2Id = `room2-visit-${r1PeerChanged}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await useViewerStore.getState().startCollab({
        roomId: room2Id,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [reshaped],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      useViewerStore.getState().stopCollab();

      if (r1PeerChanged) {
        const peerHash = await uploadMeshBlob(makeMesh(45, 4, 9));
        const peerSession = await collab.createCollabSession({
          roomId: room1Id,
          user: { id: 'peer-r1-vs-r2', name: 'Peer', color: '#00aa88' },
          provider: 'indexeddb',
        });
        await peerSession.whenSynced;
        peerSession.doc.transact(() => {
          collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
          collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        peerSession.dispose();
      }

      // Return to Room 1: own reshape and Undo must survive!
      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId: room1Id,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [reshaped],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const nowMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      assert.equal(nowMesh.indices.length, 9, `r1PeerChanged=${r1PeerChanged}: own 3-triangle reshape survives Room 2 visit`);
      assert.equal(useViewerStore.getState().canUndo(MODEL), true, `r1PeerChanged=${r1PeerChanged}: Undo preserved`);
      if (r1PeerChanged) {
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i, 'conflict shown when R1 peer also changed');
      } else {
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /not shared in the room yet/i, 'warns kept local shape is not shared in R1 yet');
        assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /someone else/i, 'no false "someone else changed" notice when R1 was unchanged');
      }
    }
  });

  it('ignores Exploded lifts at 300 m / 700 m and released CPU buffers while still protecting real own moves (READER D R5 #2)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    for (const mode of ['lift-300', 'lift-700', 'cpu-release-only', 'cpu-release-plus-own-move'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      const mesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
      mesh.positions[1] = 0.1234567;
      useViewerStore.getState().stopCollab();

      if (mode === 'lift-300') {
        bringToLevel([mesh], new Map([[45, 300]]));
      } else if (mode === 'lift-700') {
        bringToLevel([mesh], new Map([[45, 700]]));
        bringToLevel([mesh], new Map([[45, 0]]));
      } else if (mode === 'cpu-release-only') {
        releaseCpuMeshBuffers([mesh]);
      } else {
        releaseCpuMeshBuffers([mesh]);
        moveElementMesh(useViewerStore.getState(), MODEL, 45, [1.5, 0, 0], 'own');
      }

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-r5-${mode}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [mesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      if (mode === 'cpu-release-plus-own-move') {
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i, 'own move after CPU buffer release still protected');
        assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 0, 'released mesh was not overwritten by peer shape');
      } else {
        await waitFor(
          () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
          `${mode}: view-only lift or CPU release did not trigger false conflict`,
          1200,
        );
        assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /while you were away/i);
      }
    }
  });

  it('honours explicit own/peer/view sources and classifies peer-triggered remesh and carried windows/doors accurately (ARMY LEAD Points 1 & 2)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    // Point 1: explicit 'view' and 'peer' calls never mark the element as locally edited.
    for (const src of ['view', 'peer'] as const) {
      useViewerStore.getState().stopCollab();
      const { store } = await startOwnerRoom();
      const roomId = useViewerStore.getState().collabRoomId!;
      const path = '/m0/0existingwall000000000';
      useViewerStore.getState().stopCollab();

      useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(45, 2, 2)]]]), undefined, src);
      moveElementMesh(useViewerStore.getState(), MODEL, 45, [4, 0, 0], src);
      useViewerStore.getState().setPendingMeshRotations(new Map([[45, { angle: 0.5, pivot: [0, 0, 0] }]]), src);

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `peer-src-${src}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
        `source=${src}: never counts as own edit`,
        1200,
      );
    }

    // Point 2a: remesh-service triggered by a peer-origin mutation derives 'peer', not 'own'.
    useViewerStore.getState().stopCollab();
    const { store: remeshStore } = await startOwnerRoom();
    const remeshRoomId = useViewerStore.getState().collabRoomId!;
    const remeshPath = '/m0/0existingwall000000000';
    useViewerStore.getState().stopCollab();

    const remeshModel = useViewerStore.getState().models.get(MODEL)!;
    const remeshGeom = remeshModel.geometryResult!;
    useViewerStore.setState({
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...remeshModel,
        geometryResult: {
          ...remeshGeom,
          coordinateInfo: { ...remeshGeom.coordinateInfo, wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } },
        },
      }),
    });
    const remeshView = useViewerStore.getState().mutationViews.get(MODEL)!;
    const beforeCount = remeshView.getMutationCount();
    remeshView.setAttribute(45, 'Name', 'PeerParamEdit');
    noteOrigin(remeshView, remeshView.getMutations(beforeCount).map((m) => m.id), 'theirs');

    setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
      alive: true,
      setConfig() {},
      dispose() {},
      styleWire: async () => ({
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(),
        materialColorCounts: new Uint32Array(),
        materialColors: new Uint8Array(),
      }),
      remesh: async () => ({
        meshes: [makeMesh(45, 2, 3)],
        csgFailures: 0,
        ms: { prepass: 0, produce: 0 },
      }),
    }));
    try {
      const outcome = await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
      assert.equal(outcome.status, 'applied', 'scripted peer-triggered remesh applied');
    } finally {
      setRemeshClientFactory(null);
    }

    const peerSession2 = await collab.createCollabSession({
      roomId: remeshRoomId,
      user: { id: 'peer-after-peer-remesh', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession2.whenSynced;
    peerSession2.doc.transact(() => {
      collab.createGeometry(peerSession2.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession2.doc, remeshPath, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession2.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId: remeshRoomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: remeshStore, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'peer-triggered remesh did not mark wall as locally edited',
      1200,
    );

    // Point 2b: carried window/door in wall opening follows wall move provenance ('own' -> own, 'peer' -> peer).
    const hostedIfc = MINIMAL_IFC.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      [
        "#55=IFCOPENINGELEMENT('0opening00000000000000',$,'Op',$,$,#12,$,$,$);",
        "#60=IFCWINDOW('0window000000000000000',$,'Win',$,$,#12,$,$,1.,1.);",
        "#56=IFCRELVOIDSELEMENT('0relvoid00000000000000',$,$,$,#45,#55);",
        "#57=IFCRELFILLSELEMENT('0relfill00000000000000',$,$,$,#55,#60);",
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    const windowPeerHash = await uploadMeshBlob(makeMesh(60, 4, 8));
    for (const moveSource of ['own', 'peer'] as const) {
      useViewerStore.getState().stopCollab();
      const hostedStore = await new IfcParser().parseColumnar(new TextEncoder().encode(hostedIfc).buffer, { disableWorkerScan: true });
      const wallMesh = makeMesh(45, 1, 0);
      const winMesh = makeMesh(60, 1, 1);
      const geomRes = {
        meshes: [wallMesh, winMesh],
        totalTriangles: 2,
        totalVertices: 6,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 1 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 1 } },
          hasLargeCoordinates: false,
        },
      };
      useViewerStore.setState({
        models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: hostedStore, geometryResult: geomRes, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
        activeModelId: MODEL,
        ifcDataStore: hostedStore,
        geometryResult: geomRes,
        mutationViews: new Map([[MODEL, new MutablePropertyView(hostedStore.properties, MODEL)]]),
        undoStacks: new Map(),
        redoStacks: new Map(),
        collabGeometryNotice: null,
      });
      const hostedRoomId = `hosted-${moveSource}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await useViewerStore.getState().startCollab({
        roomId: hostedRoomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'hosted.ifc', store: hostedStore, isIfcx: false, meshes: [wallMesh, winMesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'hosted.ifc',
          }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      useViewerStore.getState().stopCollab();

      // Move host wall #45 (which carries window #60 via VoidsElement -> FillsElement).
      moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], moveSource);

      const peerSessionWin = await collab.createCollabSession({
        roomId: hostedRoomId,
        user: { id: `peer-win-${moveSource}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSessionWin.whenSynced;
      peerSessionWin.doc.transact(() => {
        collab.createGeometry(peerSessionWin.doc, windowPeerHash, { type: 'mesh', source: 'mesh-blob', blobHash: windowPeerHash });
        collab.setGeometryRef(peerSessionWin.doc, '/m0/0window000000000000000', { geomIds: [windowPeerHash] });
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      peerSessionWin.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId: hostedRoomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'hosted.ifc', store: hostedStore, isIfcx: false, meshes: [wallMesh, winMesh],
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'hosted.ifc',
          }],
        },
      });
      if (moveSource === 'own') {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const nowWin = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 60)!;
        assert.equal(nowWin.indices.length, 3, 'own host wall move protects carried window #60');
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Win.*changed both here and in the room/i);
      } else {
        await waitFor(
          () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 60)?.indices.length === 12,
          'peer host wall move does not falsely mark carried window #60 as own',
          1200,
        );
      }
    }
  });

  it('tracks never-reused Undo IDs across Undo -> different edit at same stack depth and helper-record Undo (ARMY LEAD Point 3)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));

    // Subcase A: Edit A in Room 1 (depth 1) -> leave -> Undo (depth 0) -> Edit B (depth 1, SAME depth) -> must count as changed!
    const { store } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'EditA');
    const meshA = makeMesh(45, 2, 1);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [meshA]]]), undefined, 'own');
    useViewerStore.getState().stopCollab();

    useViewerStore.getState().undo(MODEL);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length ?? 0, 0);
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'EditB');
    const meshB = makeMesh(45, 3, 6);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [meshB]]]), undefined, 'own');
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length, 1, 'same stack depth as synced EditA');

    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-same-depth', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false, meshes: [meshB],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 9, 'EditB at same undo depth is protected');
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i);

    // Subcase B: Helper-record edit (#10 CartesianPoint) + remesh -> Undo pops #10 + remesh -> clears cleanly (no false conflict).
    useViewerStore.getState().stopCollab();
    const { store: helperStore } = await startOwnerRoom();
    const helperRoomId = useViewerStore.getState().collabRoomId!;
    useViewerStore.getState().stopCollab();

    useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [5, 0, 0]);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(45, 3, 5)]]]), undefined, 'own');
    // Undo pops the helper mutation and replays remesh back to 1-triangle mesh.
    useViewerStore.getState().undo(MODEL);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(45, 1, 0)]]]), undefined, 'own');

    const peerSessionH = await collab.createCollabSession({
      roomId: helperRoomId,
      user: { id: 'peer-helper-undo', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSessionH.whenSynced;
    peerSessionH.doc.transact(() => {
      collab.createGeometry(peerSessionH.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSessionH.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSessionH.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId: helperRoomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: helperStore, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'helper-record Undo cleared own edit cleanly so peer shape hydrated',
      1200,
    );
  });

  it('allows manual net-zero move to clear only when no peer change intervened, while Undo clears after conflict (ARMY LEAD Points 4 & 7)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    const { store } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().stopCollab();

    // Owner moves +3 m offline via real translateEntity (history-backed), peer reshapes while away -> rejoin conflicts.
    const moved = useViewerStore.getState().translateEntity(MODEL, 45, [3, 0, 0]);
    assert.equal(moved.ok, true);
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-point4', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    const rejoin = async () => {
      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({
        roomId,
        role: 'admin',
        seed: {
          models: [{
            modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
            meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
            idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
          }],
        },
      });
    };

    // 1st rejoin: conflict keeps owner's moved wall and records peer conflict.
    await rejoin();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 3);
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i);

    // Point 4: Owner moves -3 m back BY HAND (NOT Undo) after peer conflict -> must NOT clear conflict silently!
    useViewerStore.getState().stopCollab();
    const movedBack = useViewerStore.getState().translateEntity(MODEL, 45, [-3, 0, 0]);
    assert.equal(movedBack.ok, true);
    await rejoin();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!.indices.length, 3, 'manual net-zero after peer conflict stays protected');
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i);

    // Point 7: Owner hits UNDO twice (back to synced mark) -> conflict clears and peer's 4-triangle shape hydrates on rejoin!
    useViewerStore.getState().stopCollab();
    useViewerStore.getState().undo(MODEL);
    useViewerStore.getState().undo(MODEL);
    assert.equal(useViewerStore.getState().canUndo(MODEL), false);
    await rejoin();
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'Undo back to synced mark releases conflict so peer shape is not silently dropped',
      1200,
    );
  });

  it('protects pre-join own edits and restored sessions on first visit to an existing room and isolates marks per store instance (ARMY LEAD Points 5 & 6)', async () => {
    const peerHash = await uploadMeshBlob(makeMesh(45, 4, 8));
    // Create an existing room containing peerHash for #45.
    const { store: oldStore } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const path = '/m0/0existingwall000000000';
    useViewerStore.getState().stopCollab();

    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-prejoin', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
      collab.setGeometryRef(peerSession.doc, path, { geomIds: [peerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    // Remove and re-add the model with a brand-new IfcDataStore (Point 6): oldStore's mark must NOT match newStore!
    const newStore = await new IfcParser().parseColumnar(new TextEncoder().encode(MINIMAL_IFC).buffer, { disableWorkerScan: true });
    assert.notEqual(newStore, oldStore);
    const localMesh = makeMesh(45, 3, 5);
    const geomRes = {
      meshes: [localMesh],
      totalTriangles: 3,
      totalVertices: 9,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 8, z: 1 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 8, z: 1 } },
        hasLargeCoordinates: false,
      },
    };
    useViewerStore.setState({
      models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: newStore, geometryResult: geomRes, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
      activeModelId: MODEL,
      ifcDataStore: newStore,
      geometryResult: geomRes,
      mutationViews: new Map([[MODEL, new MutablePropertyView(newStore.properties, MODEL)]]),
      undoStacks: new Map(),
      redoStacks: new Map(),
      collabGeometryNotice: null,
    });

    // Make a pre-join own edit (simulating local authoring or restored session edit before joining existing room).
    useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'PreJoinOwnEdit');
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [localMesh]]]), undefined, 'own');

    // Join existing room for the first time with newStore (no mark yet): pre-join edit is protected and user is warned.
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: newStore, isIfcx: false, meshes: [localMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterMesh = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45)!;
    assert.equal(afterMesh.indices.length, 9, 'pre-join 3-triangle own edit is kept instead of silently overwritten');
    assert.equal(useViewerStore.getState().canUndo(MODEL), true, 'pre-join Undo step is preserved');
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i, 'user sees conflict notice on first visit');

    // Counter-check (Point 6): an untouched reopened store gets reconnectReopenedNotSynced, NOT oldStore's synced mark or false conflict.
    useViewerStore.getState().stopCollab();
    const cleanStore = await new IfcParser().parseColumnar(new TextEncoder().encode(MINIMAL_IFC).buffer, { disableWorkerScan: true });
    const cleanMesh = makeMesh(45, 1, 0);
    useViewerStore.setState({
      models: new Map([[MODEL, {
        ...fixtureModel(MODEL), ifcDataStore: cleanStore,
        geometryResult: { ...geomRes, meshes: [cleanMesh], totalTriangles: 1, totalVertices: 3 },
        idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4',
      }]]),
      activeModelId: MODEL,
      ifcDataStore: cleanStore,
      geometryResult: { ...geomRes, meshes: [cleanMesh], totalTriangles: 1, totalVertices: 3 },
      mutationViews: new Map([[MODEL, new MutablePropertyView(cleanStore.properties, MODEL)]]),
      undoStacks: new Map(),
      redoStacks: new Map(),
      collabGeometryNotice: null,
    });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store: cleanStore, isIfcx: false, meshes: [cleanMesh],
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /reopening the file/i, 'fresh clean store gets honest reopened notice, never reusing oldStore mark');
    assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i);
  });

  it('agrees with #15374 placement references: omitted Representation still warns shapeNotInFile and peer placement-helper remesh derives peer source', async () => {
    // (a) Under #15374, Representation = null / '$' is accepted as an omitted slot,
    // which clears STEP geometry; it must NOT suppress shapeNotInFile when a mesh blob accompanies it.
    const meshHash = await uploadMeshBlob(makeMesh(45, 3, 4));
    for (const omitted of [null, '$'] as const) {
      useViewerStore.getState().stopCollab();
      const { doc } = await startOwnerRoom();
      const peerDoc = makePeerDoc(doc);
      const path = '/m0/0existingwall000000000';
      useViewerStore.setState({ collabGeometryNotice: null });
      peerDoc.transact(() => {
        collab.setAttribute(peerDoc, path, 'bsi::ifc::prop::Representation', omitted);
        collab.createGeometry(peerDoc, meshHash, { type: 'mesh', source: 'mesh-blob', blobHash: meshHash });
        collab.setGeometryRef(peerDoc, path, { geomIds: [meshHash] });
      });
      syncFromPeer(peerDoc, doc);
      await waitFor(
        () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 9,
        `omitted=${String(omitted)}: mesh hydrated`,
      );
      assert.match(
        useViewerStore.getState().collabGeometryNotice ?? '',
        /Existing.*could not be written into your file/i,
        `omitted=${String(omitted)}: clearing STEP Representation does not suppress shapeNotInFile`,
      );
    }

    // (b) Peer edits unpacked IfcCartesianPoint (#10) via #15374's placement reference path,
    // then requestRemesh rebuilds wall #45: remeshEditSource inspects sub.ids (including #10),
    // derives 'peer' (not 'own'), so #45 never triggers a false conflict on rejoin.
    useViewerStore.getState().stopCollab();
    const { store, doc } = await startOwnerRoom();
    const roomId = useViewerStore.getState().collabRoomId!;
    const wallPath = '/m0/0existingwall000000000';
    const pointPath = '/m0/ifc-lite-ref-10';
    const { registerEntityPath } = await import('./entity-paths.js');
    registerEntityPath(store, 10, pointPath);

    doc.transact(() => {
      collab.createEntity(doc, pointPath, {
        ifcClass: 'IfcCartesianPoint',
        attributes: { 'bsi::ifc::class': { code: 'IfcCartesianPoint' } },
      });
    });

    const peerDoc = makePeerDoc(doc);
    peerDoc.transact(() => {
      collab.setAttribute(peerDoc, pointPath, 'bsi::ifc::prop::Coordinates', [0, 0, 7]);
    });
    syncFromPeer(peerDoc, doc);
    assert.deepEqual(
      useViewerStore.getState().mutationViews.get(MODEL)?.getPositionalMutationsForEntity(10)?.get(0),
      [0, 0, 7],
      '#15374 applied peer Coordinates update to unpacked IfcCartesianPoint #10',
    );

    const model = useViewerStore.getState().models.get(MODEL)!;
    useViewerStore.setState({
      models: new Map(useViewerStore.getState().models).set(MODEL, {
        ...model,
        geometryResult: {
          ...model.geometryResult!,
          coordinateInfo: { ...model.geometryResult!.coordinateInfo, wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } },
        },
      }),
    });
    setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
      alive: true,
      setConfig() {},
      dispose() {},
      styleWire: async () => ({
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(),
        materialColorCounts: new Uint32Array(),
        materialColors: new Uint8Array(),
      }),
      remesh: async () => ({ meshes: [makeMesh(45, 2, 7)], csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
    }));
    try {
      const outcome = await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
      assert.equal(outcome.status, 'applied', 'remesh after #15374 peer placement edit applied');
    } finally {
      setRemeshClientFactory(null);
    }

    useViewerStore.getState().stopCollab();
    const nextPeerHash = await uploadMeshBlob(makeMesh(45, 4, 9));
    const peerSession = await collab.createCollabSession({
      roomId,
      user: { id: 'peer-after-15374', name: 'Peer', color: '#00aa88' },
      provider: 'indexeddb',
    });
    await peerSession.whenSynced;
    peerSession.doc.transact(() => {
      collab.createGeometry(peerSession.doc, nextPeerHash, { type: 'mesh', source: 'mesh-blob', blobHash: nextPeerHash });
      collab.setGeometryRef(peerSession.doc, wallPath, { geomIds: [nextPeerHash] });
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    peerSession.dispose();

    useViewerStore.setState({ collabGeometryNotice: null });
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      },
    });
    await waitFor(
      () => useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.find((m) => m.expressId === 45)?.indices.length === 12,
      'peer #15374 placement edit + remesh did not mark wall as own-edited',
      1200,
    );
    assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i);
  });
});
