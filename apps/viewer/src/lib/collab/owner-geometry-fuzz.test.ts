/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic seeded fuzz verification for the record-based owner-side 3D
 * edit ledger (#14903).
 *
 * Test 1 runs end-to-end multi-step randomized sequences through real
 * `startCollab`, real `requestRemesh`, scripted pending/failing blob uploads,
 * offline & connected edits, renames vs reshapes, fast A->B remesh + Undo B,
 * live peer reshape/clear/delete/late-entry over kept offline work, and view
 * transforms (Exploded 300/700 m, whole-model rotation).
 *
 * Test 2 runs 2,000 fast state-machine sequences over the full reconciliation
 * and edit-ledger surface (including far coords up to 5,000,000 m, Room 2
 * visits, RTC convergence, CPU buffer release, renames, pending/failed uploads,
 * live peer updates over kept work, and fast A->B Undo).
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
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release.js';
import { bringToLevel } from '@/lib/held-lift.js';
import { holdElementMoves, moveElementMesh, releaseElementMoves } from '@/lib/model-placement/move-element.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { ZERO_ROTATION } from '@/lib/model-placement/rotation.js';
import { requestRemesh, setRemeshClientFactory, type RemeshClientLike } from '@/lib/remesh/remesh-service.js';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { registerEntityPath } from './entity-paths.js';
import { encodeMesh } from './mesh-codec.js';
import { beginCollabAttempt, liveCollabAttempt } from './session-attempt.js';

const MODEL = 'owner-fuzz-model';
const WALL_PATH = '/m0/0existingwall000000000';
const WALL2_PATH = '/m0/0secondwall00000000000';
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
  "#60=IFCWALL('0secondwall00000000000',$,'Second',$,$,#12,$,$,$);",
  "#50=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#40));",
  "#51=IFCRELAGGREGATES('1relagg000000000000000',$,$,$,#40,(#41));",
  "#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#45,#60),#41);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeMesh(tris: number, x0 = 0, y0 = 0.1234567, originX?: number, expressId = 45): MeshData {
  const positions = new Float32Array(tris * 9);
  const normals = new Float32Array(tris * 9);
  const indices = new Uint32Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const b = t * 9;
    positions[b] = x0 + t; positions[b + 1] = y0; positions[b + 2] = 0;
    positions[b + 3] = x0 + t + 1; positions[b + 4] = y0; positions[b + 5] = 0;
    positions[b + 6] = x0 + t + 1; positions[b + 7] = y0 + 2.5; positions[b + 8] = 0;
    indices[t * 3] = t * 3; indices[t * 3 + 1] = t * 3 + 1; indices[t * 3 + 2] = t * 3 + 2;
  }
  return {
    expressId, ifcType: 'IfcWall', positions, normals, indices, color: [0.8, 0.8, 0.8, 1],
    ...(originX !== undefined ? { origin: [originX, 0, 0] as [number, number, number] } : {}),
  };
}

const templatePromise = new IfcParser().parseColumnar(new TextEncoder().encode(MINIMAL_IFC).buffer, { disableWorkerScan: true });
async function cloneStore(): Promise<IfcDataStore> {
  const base = await templatePromise;
  return Object.assign(Object.create(Object.getPrototypeOf(base)), base);
}

const geomApi = {
  iterEntities: collab.iterEntities,
  getGeometryRef: collab.getGeometryRef,
  getGeometry: collab.getGeometry,
  createGeometry: collab.createGeometry,
  hasEntity: collab.hasEntity,
  addGeometryRef: collab.addGeometryRef,
  setGeometryRef: collab.setGeometryRef,
};
const placementApi = {
  getEntityPlacement: collab.getEntityPlacement,
  setEntityPlacement: collab.setEntityPlacement,
  getPlacementBaseline: collab.getPlacementBaseline,
  setPlacementBaseline: collab.setPlacementBaseline,
  getPlacementPoint: collab.getPlacementPoint,
  setPlacementPoint: collab.setPlacementPoint,
};

const emptyWire = {
  styleIds: new Uint32Array(),
  styleColors: new Uint8Array(),
  materialElementIds: new Uint32Array(),
  materialColorCounts: new Uint32Array(),
  materialColors: new Uint8Array(),
};

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(predicate(), `timed out waiting for: ${label}`);
}

const initialState = useViewerStore.getState();

