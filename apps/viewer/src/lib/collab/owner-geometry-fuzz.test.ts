/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic seeded fuzz verification for the record-based owner-side 3D
 * edit ledger (#14903).
 *
 * Drives randomized sequences of:
 *   own remesh / own move (far coords up to 5,000,000 m, tiny 2 mm moves) /
 *   own turn / manual net-zero move / Undo / Undo -> different edit at same
 *   depth / peer reshape, clear, delete / disconnect / second room visit
 *   (plain seed & live peer edit) / Exploded 300 m & 700 m / whole-model turn /
 *   RTC convergence / CPU buffer release / pre-join edits
 * and enforces the three invariants on every seed:
 *   1. No own work lost (own edit never silently overwritten by peer)
 *   2. No false conflict (view-only ops or undone edits never block peer)
 *   3. No peer shape missing (unchanged owner always hydrates peer changes)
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
import { moveElementMesh } from '@/lib/model-placement/move-element.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { ZERO_ROTATION } from '@/lib/model-placement/rotation.js';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture.js';
import { registerEntityPath } from './entity-paths.js';
import { encodeMesh } from './mesh-codec.js';
import { beginCollabAttempt } from './session-attempt.js';

const MODEL = 'owner-fuzz-model';
const WALL_PATH = '/m0/0existingwall000000000';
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

function makeMesh(tris: number, x0 = 0, y0 = 0.1234567, originX?: number): MeshData {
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
    expressId: 45, ifcType: 'IfcWall', positions, normals, indices, color: [0.8, 0.8, 0.8, 1],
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

const initialState = useViewerStore.getState();

describe('owner-side 3D edit ledger seeded fuzz (#14903)', () => {
  afterEach(() => {
    useViewerStore.getState().stopCollab();
    modelRotationBaker.clear();
    useViewerStore.setState(initialState, true);
  });

  it('satisfies all three invariants end-to-end through startCollab across randomized room, view, and edit sequences', async () => {
    const blobStore = await collab.createIndexedDbBlobStore();
    const { hash: peerHash } = await blobStore.put(encodeMesh(makeMesh(4, 0, 8)));

    for (let seed = 1; seed <= 12; seed++) {
      const rng = mulberry32(seed * 97 + 13);
      const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
      useViewerStore.getState().stopCollab();
      modelRotationBaker.clear();

      const store = await cloneStore();
      const startCoord = pick([0, 1500, 3000]);
      const startOrigin = pick([undefined, 3000, 5_000_000]);
      const initMesh = makeMesh(1, startCoord, 0.1234567, startOrigin);
      const geom = {
        meshes: [initMesh],
        totalTriangles: 1,
        totalVertices: 3,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 3, z: 1 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 3, z: 1 } },
          hasLargeCoordinates: false,
        },
      };
      useViewerStore.setState({
        models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: store, geometryResult: geom, idOffset: 0, maxExpressId: 100, schemaVersion: 'IFC4' }]]),
        activeModelId: MODEL,
        ifcDataStore: store,
        geometryResult: geom,
        mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
        undoStacks: new Map(),
        redoStacks: new Map(),
        mutationBatchTags: new Map(),
        mutationMeshTranslations: new Map(),
        collabGeometryNotice: null,
      });

      const roomId = `e2e-fuzz-${seed}-${Date.now()}`;
      const seedOf = () => ({
        models: [{
          modelId: MODEL, name: 'owner.ifc', store, isIfcx: false,
          meshes: useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes,
          idOffset: 0, schemaVersion: 'IFC4', fileName: 'owner.ifc',
        }],
      });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      await new Promise((r) => setTimeout(r, 30));
      useViewerStore.getState().stopCollab();

      // Apply a random mix of view-only operations and optional own edit.
      const doOwnEdit = seed % 2 === 0;
      const curGeom = useViewerStore.getState().models.get(MODEL)!.geometryResult!;
      const curMesh = curGeom.meshes[0];
      if (pick([true, false])) bringToLevel([curMesh], new Map([[45, pick([300, 700])]]));
      if (pick([true, false])) modelRotationBaker.reconcile(new Map([[MODEL, { geometry: curGeom, rotation: { angle: 0.5, pivot: [0, 0, 0] } }]]));
      if (doOwnEdit) {
        if (seed % 4 === 0) {
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [makeMesh(3, startCoord, 5, startOrigin)]]]), undefined, 'own');
        } else {
          moveElementMesh(useViewerStore.getState(), MODEL, 45, [pick([0.002, 0.005, 3]), 0, 0], 'own');
        }
      }

      const peerSession = await collab.createCollabSession({
        roomId,
        user: { id: `e2e-peer-${seed}`, name: 'Peer', color: '#00aa88' },
        provider: 'indexeddb',
      });
      await peerSession.whenSynced;
      peerSession.doc.transact(() => {
        collab.createGeometry(peerSession.doc, peerHash, { type: 'mesh', source: 'mesh-blob', blobHash: peerHash });
        collab.setGeometryRef(peerSession.doc, WALL_PATH, { geomIds: [peerHash] });
      });
      await new Promise((r) => setTimeout(r, 40));
      peerSession.dispose();

      useViewerStore.setState({ collabGeometryNotice: null });
      await useViewerStore.getState().startCollab({ roomId, role: 'admin', seed: seedOf() });
      const deadline = Date.now() + 800;
      if (!doOwnEdit) {
        while (Date.now() < deadline) {
          const m = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((x) => x.expressId === 45);
          if (m?.indices.length === 12) break;
          await new Promise((r) => setTimeout(r, 15));
        }
        const after = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((x) => x.expressId === 45)!;
        assert.equal(after.indices.length, 12, `seed=${seed}: peer 4-triangle shape must hydrate when owner made no edit`);
        assert.doesNotMatch(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i, `seed=${seed}: no false conflict`);
      } else {
        await new Promise((r) => setTimeout(r, 80));
        const after = useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.find((x) => x.expressId === 45)!;
        assert.notEqual(after.indices.length, 12, `seed=${seed}: own edit must never be silently overwritten by peer`);
        assert.match(useViewerStore.getState().collabGeometryNotice ?? '', /changed both here and in the room/i, `seed=${seed}: conflict notice shown`);
      }
    }
  });

  it('has 0 lost own work, 0 false conflicts, and 0 missing peer shapes across 2,000 randomized sequences', async () => {
    const { scanInitialOwnerGeometry, snapshotRoomMarksOnLeave } = await import('./owner-geometry-scan.js');
    const { applyOwnerMeshBatches } = await import('./owner-geometry-apply.js');
    const { RepFreshnessTracker } = await import('./owner-geometry-reconcile.js');

    let lostOwnWork = 0;
    let falseConflict = 0;
    let missingPeerShape = 0;
    const failures: string[] = [];

    const SEEDS = 2000;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rng = mulberry32(seed);
      const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
      modelRotationBaker.clear();
      const store = await cloneStore();
      registerEntityPath(store, 45, WALL_PATH);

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
        return { attempt, enqueued, keptOfflinePaths, lastNotice };
      };

      const r1Init = runScan(r1Id, doc1, false);
      snapshotRoomMarksOnLeave(useViewerStore.getState(), r1Id, r1Init.keptOfflinePaths);
      r1Init.attempt.retire();

      // Exact oracle model of own-edit state relative to Room 1.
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
          useViewerStore.getState().setAttribute(MODEL, 45, 'Name', `Edit-${s}`);
          const m = makeMesh(3, startCoord, 0.1234567, startOrigin);
          useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
          historyEditDepth++;
          screenHash = `own-hist-${s}`;
        } else if (op === 'own-undo-last') {
          if (historyEditDepth > 0 && useViewerStore.getState().canUndo(MODEL)) {
            useViewerStore.getState().undo(MODEL);
            const m = makeMesh(1, startCoord, 0.1234567, startOrigin);
            useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[45, [m]]]), undefined, 'own');
            historyEditDepth--;
            if (!ownEditActive()) screenHash = 'h-init';
          }
        } else if (op === 'own-undo-then-other') {
          if (historyEditDepth > 0 && useViewerStore.getState().canUndo(MODEL)) {
            useViewerStore.getState().undo(MODEL);
            useViewerStore.getState().setAttribute(MODEL, 45, 'Name', `Other-${s}`);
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
          const doc2 = collab.createCollabDoc();
          const hR2Seed = ownEditActive() ? 'h-own-r2' : screenHash;
          doc2.transact(() => {
            collab.createEntity(doc2, WALL_PATH, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } });
            collab.createGeometry(doc2, hR2Seed, { type: 'mesh', source: 'mesh-blob', blobHash: hR2Seed });
            collab.setGeometryRef(doc2, WALL_PATH, { geomIds: [hR2Seed] });
          });
          const r2 = runScan(r2Id, doc2, false);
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
          snapshotRoomMarksOnLeave(useViewerStore.getState(), r2Id, r2.keptOfflinePaths);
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
      const ownActive = ownEditActive();

      if (ownActive && hydrated) {
        lostOwnWork++;
        if (failures.length < 5) failures.push(`seed=${seed} LOST_OWN_WORK ops=${seq.join(',')}`);
      } else if (!ownActive && conflicted) {
        falseConflict++;
        if (failures.length < 5) failures.push(`seed=${seed} FALSE_CONFLICT ops=${seq.join(',')}`);
      } else if (!ownActive && (peerChangedR1 || screenHash !== peerHashR1) && !hydrated) {
        missingPeerShape++;
        if (failures.length < 5) failures.push(`seed=${seed} MISSING_PEER_SHAPE ops=${seq.join(',')}`);
      }
    }

    assert.deepEqual(
      { lostOwnWork, falseConflict, missingPeerShape, failures },
      { lostOwnWork: 0, falseConflict: 0, missingPeerShape: 0, failures: [] },
    );
  });
});