describe('owner-side 3D edit ledger seeded fuzz (#14903)', () => {
  afterEach(() => {
    setRemeshClientFactory(null);
    useViewerStore.getState().stopCollab();
    modelRotationBaker.clear();
    useViewerStore.setState(initialState, true);
  });

  it('satisfies both product rules end-to-end across connected/offline edits, pending/failed uploads, renames, fast A->B remesh+undo, and live peer updates', async () => {
    const blobStore = await collab.createIndexedDbBlobStore();
    const peerHash4 = (await blobStore.put(encodeMesh(makeMesh(4, 0, 8)))).hash;
    const peerHash5 = (await blobStore.put(encodeMesh(makeMesh(5, 0, 11)))).hash;

    const e2eFailures: string[] = [];
    const scenarios = [
      'offline-reshape-unchanged-then-live-peer',
      'offline-reshape-conflict-then-live-peer',
      'offline-reshape-then-live-clear',
      'offline-reshape-then-live-delete',
      'offline-reshape-then-late-geom-entry',
      'connected-upload-hangs-leave-peer-rejoin',
      'connected-upload-fails-leave-peer-rejoin',
      'connected-upload-done-leave-peer-rejoin',
      'offline-rename-only-vs-peer-reshape',
      'offline-fast-A-B-real-remesh-undo-B-vs-peer',
      'offline-undo-only-edit-double-remesh-vs-peer',
      'restored-session-real-remesh-vs-peer',
      'offline-move-then-live-peer',
      'view-exploded-and-turn-only-vs-peer',
      'connected-move-sent-then-live-peer-reshape',
      'connected-move-sent-then-live-peer-delete',
      'connected-move-and-reshape-sent-leave-rejoin-direct',
      'connected-move-and-real-remesh-sent-leave-rejoin',
      'unsent-real-remesh-survives-history-invalidation',
    ] as const;

    for (let idx = 0; idx < scenarios.length; idx++) {
      const scenario = scenarios[idx];
      const rng = mulberry32(idx * 131 + 7);
      const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
      setRemeshClientFactory(null);
      useViewerStore.getState().stopCollab();
      modelRotationBaker.clear();

      const store = await cloneStore();
      const startCoord = pick([0, 1500]);
      const initMesh = makeMesh(1, startCoord, 0.1234567, undefined, 45);
      const secondMesh = makeMesh(1, 0, 2, undefined, 60);
      const geom = {
        meshes: [initMesh, secondMesh],
        totalTriangles: 2,
        totalVertices: 6,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 1 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 1 } },
          hasLargeCoordinates: false,
        },
      };
      useViewerStore.setState({
        models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: store, geometryResult: geom, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
        activeModelId: MODEL,
        ifcDataStore: store,
        geometryResult: geom,
        mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
        editEnabled: true,
        undoStacks: new Map(),
        redoStacks: new Map(),
        mutationBatchTags: new Map(),
        mutationMeshTranslations: new Map(),
        collabGeometryNotice: null,
      });

      const roomId = `e2e-l5-${idx}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const seedOf = () => ({
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 40));

      const wall45 = () => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === 45);
      const peerEditAway = async (mode: 'reshape4' | 'clear') => {
        const ps = await collab.createCollabSession({
          roomId,
          user: { id: `peer-away-${idx}`, name: 'Peer', color: '#00aa88' },
          provider: 'indexeddb',
        });
        await ps.whenSynced;
        ps.doc.transact(() => {
          if (mode === 'reshape4') {
            collab.createGeometry(ps.doc, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
            collab.setGeometryRef(ps.doc, WALL_PATH, { geomIds: [peerHash4] });
          } else {
            collab.setGeometryRef(ps.doc, WALL_PATH, { geomIds: [] });
          }
        });
        await new Promise((r) => setTimeout(r, 50));
        ps.dispose();
      };
      const sendLivePeer = (fn: (peerDoc: RoomDoc) => void) => {
        const doc = useViewerStore.getState().collabSession!.doc as RoomDoc;
        const peerDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
        peerDoc.transact(() => fn(peerDoc));
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
      };

      try {
        if (scenario === 'offline-reshape-unchanged-then-live-peer' || scenario === 'offline-reshape-conflict-then-live-peer'
          || scenario === 'offline-reshape-then-live-clear' || scenario === 'offline-reshape-then-live-delete'
          || scenario === 'offline-reshape-then-late-geom-entry') {
          useViewerStore.getState().stopCollab();
          useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [1, 0, 0]);
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(3, startCoord, 5)]]]), undefined, 'own');
          if (scenario === 'offline-reshape-conflict-then-live-peer') await peerEditAway('reshape4');

          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 80));

          const rejoinNotice = useViewerStore.getState().collabGeometryNotice ?? '';
          if (wall45()?.indices.length !== 9) e2eFailures.push(`${scenario}: lost own 3-tri on rejoin (${wall45()?.indices.length})`);
          if (!/Existing/i.test(rejoinNotice)) e2eFailures.push(`${scenario}: missing element notice on rejoin (notice=${JSON.stringify(rejoinNotice)})`);

          // Now a live peer update arrives while the kept offline edit is still un-shared.
          useViewerStore.setState({ collabGeometryNotice: null });
          if (scenario === 'offline-reshape-then-live-clear') {
            sendLivePeer((pd) => collab.setGeometryRef(pd, WALL_PATH, { geomIds: [] }));
          } else if (scenario === 'offline-reshape-then-live-delete') {
            sendLivePeer((pd) => collab.deleteEntity(pd, WALL_PATH));
          } else if (scenario === 'offline-reshape-then-late-geom-entry') {
            sendLivePeer((pd) => collab.setGeometryRef(pd, WALL_PATH, { geomIds: ['g-late'] }));
            await new Promise((r) => setTimeout(r, 25));
            sendLivePeer((pd) => collab.createGeometry(pd, 'g-late', { type: 'mesh', source: 'mesh-blob', blobHash: peerHash5 }));
          } else {
            sendLivePeer((pd) => {
              collab.createGeometry(pd, peerHash5, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash5 });
              collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash5] });
            });
          }
          await new Promise((r) => setTimeout(r, 120));
          const liveNotice = useViewerStore.getState().collabGeometryNotice ?? '';
          if (wall45()?.indices.length !== 9) e2eFailures.push(`${scenario}: live peer overwrote kept 3-tri (${wall45()?.indices.length})`);
          if (!useViewerStore.getState().canUndo(MODEL)) e2eFailures.push(`${scenario}: live peer cleared Undo of kept work`);
          if (!/Existing/i.test(liveNotice)) e2eFailures.push(`${scenario}: live peer over kept work lacked notice (${JSON.stringify(liveNotice)})`);
          if (/while you were away/i.test(liveNotice)) e2eFailures.push(`${scenario}: live conflict notice falsely said "while you were away" (${JSON.stringify(liveNotice)})`);
          // A second consecutive live peer edit on the same conflicted element must not repeat the notice.
          if (scenario === 'offline-reshape-conflict-then-live-peer') {
            useViewerStore.setState({ collabGeometryNotice: null });
            sendLivePeer((pd) => {
              collab.createGeometry(pd, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
              collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash4] });
            });
            await new Promise((r) => setTimeout(r, 80));
            if (useViewerStore.getState().collabGeometryNotice !== null) {
              e2eFailures.push(`${scenario}: repeated live peer edit spammed conflict notice (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
            }
          }
        } else if (scenario === 'connected-upload-hangs-leave-peer-rejoin' || scenario === 'connected-upload-fails-leave-peer-rejoin'
          || scenario === 'connected-upload-done-leave-peer-rejoin') {
          const attempt = liveCollabAttempt()!;
          const realBlobs = await attempt.blobStore();
          let releasePut: () => void = () => {};
          if (scenario === 'connected-upload-hangs-leave-peer-rejoin') {
            const gate = new Promise<void>((resolve) => { releasePut = resolve; });
            attempt.setBlobStoreFactory(async () => ({
              ...realBlobs,
              get: (h: string) => realBlobs.get(h),
              put: async (data: Uint8Array) => { await gate; return realBlobs.put(data); },
            }));
          } else if (scenario === 'connected-upload-fails-leave-peer-rejoin') {
            attempt.setBlobStoreFactory(async () => ({
              ...realBlobs,
              get: (h: string) => realBlobs.get(h),
              put: async () => { throw new Error('upload failed'); },
            }));
          }
          const ownMesh = makeMesh(3, startCoord, 5);
          useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [2, 0, 0]);
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [ownMesh]]]), undefined, 'own');
          useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [ownMesh]);
          await new Promise((r) => setTimeout(r, scenario === 'connected-upload-done-leave-peer-rejoin' ? 80 : 40));

          useViewerStore.getState().stopCollab();
          releasePut();
          await peerEditAway('reshape4');

          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          if (scenario === 'connected-upload-done-leave-peer-rejoin') {
            await waitFor(() => wall45()?.indices.length === 12, 'uploaded shape replaced by newer peer shape');
          } else {
            await new Promise((r) => setTimeout(r, 120));
            if (wall45()?.indices.length !== 9) e2eFailures.push(`${scenario}: un-uploaded 3-tri lost on rejoin (${wall45()?.indices.length})`);
            if (!useViewerStore.getState().canUndo(MODEL)) e2eFailures.push(`${scenario}: Undo cleared for un-uploaded edit`);
            if (!/Existing/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) e2eFailures.push(`${scenario}: missing conflict notice`);
          }
        } else if (scenario === 'offline-rename-only-vs-peer-reshape') {
          useViewerStore.getState().stopCollab();
          useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'RenamedOnly');
          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          const deadline = Date.now() + 300;
          while (Date.now() < deadline && wall45()?.indices.length !== 12) await new Promise((r) => setTimeout(r, 15));
          if (wall45()?.indices.length !== 12) e2eFailures.push(`${scenario}: offline rename falsely blocked peer 4-tri (${wall45()?.indices.length})`);
          if (/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
            e2eFailures.push(`${scenario}: offline rename showed false conflict notice`);
          }
        } else if (scenario === 'offline-fast-A-B-real-remesh-undo-B-vs-peer') {
          useViewerStore.getState().stopCollab();
          let releaseA!: () => void;
          const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
          let calls = 0;
          setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
            alive: true, setConfig() {}, dispose() {},
            styleWire: async () => emptyWire,
            remesh: async () => {
              const n = ++calls;
              if (n === 1) await gateA;
              return { meshes: [makeMesh(n === 1 ? 2 : 3, startCoord, n === 1 ? 4 : 6)], csgFailures: 0, ms: { prepass: 0, produce: 0 } };
            },
          }));
          // Edit A on wall #45 (real requestRemesh held mid-flight), then fast Edit B on wall #60
          // BEFORE A's mesh arrives -> A's replace sees B at top of undoStack, then Undo B pops B
          // while Edit A is still active on wall #45!
          useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [1, 0, 0]);
          const remeshA = requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
          useViewerStore.getState().setAttribute(MODEL, 60, 'Name', 'FastEditB');
          releaseA();
          const outA = await remeshA;
          assert.equal(outA.status, 'applied');
          // Undo B (pops #60 rename, leaving #10 Edit A intact on wall #45!).
          useViewerStore.getState().undo(MODEL);
          setRemeshClientFactory(null);

          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 120));
          if (wall45()?.indices.length === 12) e2eFailures.push(`${scenario}: Edit A overwritten by peer after Undo B`);
          if (!/Existing/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) e2eFailures.push(`${scenario}: Edit A missing conflict notice after Undo B`);
        } else if (scenario === 'offline-undo-only-edit-double-remesh-vs-peer') {
          useViewerStore.getState().stopCollab();
          setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
            alive: true, setConfig() {}, dispose() {},
            styleWire: async () => emptyWire,
            remesh: async () => ({ meshes: [makeMesh(1, startCoord, 0.1234567)], csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
          }));
          useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [1, 0, 0]);
          await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
          useViewerStore.getState().undo(MODEL);
          // Two own remesh arrivals after undoing the only edit must never bump directToken.
          await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
          await requestRemesh(useViewerStore.getState, MODEL, [45], 'hostsChanged');
          setRemeshClientFactory(null);
          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await waitFor(() => wall45()?.indices.length === 12, 'peer 4-tri applied after undo + double remesh');
          if (/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
            e2eFailures.push(`${scenario}: false conflict after undo + double remesh`);
          }
        } else if (scenario === 'restored-session-real-remesh-vs-peer') {
          useViewerStore.getState().stopCollab();
          setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
            alive: true, setConfig() {}, dispose() {},
            styleWire: async () => emptyWire,
            remesh: async () => ({ meshes: [makeMesh(3, startCoord, 5)], csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
          }));
          // Restored session: empty undo/redo stacks, mutation already in view, modelFinalize calls requestRemesh.
          useViewerStore.getState().mutationViews.get(MODEL)!.setPositionalAttribute(10, 0, [2, 0, 0]);
          const out = await requestRemesh(useViewerStore.getState, MODEL, [45], 'hostsChanged');
          assert.equal(out.status, 'applied');
          setRemeshClientFactory(null);
          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 120));
          if (wall45()?.indices.length !== 9) e2eFailures.push(`${scenario}: restored edit remesh overwritten by peer (${wall45()?.indices.length})`);
          if (!/Existing/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) e2eFailures.push(`${scenario}: restored edit missing conflict notice`);
        } else if (scenario === 'offline-move-then-live-peer') {
          useViewerStore.getState().stopCollab();
          moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 60));
          useViewerStore.setState({ collabGeometryNotice: null });
          sendLivePeer((pd) => {
            collab.createGeometry(pd, peerHash5, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash5 });
            collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash5] });
          });
          await new Promise((r) => setTimeout(r, 120));
          if (wall45()?.indices.length !== 3 || !useViewerStore.getState().pendingElementMoves?.has(45)) {
            e2eFailures.push(`${scenario}: live peer dropped offline pending move (indices=${wall45()?.indices.length}, pending=${Boolean(useViewerStore.getState().pendingElementMoves?.has(45))})`);
          }
        } else if (scenario === 'view-exploded-and-turn-only-vs-peer') {
          useViewerStore.getState().stopCollab();
          const curGeom = useViewerStore.getState().models.get(MODEL)!.geometryResult!;
          bringToLevel([curGeom.meshes[0]], new Map([[45, 700]]));
          modelRotationBaker.reconcile(new Map([[MODEL, { geometry: curGeom, rotation: { angle: 0.5, pivot: [0, 0, 0] } }]]));
          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await waitFor(() => wall45()?.indices.length === 12, 'view-only ops hydrated peer 4-tri');
          if (/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
            e2eFailures.push(`${scenario}: false conflict on view-only ops`);
          }
        } else if (scenario === 'connected-move-sent-then-live-peer-reshape' || scenario === 'connected-move-sent-then-live-peer-delete') {
          const moved = useViewerStore.getState().translateEntity(MODEL, 45, [2, 0, 0]);
          assert.equal(moved.ok, true);
          const doc = useViewerStore.getState().collabSession!.doc;
          assert.deepEqual(collab.getEntityPlacement(doc, WALL_PATH)?.location, [2, 0, 0], 'move reached room');
          useViewerStore.setState({ collabGeometryNotice: null });
          if (scenario === 'connected-move-sent-then-live-peer-reshape') {
            sendLivePeer((pd) => {
              collab.createGeometry(pd, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
              collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash4] });
            });
            const deadline = Date.now() + 300;
            while (Date.now() < deadline && wall45()?.indices.length !== 12) await new Promise((r) => setTimeout(r, 15));
            if (wall45()?.indices.length !== 12) e2eFailures.push(`${scenario}: sent move blocked live peer 4-tri (${wall45()?.indices.length})`);
            if (/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
              e2eFailures.push(`${scenario}: false conflict after sent move (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
            }
          } else {
            sendLivePeer((pd) => collab.deleteEntity(pd, WALL_PATH));
            await new Promise((r) => setTimeout(r, 80));
            const view = useViewerStore.getState().mutationViews.get(MODEL)!;
            if (!view.isDeleted(45) || wall45() !== undefined) {
              e2eFailures.push(`${scenario}: sent move blocked live peer delete (deleted=${view.isDeleted(45)}, mesh=${Boolean(wall45())})`);
            }
            if (/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
              e2eFailures.push(`${scenario}: false conflict after sent move delete (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
            }
          }
        } else if (scenario === 'connected-move-and-reshape-sent-leave-rejoin-direct' || scenario === 'connected-move-and-real-remesh-sent-leave-rejoin') {
          const moved = useViewerStore.getState().translateEntity(MODEL, 45, [2, 0, 0]);
          assert.equal(moved.ok, true);
          const mesh3 = makeMesh(3, startCoord, 5);
          if (scenario === 'connected-move-and-reshape-sent-leave-rejoin-direct') {
            useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [mesh3]]]), undefined, 'own');
            useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [mesh3]);
          } else {
            setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
              alive: true, setConfig() {}, dispose() {},
              styleWire: async () => emptyWire,
              remesh: async () => ({ meshes: [mesh3], csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
            }));
            useViewerStore.getState().setAttribute(MODEL, 45, 'Representation', '#99');
            const out = await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
            assert.equal(out.status, 'applied');
            useViewerStore.getState().mirrorEntityGeometry(MODEL, 45, [mesh3]);
            setRemeshClientFactory(null);
          }
          await new Promise((r) => setTimeout(r, 120));
          useViewerStore.getState().stopCollab();
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 100));
          const rejoinNotice = useViewerStore.getState().collabGeometryNotice ?? '';
          if (/not shared in the room yet|changed both here/i.test(rejoinNotice)) {
            e2eFailures.push(`${scenario}: false rejoin notice after sent move+reshape (${JSON.stringify(rejoinNotice)})`);
          }
          sendLivePeer((pd) => {
            collab.createGeometry(pd, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
            collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash4] });
          });
          const deadline = Date.now() + 300;
          while (Date.now() < deadline && wall45()?.indices.length !== 12) await new Promise((r) => setTimeout(r, 15));
          if (wall45()?.indices.length !== 12) e2eFailures.push(`${scenario}: live peer 4-tri blocked after sent move+reshape rejoin (${wall45()?.indices.length})`);
        } else if (scenario === 'unsent-real-remesh-survives-history-invalidation') {
          useViewerStore.getState().stopCollab();
          setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
            alive: true, setConfig() {}, dispose() {},
            styleWire: async () => emptyWire,
            remesh: async () => ({ meshes: [makeMesh(3, startCoord, 5)], csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
          }));
          useViewerStore.getState().setAttribute(MODEL, 45, 'Representation', '#99');
          const out = await requestRemesh(useViewerStore.getState, MODEL, [45], 'shape');
          assert.equal(out.status, 'applied');
          setRemeshClientFactory(null);
          // Even if history is pruned (e.g., by peer placement/attribute invalidation), the unsent 3-tri shape stays protected.
          useViewerStore.getState().invalidateHistoryForEntity(MODEL, 45);
          assert.equal(useViewerStore.getState().canUndo(MODEL), false, 'undo entry was actually invalidated');
          await peerEditAway('reshape4');
          useViewerStore.setState({ collabGeometryNotice: null });
          await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
          await new Promise((r) => setTimeout(r, 120));
          if (wall45()?.indices.length !== 9) e2eFailures.push(`${scenario}: unsent shape lost after history invalidation (${wall45()?.indices.length})`);
        }
      } finally {
        setRemeshClientFactory(null);
      }
    }

    assert.deepEqual(e2eFailures, [], `end-to-end invariant failures:\n${e2eFailures.join('\n')}`);
  });

  it('has 0 lost own work, 0 false conflicts, and 0 missing peer shapes across 2,000 randomized sequences', async () => {
    const { scanInitialOwnerGeometry, snapshotRoomMarksOnLeave } = await import('./owner-geometry-scan.js');
    const { applyOwnerMeshBatches } = await import('./owner-geometry-apply.js');
    const { RepFreshnessTracker } = await import('./owner-geometry-reconcile.js');

    let lostOwnWork = 0;
    let falseConflict = 0;
    let missingPeerShape = 0;
    let missingUnsyncedNotice = 0;
    const failures: string[] = [];

    const SEEDS = 2000;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rng = mulberry32(seed);
      const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
      modelRotationBaker.clear();
      const store = await cloneStore();
      registerEntityPath(store, 45, WALL_PATH);
      registerEntityPath(store, 60, WALL2_PATH);

      const startCoord = pick([0, 1500, 3000]);
      const startOrigin = pick([undefined, 10, 3000, 5_000_000]);
      const initialMesh = makeMesh(1, startCoord, 0.1234567, startOrigin);
      const geometryResult = {
        meshes: [initialMesh],
        totalTriangles: 1,
        totalVertices: 3,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          wasmRtcOffset: startOrigin === 10 ? { x: 1000, y: 0, z: 0 } : undefined,
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2.5, z: 0 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2.5, z: 0 } },
          hasLargeCoordinates: false,
        },
      };
      const view = new MutablePropertyView(store.properties, MODEL);
      useViewerStore.setState({
        models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: store, geometryResult, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
        activeModelId: MODEL,
        ifcDataStore: store,
        geometryResult,
        collabRoomModels: new Map([[MODEL, { slotId: 'm0', pathPrefix: '/m0' }]]),
        pendingMeshTranslations: null,
        pendingElementMoves: null,
        pendingMeshRotations: null,
        mutationViews: new Map([[MODEL, view]]),
        editEnabled: true,
        undoStacks: new Map(),
        redoStacks: new Map(),
        mutationBatchTags: new Map(),
        mutationMeshTranslations: new Map(),
        collabGeometryNotice: null,
      });

      const r1Id = `fuzz-r1-${seed}`;
      const r2Id = `fuzz-r2-${seed}`;
      const doc1 = collab.createCollabDoc();
      doc1.transact(() => {
        collab.createEntity(doc1, WALL_PATH, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
        collab.createGeometry(doc1, 'h-init', { type: 'mesh', source: 'mesh-blob', blobHash: 'h-init' });
        collab.setGeometryRef(doc1, WALL_PATH, { geomIds: ['h-init'] });
      });

      const runScan = (roomId: string, doc: ReturnType<typeof collab.createCollabDoc>, rejoinedExisting: boolean) => {
        const attempt = beginCollabAttempt(roomId);
        const enqueued: string[] = [];
        const keptOfflinePaths = new Set<string>();
        let lastNotice: string | null = null;
        scanInitialOwnerGeometry({
          attempt, doc, geomApi, get: useViewerStore.getState,
          notify: (msg) => { lastNotice = msg; },
          enqueuePath: (p) => { enqueued.push(p); },
          replaceTrackedGeomIds: () => {},
          keptOfflinePaths,
          rejoinedExisting,
        });
        return { attempt, enqueued, keptOfflinePaths, lastNotice: lastNotice as string | null };
      };

      const r1Init = runScan(r1Id, doc1, false);
      snapshotRoomMarksOnLeave(useViewerStore.getState(), r1Id, r1Init.keptOfflinePaths);
      r1Init.attempt.retire();

      let directEditActive = false;
      let historyEditDepth = 0;
      let netMoveX = 0;
      let peerChangedR1 = false;
      let peerHashR1 = 'h-init';
      let screenHash = 'h-init';
      const seq: string[] = [];

      const ownEditActive = () => directEditActive || historyEditDepth > 0 || Math.abs(netMoveX) > 1e-6;

      const steps = 2 + Math.floor(rng() * 5);
      for (let s = 0; s < steps; s++) {
        const op = pick([
          'own-remesh-direct',
          'own-remesh-history',
          'own-rename-only',
          'own-undo-last',
          'own-undo-then-other',
          'own-move',
          'own-move-net-zero',
          'view-exploded-300',
          'view-exploded-700',
          'view-exploded-reset',
          'view-turn-model',
          'view-unturn-model',
          'view-rtc',
          'view-cpu-release',
          'visit-r2-plain',
          'visit-r2-peer',
          'peer-change-r1',
        ] as const);
        seq.push(op);
        const curModel = useViewerStore.getState().models.get(MODEL)!;
        const curGeom = curModel.geometryResult!;
        const curMesh = curGeom.meshes[0];

        if (op === 'own-remesh-direct') {
          const m = makeMesh(3, startCoord, 0.1234567, startOrigin);
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
          directEditActive = true;
          screenHash = 'own-direct';
        } else if (op === 'own-remesh-history') {
          useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [s + 1, 0, 0]);
          const m = makeMesh(3, startCoord, 0.1234567, startOrigin);
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
          historyEditDepth++;
          screenHash = `own-hist-${s}`;
        } else if (op === 'own-rename-only') {
          // Pure rename (Name attribute only, NO shape change!) must never count as a shape edit.
          useViewerStore.getState().setAttribute(MODEL, 45, 'Name', `Renamed-${s}`);
        } else if (op === 'own-undo-last') {
          if (historyEditDepth > 0 && useViewerStore.getState().canUndo(MODEL)) {
            // Only undo if the top undo step is one of our history reshapes (#10), not a rename (#45).
            const stack = useViewerStore.getState().undoStacks.get(MODEL) ?? [];
            if (stack[stack.length - 1]?.entityId === 10) {
              useViewerStore.getState().undo(MODEL);
              const m = makeMesh(1, startCoord, 0.1234567, startOrigin);
              useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
              historyEditDepth--;
              if (!ownEditActive()) screenHash = 'h-init';
            }
          }
        } else if (op === 'own-undo-then-other') {
          const stack = useViewerStore.getState().undoStacks.get(MODEL) ?? [];
          if (historyEditDepth > 0 && stack[stack.length - 1]?.entityId === 10) {
            useViewerStore.getState().undo(MODEL);
            useViewerStore.getState().setPositionalAttribute(MODEL, 10, 0, [s + 10, 0, 0]);
            const m = makeMesh(2, startCoord, 0.1234567, startOrigin);
            useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
            screenHash = `own-other-${s}`;
          }
        } else if (op === 'own-move') {
          const dx = pick([0.002, 0.005, 3]);
          moveElementMesh(useViewerStore.getState(), MODEL, 45, [dx, 0, 0], 'own');
          netMoveX += dx;
        } else if (op === 'own-move-net-zero') {
          moveElementMesh(useViewerStore.getState(), MODEL, 45, [3, 0, 0], 'own');
          moveElementMesh(useViewerStore.getState(), MODEL, 45, [-3, 0, 0], 'own');
        } else if (op === 'view-exploded-300') {
          if (curMesh && curMesh.positions.length > 0) bringToLevel([curMesh], new Map([[45, 300]]));
        } else if (op === 'view-exploded-700') {
          if (curMesh && curMesh.positions.length > 0) bringToLevel([curMesh], new Map([[45, 700]]));
        } else if (op === 'view-exploded-reset') {
          if (curMesh && curMesh.positions.length > 0) bringToLevel([curMesh], new Map([[45, 0]]));
        } else if (op === 'view-turn-model') {
          if (curMesh && curMesh.positions.length > 0) {
            modelRotationBaker.reconcile(new Map([[MODEL, { geometry: curGeom, rotation: { angle: 0.5, pivot: [0, 0, 0] } }]]));
          }
        } else if (op === 'view-unturn-model') {
          if (curMesh && curMesh.positions.length > 0) {
            modelRotationBaker.reconcile(new Map([[MODEL, { geometry: curGeom, rotation: ZERO_ROTATION }]]));
          }
        } else if (op === 'view-rtc') {
          if (curGeom.coordinateInfo.wasmRtcOffset) {
            convergeGeometryOntoRtcAnchor([curGeom], { x: 0, y: 0, z: 0 });
          }
        } else if (op === 'view-cpu-release') {
          if (curMesh && curMesh.positions.length > 0) releaseCpuMeshBuffers([curMesh]);
        } else if (op === 'visit-r2-plain' || op === 'visit-r2-peer') {
          const visitRoomId = `${r2Id}-${s}`;
          const doc2 = collab.createCollabDoc();
          const hR2Seed = ownEditActive() ? 'h-own-r2' : screenHash;
          doc2.transact(() => {
            collab.createEntity(doc2, WALL_PATH, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
            collab.createGeometry(doc2, hR2Seed, { type: 'mesh', source: 'mesh-blob', blobHash: hR2Seed });
            collab.setGeometryRef(doc2, WALL_PATH, { geomIds: [hR2Seed] });
          });
          const r2 = runScan(visitRoomId, doc2, false);
          if (op === 'visit-r2-peer') {
            const peerMeshR2 = makeMesh(4, 0, 2);
            applyOwnerMeshBatches(
              {
                attempt: r2.attempt, doc: doc2, geomApi, placementApi, get: useViewerStore.getState,
                notify: () => {}, reconcile: () => {},
                appliedSignature: new Map(), shapeLeftOut: new Map(), repFreshness: new RepFreshnessTracker(),
                keptOfflinePaths: r2.keptOfflinePaths,
              },
              new Map([[MODEL, new Map([[45, {
                entityPath: WALL_PATH, store, entityId: 45, globalId: 45, meshes: [peerMeshR2],
                expectedHashesKey: 'h-peer-r2', complete: true, seq: 1, localShapeBefore: 0,
              }]])]]),
            );
            directEditActive = false;
            historyEditDepth = 0;
            netMoveX = 0;
            screenHash = 'h-peer-r2';
          }
          snapshotRoomMarksOnLeave(useViewerStore.getState(), visitRoomId, r2.keptOfflinePaths);
          r2.attempt.retire();
        } else if (op === 'peer-change-r1') {
          peerHashR1 = `h-peer-r1-${s}`;
          doc1.transact(() => {
            collab.createGeometry(doc1, peerHashR1, { type: 'mesh', source: 'mesh-blob', blobHash: peerHashR1 });
            collab.setGeometryRef(doc1, WALL_PATH, { geomIds: [peerHashR1] });
          });
          peerChangedR1 = true;
        }
      }

      const res = runScan(r1Id, doc1, true);
      res.attempt.retire();
      const hydrated = res.enqueued.includes(WALL_PATH);
      const conflicted = /changed both here and in the room/i.test(res.lastNotice ?? '');
      const hasNotice = Boolean(res.lastNotice && res.lastNotice.length > 0);
      const ownActive = ownEditActive();

      if (ownActive && hydrated) {
        lostOwnWork++;
        if (failures.length < 5) failures.push(`seed=${seed} LOST_OWN_WORK ops=${seq.join(',')}`);
      } else if (ownActive && !hasNotice) {
        missingUnsyncedNotice++;
        if (failures.length < 5) failures.push(`seed=${seed} MISSING_UNSYNCED_NOTICE ops=${seq.join(',')}`);
      } else if (!ownActive && conflicted) {
        falseConflict++;
        if (failures.length < 5) failures.push(`seed=${seed} FALSE_CONFLICT ops=${seq.join(',')}`);
      } else if (!ownActive && (peerChangedR1 || screenHash !== peerHashR1) && !hydrated) {
        missingPeerShape++;
        if (failures.length < 5) failures.push(`seed=${seed} MISSING_PEER_SHAPE ops=${seq.join(',')}`);
      }
    }

    assert.deepEqual(
      { lostOwnWork, falseConflict, missingPeerShape, missingUnsyncedNotice, failures },
      { lostOwnWork: 0, falseConflict: 0, missingPeerShape: 0, missingUnsyncedNotice: 0, failures: [] },
    );
  });

  it('indexes a bulk Undo stack once across seeded meshes, then refreshes on Undo (#14903)', async () => {
    const { entityUndoSignatures } = await import('./owner-local-edits.js');
    let reads = 0;
    const stack = Array.from({ length: 2000 }, (_, i) => ({
      id: String(i), type: 'CREATE_ENTITY' as const, timestamp: i, modelId: MODEL,
      get entityId() { reads++; return i; },
    }));
    const undoStacks = new Map([[MODEL, stack]]);
    for (let i = 0; i < 500; i++) {
      assert.equal(entityUndoSignatures({ undoStacks }, MODEL, i).nonMove, String(i));
    }
    assert.ok(reads <= 4 * stack.length, 'each mutation is inspected a bounded number of times');
    undoStacks.set(MODEL, stack.slice(0, -1));
    assert.equal(entityUndoSignatures({ undoStacks }, MODEL, 1999).nonMove, '');
  });

  it('keeps unsent offline moves protected after a later live move, including a carried window on a moved wall (#14903)', async () => {
    const blobStore = await collab.createIndexedDbBlobStore();
    const peerHash4 = (await blobStore.put(encodeMesh(makeMesh(4, 0, 8, undefined, 45)))).hash;
    const peerWinHash4 = (await blobStore.put(encodeMesh(makeMesh(4, 0, 9, undefined, 71)))).hash;

    const hostedIfc = MINIMAL_IFC.replace(
      '\nENDSEC;\nEND-ISO-10303-21;',
      [
        '',
        '#14=IFCCARTESIANPOINT((0.,0.,0.));',
        '#15=IFCAXIS2PLACEMENT3D(#14,$,$);',
        '#16=IFCLOCALPLACEMENT(#12,#15);',
        '#17=IFCCARTESIANPOINT((1.,0.,1.));',
        '#18=IFCAXIS2PLACEMENT3D(#17,$,$);',
        '#19=IFCLOCALPLACEMENT(#16,#18);',
        "#70=IFCOPENINGELEMENT('0opening00000000000000',$,'Open',$,$,#16,$,$,.OPENING.);",
        "#71=IFCWINDOW('0window000000000000000',$,'Win',$,$,#19,$,$,$,1.2,1.2);",
        "#72=IFCRELVOIDSELEMENT('0relvoid00000000000000',$,$,$,#45,#70);",
        "#73=IFCRELFILLSELEMENT('0relfill00000000000000',$,$,$,#70,#71);",
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    const WIN_PATH = '/m0/0window000000000000000';
    const failures: string[] = [];

    const setupRoom = async (tag: string) => {
      useViewerStore.getState().stopCollab();
      modelRotationBaker.clear();
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(hostedIfc).buffer, { disableWorkerScan: true });
      const wallMesh = makeMesh(1, 0, 0.1, undefined, 45);
      const winMesh = makeMesh(1, 1, 1.0, undefined, 71);
      const geom = {
        meshes: [wallMesh, winMesh],
        totalTriangles: 2,
        totalVertices: 6,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 3, z: 2 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 3, z: 2 } },
          hasLargeCoordinates: false,
        },
      };
      useViewerStore.setState({
        models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: store, geometryResult: geom, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
        activeModelId: MODEL, ifcDataStore: store, geometryResult: geom,
        mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
        editEnabled: true, undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
        mutationMeshTranslations: new Map(), collabGeometryNotice: null,
      });
      if (tag === 'redo-after-other-wall') useViewerStore.getState().setAttribute(MODEL, 45, 'Name', 'Shared wall');
      const roomId = `r9-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const seedOf = () => ({
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 40));
      const meshOf = (id: number) => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((m) => m.expressId === id);
      const sendLivePeer = (fn: (pd: RoomDoc) => void) => {
        const doc = useViewerStore.getState().collabSession!.doc as RoomDoc;
        const pd = collab.createCollabDoc();
        roomYjs.applyUpdate(pd, roomYjs.encodeStateAsUpdate(doc));
        pd.transact(() => fn(pd));
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(pd));
      };
      const peerAway = async (fn: (pd: RoomDoc) => void) => {
        const ps = await collab.createCollabSession({ roomId, user: { id: `peer-${tag}`, name: 'Peer', color: '#00aa88' }, provider: 'indexeddb' });
        await ps.whenSynced;
        ps.doc.transact(() => fn(ps.doc as RoomDoc));
        await new Promise((r) => setTimeout(r, 50));
        ps.dispose();
      };
      return { roomId, seedOf, meshOf, sendLivePeer, peerAway };
    };

    const peerShape = (doc: RoomDoc) => {
      collab.createGeometry(doc, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
      collab.setGeometryRef(doc, WALL_PATH, { geomIds: [peerHash4] });
    };
    const peerMove = (doc: RoomDoc) => collab.setEntityPlacement(doc, WALL_PATH, { location: [4, 0, 0] });
    const state = useViewerStore.getState;
    for (const mode of ['undo-offline', 'held', 'away-move-shape', 'failed-upload', 'redo-after-other-wall'] as const) {
      const { roomId, seedOf, meshOf, sendLivePeer, peerAway } = await setupRoom(mode);
      const own = makeMesh(3, 0, 5, undefined, 45);
      if (mode === 'held') {
        holdElementMoves();
        try {
          assert.ok(state().translateEntity(MODEL, 45, [2, 0, 0]).ok);
          assert.deepEqual(collab.getEntityPlacement(state().collabSession!.doc, WALL_PATH)?.location, [2, 0, 0]);
        } finally {
          releaseElementMoves(state);
        }
        sendLivePeer(peerShape);
      } else if (mode === 'failed-upload') {
        const attempt = liveCollabAttempt()!;
        const blobs = await attempt.blobStore();
        attempt.setBlobStoreFactory(async () => ({
          ...blobs, get: (hash: string) => blobs.get(hash),
          put: async () => { throw new Error('upload failed'); },
        }));
        state().replaceEntityMeshes(MODEL, new Map([[45, [own]]]), undefined, 'own');
        state().mirrorEntityGeometry(MODEL, 45, [own]);
        await new Promise((r) => setTimeout(r, 60));
        sendLivePeer(peerMove);
        await new Promise((r) => setTimeout(r, 60));
        sendLivePeer((pd) => collab.deleteEntity(pd, WALL_PATH));
      } else {
        state().stopCollab();
        if (mode === 'undo-offline') {
          assert.ok(state().translateEntity(MODEL, 45, [2, 0, 0]).ok);
        } else if (mode === 'redo-after-other-wall') {
          // A different wall indexes C before its mesh arrives. While C is undone,
          // the result for A must not mark C as already shared on wall 45.
          const top = () => state().undoStacks.get(MODEL)!.at(-1)!.id;
          const a = top();
          state().setPositionalAttribute(MODEL, 10, 0, [1, 0, 0]);
          const c = top();
          assert.notEqual(c, a);
          state().replaceEntityMeshes(MODEL, new Map([[60, [makeMesh(1, 0, 2, undefined, 60)]]]), undefined, 'own', c);
          state().undo(MODEL);
          assert.equal(top(), a);
          state().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(1, 0, 1, undefined, 45)]]]), undefined, 'own', a);
          state().redo(MODEL);
          assert.equal(top(), c);
          state().replaceEntityMeshes(MODEL, new Map([[45, [own]]]), undefined, 'own', c);
          await peerAway(peerShape);
        } else {
          state().replaceEntityMeshes(MODEL, new Map([[45, [own]]]), undefined, 'own');
          await peerAway((pd) => { peerMove(pd); peerShape(pd); });
        }
        await state().startCollab({ roomId, role: 'admin', seed: seedOf() });
        if (mode === 'undo-offline') {
          assert.match(state().collabGeometryNotice ?? '', /not shared in the room yet/i);
          state().undo(MODEL);
          sendLivePeer(peerShape);
        }
      }
      await new Promise((r) => setTimeout(r, 150));
      const keep = mode === 'redo-after-other-wall' || mode === 'away-move-shape' || mode === 'failed-upload';
      if (meshOf(45)?.indices.length !== (keep ? 9 : 12) || state().mutationViews.get(MODEL)?.isDeleted(45)) {
        failures.push(mode + ': wrong wall after peer change, indices=' + meshOf(45)?.indices.length);
      }
      if (keep !== /changed both here and in the room/i.test(state().collabGeometryNotice ?? '')) {
        failures.push(mode + ': wrong notice ' + state().collabGeometryNotice);
      }
    }

    // Cases 1–5: offline move (+2 m) -> rejoin -> live move (+1 m or -1 m) -> live delete / away delete / away reshape / plain rejoin.
    for (const mode of ['live-delete', 'away-delete', 'away-reshape', 'plain-rejoin', 'opposite-live-move-away-delete'] as const) {
      const { roomId, seedOf, meshOf, sendLivePeer, peerAway } = await setupRoom(mode);
      useViewerStore.getState().stopCollab();
      assert.equal(useViewerStore.getState().translateEntity(MODEL, 45, [2, 0, 0]).ok, true);
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 50));
      assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /not shared in the room yet/i, `${mode}: initial rejoin noticed unsent move`);

      // Live move sends only +/-1 m; the earlier +2 m offline move is still unsent.
      const liveDx = mode === 'opposite-live-move-away-delete' ? -1 : 1;
      assert.equal(useViewerStore.getState().translateEntity(MODEL, 45, [liveDx, 0, 0]).ok, true);
      assert.deepEqual(collab.getEntityPlacement(useViewerStore.getState().collabSession!.doc, WALL_PATH)?.location, [liveDx, 0, 0]);
      useViewerStore.setState({ collabGeometryNotice: null });

      if (mode === 'live-delete') {
        sendLivePeer((pd) => collab.deleteEntity(pd, WALL_PATH));
        await new Promise((r) => setTimeout(r, 80));
        const view = useViewerStore.getState().mutationViews.get(MODEL)!;
        if (view.isDeleted(45) || !meshOf(45)) failures.push(`${mode}: live delete removed wall despite unsent 2m offline move (deleted=${view.isDeleted(45)}, mesh=${Boolean(meshOf(45))})`);
        if (!/changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
          failures.push(`${mode}: missing live conflict notice (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
        }
      } else {
        useViewerStore.getState().stopCollab();
        if (mode === 'away-delete' || mode === 'opposite-live-move-away-delete') {
          await peerAway((pd) => collab.deleteEntity(pd, WALL_PATH));
        } else if (mode === 'away-reshape') {
          await peerAway((pd) => {
            collab.createGeometry(pd, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
            collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash4] });
          });
        }
        useViewerStore.setState({ collabGeometryNotice: null });
        await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
        await new Promise((r) => setTimeout(r, 120));
        const notice = useViewerStore.getState().collabGeometryNotice ?? '';
        if (mode === 'away-delete' || mode === 'opposite-live-move-away-delete') {
          if (!meshOf(45)) failures.push(`${mode}: wall disappeared on rejoin despite unsent 2m offline move`);
          if (!/changed both here and in the room/i.test(notice)) failures.push(`${mode}: missing conflict notice (${JSON.stringify(notice)})`);
        } else if (mode === 'away-reshape') {
          if (meshOf(45)?.indices.length !== 3) failures.push(`${mode}: peer 4-tri replaced wall despite unsent 2m offline move (${meshOf(45)?.indices.length})`);
          if (!/changed both here and in the room/i.test(notice)) failures.push(`${mode}: missing conflict notice (${JSON.stringify(notice)})`);
        } else {
          if (!/Existing.*not shared in the room yet/i.test(notice)) failures.push(`${mode}: missing "not shared" notice naming Existing on rejoin (${JSON.stringify(notice)})`);
        }
      }
    }

    // Case 6: hosted window has its own unsent offline move (+1.5 m), then host wall moves live (+1 m).
    // Window stays protected against live peer shape/delete while the wall (no offline move) accepts live peer shape.
    {
      const { roomId, seedOf, meshOf, sendLivePeer } = await setupRoom('window-offline-wall-live');
      useViewerStore.getState().stopCollab();
      moveElementMesh(useViewerStore.getState(), MODEL, 71, [0, 1.5, 0], 'own');
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 50));
      assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /Win.*not shared in the room yet/i, 'rejoin noticed window unsent move');

      // Move host wall live (+1 m) — carries window in ledger, sends only +1 m.
      assert.equal(useViewerStore.getState().translateEntity(MODEL, 45, [1, 0, 0]).ok, true);
      useViewerStore.setState({ collabGeometryNotice: null });

      // Peer reshapes window live -> window MUST stay protected (1-tri kept), conflict notice shown.
      sendLivePeer((pd) => {
        collab.createGeometry(pd, peerWinHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerWinHash4 });
        collab.setGeometryRef(pd, WIN_PATH, { geomIds: [peerWinHash4] });
      });
      await new Promise((r) => setTimeout(r, 120));
      if (meshOf(71)?.indices.length !== 3) failures.push(`window-offline-wall-live: peer 4-tri overwrote window despite unsent offline move (${meshOf(71)?.indices.length})`);
      if (!/Win.*changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
        failures.push(`window-offline-wall-live: missing window conflict notice (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
      }

      // Peer reshapes wall live -> wall had NO offline move, so wall DOES take peer's 4-tri!
      useViewerStore.setState({ collabGeometryNotice: null });
      sendLivePeer((pd) => {
        collab.createGeometry(pd, peerHash4, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash4 });
        collab.setGeometryRef(pd, WALL_PATH, { geomIds: [peerHash4] });
      });
      const deadline = Date.now() + 300;
      while (Date.now() < deadline && meshOf(45)?.indices.length !== 12) await new Promise((r) => setTimeout(r, 15));
      if (meshOf(45)?.indices.length !== 12) failures.push(`window-offline-wall-live: host wall blocked peer 4-tri after sent live move (${meshOf(45)?.indices.length})`);

      // Leave + rejoin after host wall's live move: window's unsent offline move MUST still be protected across disconnect!
      useViewerStore.getState().stopCollab();
      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 100));
      if (!/Win.*changed both here and in the room/i.test(useViewerStore.getState().collabGeometryNotice ?? '')) {
        failures.push(`window-offline-wall-live: lost window conflict notice after leave+rejoin (${JSON.stringify(useViewerStore.getState().collabGeometryNotice)})`);
      }
      if (meshOf(71)?.indices.length !== 3) {
        failures.push(`window-offline-wall-live: window overwritten on rejoin after host wall live move (${meshOf(71)?.indices.length})`);
      }
    }

    assert.deepEqual(failures, [], `offline-move + live-move failures:\n${failures.join('\n')}`);
  });
});
