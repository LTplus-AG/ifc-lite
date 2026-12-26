/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edge-case, 3D-remesh, sticky-unknown, live-ordering, recovery, reconnect,
 * and fixed-seed randomized multi-peer tests for shared-room placement move
 * order (#14913 Part (a)).
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import '@/lib/placement-edit.boot';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { after, afterEach, describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { applyCollabRotateEntity, applyCollabTranslateEntity, applyMirroredPlacementEdit } from '@/store/slices/collabSlice.mirrors';
import { reconcilePlacement, takeEarlierPlacements } from '@/store/slices/collabSlice.placement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { decodeMesh } from '@/lib/collab/mesh-codec';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { placementPoints } from '@/lib/collab/placement-point';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { roomDrawingSymbolic } from '@/lib/collab/room-drawing-symbolic.js';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { installInProcessOverlayWorker } from '@/test/overlay-worker-shim.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { sourceWatermark } from '@/utils/source-watermark';
import type { FederatedModel } from '@/store/types';

type Vec3 = [number, number, number];

const MODEL_ID = 'move-order-edge';
const STOREY = 40;
const WALL = 50;
const WINDOW = 70;
const COLUMN = 80;
const WALL_GUID = '0000000000000000000050';
const WINDOW_GUID = '0000000000000000000070';
const STOREY_GUID = '0000000000000000000040';
const COLUMN_GUID = '0000000000000000000080';

const upstreamFetch = globalThis.fetch;
const upstreamInstantiateStreaming = WebAssembly.instantiateStreaming;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const href = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
  if (href.startsWith('file:')) {
    const bytes = await readFile(fileURLToPath(href));
    return new Response(bytes, { headers: { 'content-type': 'application/wasm' } });
  }
  return upstreamFetch(input, init);
}) as typeof globalThis.fetch;
Reflect.deleteProperty(WebAssembly, 'instantiateStreaming');

const overlayShim = installInProcessOverlayWorker();
after(() => {
  overlayShim.restore();
  globalThis.fetch = upstreamFetch;
  WebAssembly.instantiateStreaming = upstreamInstantiateStreaming;
});
afterEach(() => {
  const s = useViewerStore.getState();
  s.stopCollab();
  s.clearPendingMeshTranslations();
  s.clearPendingMeshRotations();
});

function makeFixture({ sharedWallPlacement = false }: { sharedWallPlacement?: boolean } = {}): string {
  const extraWall = sharedWallPlacement
    ? "#59=IFCWALL('0000000000000000000059',$,'Wall2',$,$,#51,#55,$);\n"
    : '';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('move-order-edge.ifc','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10,#15),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#16,$);
#16=IFCAXIS2PLACEMENT2D(#17,$);
#17=IFCCARTESIANPOINT((0.,0.));
#18=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Plan',*,*,*,*,#15,$,.PLAN_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCSITE('0000000000000000000030',$,'Site',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);
#31=IFCLOCALPLACEMENT($,#32);
#32=IFCAXIS2PLACEMENT3D(#33,$,$);
#33=IFCCARTESIANPOINT((0.,0.,0.));
#35=IFCBUILDING('0000000000000000000035',$,'B',$,$,#36,$,$,.ELEMENT.,$,$,$);
#36=IFCLOCALPLACEMENT(#31,#37);
#37=IFCAXIS2PLACEMENT3D(#38,$,$);
#38=IFCCARTESIANPOINT((0.,0.,0.));
#40=IFCBUILDINGSTOREY('${STOREY_GUID}',$,'GF',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT(#36,#42);
#42=IFCAXIS2PLACEMENT3D(#43,#44,#45);
#43=IFCCARTESIANPOINT((1.,2.,0.));
#44=IFCDIRECTION((0.,0.,1.));
#45=IFCDIRECTION((1.,0.,0.));
#46=IFCRELAGGREGATES('0000000000000000000046',$,$,$,#1,(#30));
#47=IFCRELAGGREGATES('0000000000000000000047',$,$,$,#30,(#35));
#48=IFCRELAGGREGATES('0000000000000000000048',$,$,$,#35,(#40));

#50=IFCWALL('${WALL_GUID}',$,'Wall1',$,$,#51,#55,$);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#58);
#53=IFCCARTESIANPOINT((2.,1.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#58=IFCDIRECTION((1.,0.,0.));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56,#580));
#56=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#57));
#57=IFCEXTRUDEDAREASOLID(#571,#11,#54,3.);
#571=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);
#580=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#581));
#581=IFCPOLYLINE((#582,#583));
#582=IFCCARTESIANPOINT((0.,0.));
#583=IFCCARTESIANPOINT((4.,0.));
${extraWall}
#60=IFCOPENINGELEMENT('0000000000000000000060',$,'Open1',$,$,#61,$,$);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,#64,#65);
#63=IFCCARTESIANPOINT((2.,0.,0.9));
#64=IFCDIRECTION((0.,0.,1.));
#65=IFCDIRECTION((1.,0.,0.));
#66=IFCRELVOIDSELEMENT('0000000000000000000066',$,$,$,#50,#60);

#70=IFCWINDOW('${WINDOW_GUID}',$,'Win1',$,$,#71,#75,$,1.2,1.,.WINDOW.,.SINGLE_PANEL.,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,#74,#79);
#73=IFCCARTESIANPOINT((0.,0.,0.));
#74=IFCDIRECTION((0.,0.,1.));
#79=IFCDIRECTION((1.,0.,0.));
#75=IFCPRODUCTDEFINITIONSHAPE($,$,(#76,#78));
#76=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#77));
#77=IFCEXTRUDEDAREASOLID(#771,#11,#74,1.2);
#771=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,0.1);
#78=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#781));
#781=IFCPOLYLINE((#782,#783));
#782=IFCCARTESIANPOINT((0.,0.));
#783=IFCCARTESIANPOINT((1.,0.));
#700=IFCRELFILLSELEMENT('0000000000000000000700',$,$,$,#60,#70);

#80=IFCCOLUMN('${COLUMN_GUID}',$,'Col1',$,$,#81,#85,$);
#81=IFCLOCALPLACEMENT(#41,#82);
#82=IFCAXIS2PLACEMENT3D(#83,#84,#89);
#83=IFCCARTESIANPOINT((5.,0.,0.));
#84=IFCDIRECTION((0.,0.,1.));
#89=IFCDIRECTION((1.,0.,0.));
#85=IFCPRODUCTDEFINITIONSHAPE($,$,(#86,#88));
#86=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#87));
#87=IFCEXTRUDEDAREASOLID(#871,#11,#84,3.);
#871=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.4,0.4);
#88=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#881));
#881=IFCPOLYLINE((#882,#883));
#882=IFCCARTESIANPOINT((0.,0.));
#883=IFCCARTESIANPOINT((0.4,0.));

#90=IFCANNOTATION('0000000000000000000090',$,'Note',$,$,#91,$);
#91=IFCLOCALPLACEMENT(#41,#11);
#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(#50,#70,#80,#90),#40);
ENDSEC;
END-ISO-10303-21;
`;
}

function fakeMesh(expressId: number, x: number, y: number, z: number) {
  return {
    expressId,
    ifcType: expressId === WALL ? 'IfcWall' : expressId === WINDOW ? 'IfcWindow' : 'IfcColumn',
    positions: new Float32Array([x, y, z, x + 0.5, y, z, x, y + 0.5, z]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
  };
}

async function stepWorldPose(stepText: string, guid: string): Promise<{ origin: Vec3; xDir: Vec3 }> {
  const bytes = new TextEncoder().encode(stepText);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const extractor = new EntityExtractor(store.source);
  const read = (id: number) => {
    const ref = store.entityIndex.byId.get(id);
    return ref ? extractor.extractEntity(ref) : null;
  };
  const asId = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  const asVec = (id: number | null, fallback: Vec3): Vec3 => {
    if (id === null) return fallback;
    const nums = read(id)?.attributes?.[0];
    if (!Array.isArray(nums) || nums.length < 2) return fallback;
    return [Number(nums[0]) || 0, Number(nums[1]) || 0, Number(nums[2]) || 0];
  };
  let targetId: number | null = null;
  for (let i = 0; i < store.entities.count; i++) {
    const id = store.entities.expressId[i]!;
    if (store.entities.getGlobalId(id) === guid) { targetId = id; break; }
  }
  assert.ok(targetId !== null, `Entity ${guid} not found`);
  const chain: number[] = [];
  let pid = asId(read(targetId)?.attributes?.[5]);
  while (pid !== null && chain.length < 32) {
    chain.push(pid);
    pid = asId(read(pid)?.attributes?.[0]);
  }
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  let curO: Vec3 = [0, 0, 0], curX: Vec3 = [1, 0, 0], curY: Vec3 = [0, 1, 0], curZ: Vec3 = [0, 0, 1];
  for (let i = chain.length - 1; i >= 0; i--) {
    const rel = read(chain[i]!);
    const axis3 = read(asId(rel?.attributes?.[1])!);
    const loc = asVec(asId(axis3?.attributes?.[0]), [0, 0, 0]);
    const z = norm(asVec(asId(axis3?.attributes?.[1]), [0, 0, 1]));
    const refX = asVec(asId(axis3?.attributes?.[2]), [1, 0, 0]);
    const dot = refX[0] * z[0] + refX[1] * z[1] + refX[2] * z[2];
    const x = norm([refX[0] - dot * z[0], refX[1] - dot * z[1], refX[2] - dot * z[2]]);
    const y = cross(z, x);
    const xfPt = (p: Vec3): Vec3 => [
      curO[0] + curX[0] * p[0] + curY[0] * p[1] + curZ[0] * p[2],
      curO[1] + curX[1] * p[0] + curY[1] * p[1] + curZ[1] * p[2],
      curO[2] + curX[2] * p[0] + curY[2] * p[1] + curZ[2] * p[2],
    ];
    const xfDir = (d: Vec3): Vec3 => [
      curX[0] * d[0] + curY[0] * d[1] + curZ[0] * d[2],
      curX[1] * d[0] + curY[1] * d[1] + curZ[1] * d[2],
      curX[2] * d[0] + curY[2] * d[1] + curZ[2] * d[2],
    ];
    const nextO = xfPt(loc), nextX = xfDir(x), nextY = xfDir(y), nextZ = xfDir(z);
    curO = nextO; curX = nextX; curY = nextY; curZ = nextZ;
  }
  return { origin: curO, xDir: curX };
}

async function ownerStepText(): Promise<string> {
  const s = useViewerStore.getState();
  const m = s.models.get(MODEL_ID)!;
  const { content } = await exportModelStep({
    modelId: MODEL_ID,
    dataStore: m.ifcDataStore!,
    mutationView: s.mutationViews.get(MODEL_ID),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
    scheduleState: null,
  });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

async function inspectJoiner(doc: RoomDoc, blobs: collab.BlobStore, sourceId = WINDOW) {
  const guest = joiner(doc, blobs as unknown as collab.MemoryBlobStore, `edge-joiner-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const gModel = guest.store.state().models.values().next().value!;
    const source = roomSymbolicSource(gModel.ifcDataStore!)!;
    const live = source.current ? source.current() : source;
    const sym = await roomDrawingSymbolic(gModel.ifcDataStore!, { mode: 'explicit', key: '0,0,0', frame: { x: 0, y: 0, z: 0, needsShift: false } });
    const roomId = live!.ownerIds.get(sourceId)!;
    const owned = sym.lines.filter((l) => l.entityId === roomId);
    const first = owned[0]!.line;
    const planStart: [number, number] = [first.start.x, -first.start.y];
    const planEnd: [number, number] = [first.end.x, -first.end.y];
    const { content, stats } = await exportModelStep({
      modelId: gModel.id,
      dataStore: gModel.ifcDataStore!,
      scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
    });
    const stepText = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const omittedWarnings = stats.warnings.filter((line) => line.includes('old place'));
    return { planStart, planEnd, stepText, omittedWarnings, gModel };
  } finally {
    guest.reconstructor.teardown();
  }
}

function nearVec(actual: readonly number[], expected: readonly number[], label: string, tol = 1e-4): void {
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Math.abs(actual[i]! - expected[i]!) <= tol,
      `${label}[${i}]: got ${actual[i]}, expected ${expected[i]} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})`,
    );
  }
}

async function startOwnerRoom(opts: { sharedWallPlacement?: boolean } = {}) {
  const bytes = new TextEncoder().encode(makeFixture(opts));
  const store: IfcDataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const meshes = [fakeMesh(WALL, 3, 0, -3), fakeMesh(WINDOW, 5, 0.9, -3), fakeMesh(COLUMN, 6, 0, -2)];
  const geometry = {
    meshes,
    totalTriangles: 3,
    totalVertices: 9,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
      hasLargeCoordinates: false,
      wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false },
    },
  };
  const fed = {
    ...fixtureModel(MODEL_ID),
    name: 'move-order-edge.ifc',
    ifcDataStore: store,
    geometryResult: geometry,
    maxExpressId: sourceWatermark(store),
    fileSize: bytes.byteLength,
  } as unknown as FederatedModel;
  useViewerStore.setState({
    ...fixtureModels(fed),
    editEnabled: true,
    geometryResult: geometry as never,
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map([[MODEL_ID, new MutablePropertyView(store.properties || null, MODEL_ID)]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    pendingMeshRemovals: null,
    pendingMeshEdits: null,
  });
  await useViewerStore.getState().startCollab({
    roomId: `edge-${crypto.randomUUID()}`,
    role: 'admin',
    seed: { models: [{ modelId: MODEL_ID, name: 'move-order-edge.ifc', store, isIfcx: false, meshes, idOffset: 0, schemaVersion: 'IFC4' }] },
  });
  const attempt = liveCollabAttempt()!;
  const doc = attempt.session!.doc as RoomDoc;
  const blobs = await attempt.blobStore();
  const seed = await prepareShareSeed(useViewerStore.getState().models, useViewerStore.getState().mutationViews, MODEL_ID, 'all');
  const slot = collab.modelSlotRef('m0');
  const shadowDoc = collab.createCollabDoc();
  await ownerShare(shadowDoc, blobs as unknown as collab.MemoryBlobStore, seed.models, new Map([[MODEL_ID, slot]]), (id) => placementPoints(useViewerStore.getState(), id));
  const shadowSlot = shadowDoc.getMap('models').get('m0') as Record<string, unknown> | undefined;
  if (shadowSlot?.stepSourceBlobHash) {
    const slots = doc.getMap('models');
    const cur = slots.get('m0') as Record<string, unknown>;
    slots.set('m0', { ...cur, stepSourceBlobHash: shadowSlot.stepSourceBlobHash, stepSourceFormat: shadowSlot.stepSourceFormat });
  }
  return { doc, blobs, store, attempt, pathOf: (id: number) => pathForEntity(store, id)! };
}

function peerTranslate(peerDoc: RoomDoc, peerStore: IfcDataStore, entityId: number, deltaIfc: Vec3): void {
  const apis = collabAttemptApis(collab);
  assert.equal(
    applyCollabTranslateEntity({
      session: { doc: peerDoc, transact: (fn: () => void) => peerDoc.transact(fn) } as never,
      store: peerStore,
      apis,
      rt: {
        mirrorPlacement: (docApi: typeof apis.doc, _s: unknown, st: IfcDataStore, id: number, next: collab.LocalPlacement) => {
          const path = pathForEntity(st, id);
          if (!path || !docApi.hasEntity(peerDoc, path)) return false;
          apis.placement.setEntityPlacement(peerDoc, path, next);
          return true;
        },
      } as never,
      entityId,
      deltaIfc,
      reconcile: () => {},
    }),
    true,
  );
}

function peerRotate(peerDoc: RoomDoc, peerStore: IfcDataStore, entityId: number, deltaYaw: number): void {
  const apis = collabAttemptApis(collab);
  assert.equal(
    applyCollabRotateEntity({
      session: { doc: peerDoc, transact: (fn: () => void) => peerDoc.transact(fn) } as never,
      store: peerStore,
      apis,
      rt: {
        mirrorPlacement: (docApi: typeof apis.doc, _s: unknown, st: IfcDataStore, id: number, next: collab.LocalPlacement) => {
          const path = pathForEntity(st, id);
          if (!path || !docApi.hasEntity(peerDoc, path)) return false;
          apis.placement.setEntityPlacement(peerDoc, path, next);
          return true;
        },
      } as never,
      entityId,
      deltaYaw,
      reconcile: () => {},
    }),
    true,
  );
}

/** Read raw `meta.placementMoveFrame` without calling new package exports directly. */
function rawMoveFrame(doc: RoomDoc, path: string): { framedMove?: Vec3 | null; carrierYaw?: number } | undefined {
  const meta = collab.getEntity(doc, path)?.get('meta') as { get(k: string): unknown } | undefined;
  return meta?.get('placementMoveFrame') as { framedMove?: Vec3 | null; carrierYaw?: number } | undefined;
}

/** Upload owner's remeshed window mesh through real `mirrorEntityGeometry` and decode the uploaded blob. */
async function uploadOwnerRemesh(doc: RoomDoc, blobs: { get(hash: string): Promise<Uint8Array | null> }, path: string, xIfc: number, yIfc: number): Promise<{ baseX: number; baseZ: number }> {
  const beforeSize = doc.getMap('geometry').size;
  useViewerStore.getState().mirrorEntityGeometry(MODEL_ID, WINDOW, [fakeMesh(WINDOW, xIfc, 0.9, -yIfc)]);
  for (let i = 0; i < 60; i++) {
    if (doc.getMap('geometry').size !== beforeSize) {
      const latest = collab.getGeometryRef(doc, path)?.geomIds.at(-1);
      const rec = latest ? collab.getGeometry(doc, latest) : null;
      const hash = rec?.get('blobHash') as string | undefined;
      const raw = hash ? await blobs.get(hash) : null;
      if (raw) {
        const decoded = decodeMesh(raw);
        const [ox, , oz] = decoded.origin ?? [0, 0, 0];
        return { baseX: decoded.positions[0]! + ox, baseZ: decoded.positions[2]! + oz };
      }
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out waiting for mirrorEntityGeometry upload');
}

describe('shared-room move/turn edge cases, 3D remesh, sticky unknown, live order, and fuzz (#14913 Part a)', () => {
  it('L3-1: live events delivering window before wall (and shared-placement parent refusal + undo recovery) stay order-independent', async () => {
    // Part A: normal wall, live reconcile receives window BEFORE wall while peerDoc already holds both
    const { doc, store, attempt, pathOf } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, store, WALL, Math.PI / 2);

    const winP = collab.getEntityPlacement(peerDoc, pathOf(WINDOW))!;
    const wallP = collab.getEntityPlacement(peerDoc, pathOf(WALL))!;
    reconcilePlacement(attempt, () => useViewerStore.getState(), useViewerStore.setState, MODEL_ID, store, peerDoc, WINDOW, winP);
    reconcilePlacement(attempt, () => useViewerStore.getState(), useViewerStore.setState, MODEL_ID, store, peerDoc, WALL, wallP);

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [3, 6], 'window-before-wall live event');
    useViewerStore.getState().stopCollab();

    // Part B: shared-placement wall + window in ONE live applyUpdate -> parents-first rejects both; undoing wall turn recovers window automatically!
    const shared = await startOwnerRoom({ sharedWallPlacement: true });
    const sharedPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(sharedPeer, roomYjs.encodeStateAsUpdate(shared.doc));
    // Write window first, then wall turn, then apply in ONE Yjs update to live owner observer.
    peerTranslate(sharedPeer, shared.store, WINDOW, [1, 0, 0]);
    peerRotate(sharedPeer, shared.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(shared.doc, roomYjs.encodeStateAsUpdate(sharedPeer));

    // Both wall (shared placement) and window (omitted turned ancestor) must be in placementLeftOut, window stays at (5, 3).
    assert.ok(shared.attempt.placementLeftOut.has(WALL), 'shared wall must enter placementLeftOut');
    assert.ok(shared.attempt.placementLeftOut.has(WINDOW), 'child of omitted turned wall must enter placementLeftOut');
    const refusedPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([refusedPose.origin[0], refusedPose.origin[1]], [5, 3], 'window stays at share-time while wall refused');

    // Undo the wall turn in the room -> wall leaves placementLeftOut -> window is retried automatically and lands at (6, 3)!
    peerRotate(sharedPeer, shared.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(shared.doc, roomYjs.encodeStateAsUpdate(sharedPeer));
    assert.equal(shared.attempt.placementLeftOut.has(WALL), false, 'wall leaves placementLeftOut after undo');
    assert.equal(shared.attempt.placementLeftOut.has(WINDOW), false, 'window retried and leaves placementLeftOut');
    const recoveredPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([recoveredPose.origin[0], recoveredPose.origin[1]], [6, 3], 'window written automatically after parent leaves placementLeftOut');
  });

  it('L3-2: peer moves M, owner turns wall +90°, peer moves back by -R·M -> all three land at (3, 5)', async () => {
    const { doc, blobs, store } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peerDoc, store, WINDOW, [0, -1, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [3, 5], 'owner STEP after -R·M');
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    nearVec(joined.planStart, [3, 5], 'guest 2D after -R·M');
    const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
    nearVec([joinerPose.origin[0], joinerPose.origin[1]], [3, 5], 'joiner STEP after -R·M');
  });

  it('L3-3 & design #1: move, turn wall, move, turn wall again (real mirrorEntityGeometry remesh) -> peer 3D matches owner STEP with zero jump', async () => {
    const { doc, blobs, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    // 1. Move window M=(1,0), turn wall +90° -> owner STEP at (3, 6)
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const pose1 = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([pose1.origin[0], pose1.origin[1]], [3, 6], 'after turn 1');

    // Upload remesh at (3, 6) via real mirrorEntityGeometry
    const blob1 = await uploadOwnerRemesh(doc, blobs, pathOf(WINDOW), pose1.origin[0], pose1.origin[1]);
    // 2. Follow-up tiny move d = +0.01 m along world +X (local [0, -0.01, 0]) -> peer 3D must be (3.01, 6), NOT (2.01, 7)
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [0, -0.01, 0]).ok);
    const loc1 = collab.getEntityPlacement(doc, pathOf(WINDOW))!.location;
    nearVec([blob1.baseX + loc1[0], -(blob1.baseZ - loc1[1])], [3.01, 6], 'peer 3D after 1 cm move');

    // 3. Move another +0.99 m world +X -> (4, 6), then turn wall +90° AGAIN -> remesh at new pose!
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [0, -0.99, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const pose2 = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    // Wall now at 180°; local (3, -1) -> (3 - 3, 3 + 1) = (0, 4)
    nearVec([pose2.origin[0], pose2.origin[1]], [0, 4], 'after second wall turn');

    // Upload second remesh via real mirrorEntityGeometry: must strip PLAIN sum M+d = [2, 0], NOT framed R·M+d!
    const blob2 = await uploadOwnerRemesh(doc, blobs, pathOf(WINDOW), pose2.origin[0], pose2.origin[1]);
    const loc2 = collab.getEntityPlacement(doc, pathOf(WINDOW))!.location;
    nearVec([blob2.baseX + loc2[0], -(blob2.baseZ - loc2[1])], [0, 4], 'peer 3D right after second remesh');

    // And a further move d2 = +0.5 m world +X (local [-0.5, 0, 0] at 180°) keeps 3D === STEP === 2D!
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [-0.5, 0, 0]).ok);
    const pose3 = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    const loc3 = collab.getEntityPlacement(doc, pathOf(WINDOW))!.location;
    nearVec([blob2.baseX + loc3[0], -(blob2.baseZ - loc3[1])], [pose3.origin[0], pose3.origin[1]], 'peer 3D after move following second remesh');
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    nearVec(joined.planStart, [pose3.origin[0], pose3.origin[1]], 'guest 2D after second remesh');
    nearVec((await stepWorldPose(joined.stepText, WINDOW_GUID)).origin, pose3.origin, 'joiner STEP after second remesh');
  });

  it('L3-4: guest setEntityPosition([0,0,0]) after M and wall turn stores [0,0,0] and agrees across STEP, 2D, and joiner STEP', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);

    const cur = collab.getEntityPlacement(doc, pathOf(WINDOW))!;
    const delta: Vec3 = [-cur.location[0], -cur.location[1], -cur.location[2]];
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peerDoc, store, WINDOW, delta);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    nearVec(collab.getEntityPlacement(doc, pathOf(WINDOW))!.location, [0, 0, 0], 'stored plain location is [0,0,0]');
    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [2, 6], 'owner STEP at (2, 6)');
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    nearVec(joined.planStart, [2, 6], 'guest 2D at (2, 6)');
    nearVec((await stepWorldPose(joined.stepText, WINDOW_GUID)).origin, ownerPose.origin, 'joiner STEP at (2, 6)');
  });

  it('L3-5: meshless storey moved 5 m then turned records pre-move placementPoint (1, 0, -2), not (6, 0, -2)', async () => {
    const { doc, blobs, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    assert.ok(s().translateEntity(MODEL_ID, STOREY, [5, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, STOREY, Math.PI / 2).ok);

    const pt = collab.getPlacementPoint(doc, pathOf(STOREY));
    assert.ok(pt, 'storey should have placementPoint');
    nearVec(pt, [1, 0, -2], 'pre-move placementPoint of storey');

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    nearVec(joined.planStart, [ownerPose.origin[0], ownerPose.origin[1]], 'guest 2D matches owner STEP');
  });

  it('L3-6 & design #2: old-viewer move after rebase applies exact d in owner file; unknown stays unknown even after parent returns to 0°', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    // Window moved M=(1,0) at yaw=0, wall turned +90°, window itself turned +30° by a new peer
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    peerRotate(peerDoc, store, WINDOW, Math.PI / 6);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    // Old viewer moves window by d = [0.5, 0, 0] -> owner file must get exact +0.5 -> (3.5, 6)
    const oldDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(doc));
    const cur = collab.getEntityPlacement(oldDoc, pathOf(WINDOW))!;
    collab.setEntityPlacement(oldDoc, pathOf(WINDOW), {
      location: [cur.location[0] + 0.5, cur.location[1], cur.location[2]],
      axis: cur.axis,
      refDirection: cur.refDirection,
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(oldDoc));
    const afterOld = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([afterOld.origin[0], afterOld.origin[1]], [3.5, 6], 'owner STEP after old viewer move d');

    // Design #2: new viewer moves under 90° -> stamps sticky unknown (`framedMove: null`);
    // wall then turns back to 0° and new viewer moves again (including to plain zero) -> STILL unknown, joiner STEP warns!
    const peer2 = collab.createCollabDoc();
    roomYjs.applyUpdate(peer2, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peer2, store, WINDOW, [0.5, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer2));
    assert.equal(rawMoveFrame(doc, pathOf(WINDOW))?.framedMove, null, 'sticky unknown sentinel written under 90°');

    // Turn wall back to 0°
    assert.ok(s().rotateEntity(MODEL_ID, WALL, -Math.PI / 2).ok);
    // New viewer moves window back to plain zero (-2, 0, 0) while wall is at 0°
    roomYjs.applyUpdate(peer2, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peer2, store, WINDOW, [-2, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer2));
    assert.equal(rawMoveFrame(doc, pathOf(WINDOW))?.framedMove, null, 'sticky unknown sentinel persists at yaw=0 and plain zero');

    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.equal(joined.omittedWarnings.length, 1, 'joiner STEP must still warn while sticky unknown sentinel is present');
    assert.match(joined.omittedWarnings[0]!, /Win1 \(#70\)/);
    // Guest 2D plan under sticky unknown shows plain position (wall back at 0°, plain sum back at 0 -> (5, 3)) with no error.
    nearVec(joined.planStart, [5, 3], 'guest 2D shows plain position under sticky unknown sentinel');
  });

  it('L3-R2-1: sourceless guest move under unturned parent writes no unknown mark; real guest store with roomSymbolicSource tracks carrier yaw', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();

    // Part A: Guest whose carried source failed to load (no roomSymbolicSource registered).
    // Nothing in the room is turned. Guest moves WALL by (1, 0, 0).
    const sourcelessDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(sourcelessDoc, roomYjs.encodeStateAsUpdate(doc));
    const slotMap = sourcelessDoc.getMap('models');
    const curSlot = slotMap.get('m0') as Record<string, unknown>;
    slotMap.set('m0', { ...curSlot, stepSourceBlobHash: undefined, stepSourceFormat: undefined });
    const sourcelessGuest = joiner(sourcelessDoc, blobs as unknown as collab.MemoryBlobStore, `sourceless-${crypto.randomUUID()}`);
    try {
      await sourcelessGuest.reconstructor.reconstruct();
      const gStore = sourcelessGuest.store.state().models.values().next().value!.ifcDataStore!;
      assert.equal(roomSymbolicSource(gStore), undefined, 'sourceless guest must have no registered roomSymbolicSource');
      const wallRoomId = entityForPath(gStore, pathOf(WALL));
      assert.ok(wallRoomId !== null, 'WALL found in reconstructed sourceless guest store');
      peerTranslate(sourcelessDoc, gStore, wallRoomId, [1, 0, 0]);
      // Confirm sourceless guest wrote NO sticky unknown mark
      const rawAfterSourceless = rawMoveFrame(sourcelessDoc, pathOf(WALL));
      assert.notEqual(rawAfterSourceless?.framedMove, null, 'sourceless guest must NOT stamp sticky framedMove: null');
      // Sync the sourceless guest's move (and any moveFrame it wrote) into the live room doc
      const movedWall = collab.getEntityPlacement(sourcelessDoc, pathOf(WALL))!;
      doc.transact(() => {
        collab.setEntityPlacement(doc, pathOf(WALL), movedWall);
        if (rawAfterSourceless) {
          collab.setPlacementMoveFrame(doc, pathOf(WALL), rawAfterSourceless.carrierYaw ?? 0, rawAfterSourceless.framedMove);
        }
      });

      // Later joiner STEP gets the wall move (3+1, 3) = (4, 3) with ZERO warnings!
      const joined1 = await inspectJoiner(doc, blobs, WALL);
      assert.deepEqual(joined1.omittedWarnings, [], 'joiner STEP must not warn after sourceless guest move on unturned wall');
      nearVec((await stepWorldPose(joined1.stepText, WALL_GUID)).origin, [4, 3, 0], 'joiner STEP includes sourceless guest wall move');

      // Further move by another peer continues cleanly with zero warnings
      const peerDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
      peerTranslate(peerDoc, store, WALL, [0.5, 0, 0]);
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
      const joined2 = await inspectJoiner(doc, blobs, WALL);
      assert.deepEqual(joined2.omittedWarnings, [], 'follow-up move after sourceless guest still has zero warnings');
      nearVec((await stepWorldPose(joined2.stepText, WALL_GUID)).origin, [4.5, 3, 0], 'joiner STEP includes follow-up move');
    } finally {
      sourcelessGuest.reconstructor.teardown();
    }

    // Part B: Real guest store WITH registered roomSymbolicSource moves WINDOW, then wall turns +90°.
    useViewerStore.getState().stopCollab();
    const fresh = await startOwnerRoom();
    const fullGuestDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(fullGuestDoc, roomYjs.encodeStateAsUpdate(fresh.doc));
    const fullGuest = joiner(fullGuestDoc, fresh.blobs as unknown as collab.MemoryBlobStore, `full-guest-${crypto.randomUUID()}`);
    try {
      await fullGuest.reconstructor.reconstruct();
      const gStore = fullGuest.store.state().models.values().next().value!.ifcDataStore!;
      const src = roomSymbolicSource(gStore);
      assert.ok(src, 'full guest must have registered roomSymbolicSource');
      const winRoomId = src.ownerIds.get(WINDOW)!;
      assert.ok(typeof winRoomId === 'number', 'WINDOW mapped in guest roomSymbolicSource');
      peerTranslate(fullGuestDoc, gStore, winRoomId, [1, 0, 0]);
      roomYjs.applyUpdate(fresh.doc, roomYjs.encodeStateAsUpdate(fullGuestDoc));
      assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);

      const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
      nearVec([ownerPose.origin[0], ownerPose.origin[1]], [3, 6], 'owner STEP after real guest move + wall turn');
      const joined = await inspectJoiner(fresh.doc, fresh.blobs, WINDOW);
      assert.deepEqual(joined.omittedWarnings, []);
      nearVec(joined.planStart, [3, 6], 'guest 2D after real guest move + wall turn');
      nearVec((await stepWorldPose(joined.stepText, WINDOW_GUID)).origin, ownerPose.origin, 'joiner STEP after real guest move + wall turn');
    } finally {
      fullGuest.reconstructor.teardown();
    }
  });

  it('L3-R2-2a: owner reconcileFile records plainMove even when framed diff is zero (remesh + follow-up old-viewer move stay exact)', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();

    // In ONE batched update (guest reconnect / owner returns): window +(1,0), wall +90°, window +(0,-1).
    // Framed net move is (0,0) at +90°, while plain sum is (1, -1).
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, store, WALL, Math.PI / 2);
    peerTranslate(peerDoc, store, WINDOW, [0, -1, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    // Owner STEP is at (3, 5). Now owner remeshes WINDOW and uploads blob via real mirrorEntityGeometry:
    // must strip plainMove (1, -1), NOT 0, so peer 3D is at (3, 5), NOT (4, 4)!
    const pose0 = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([pose0.origin[0], pose0.origin[1]], [3, 5], 'owner STEP after zero-framed batch');
    const blob = await uploadOwnerRemesh(doc, blobs, pathOf(WINDOW), pose0.origin[0], pose0.origin[1]);
    const loc = collab.getEntityPlacement(doc, pathOf(WINDOW))!.location;
    nearVec([blob.baseX + loc[0], -(blob.baseZ - loc[1])], [3, 5], 'peer 3D after remesh strips plainMove (1, -1)');

    // Follow-up move by an old viewer of +(0.5, 0, 0) must write +(0.5, 0) -> (3.5, 5), NOT +(1.5, -1) -> (4.5, 4)!
    const oldDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(doc));
    const cur = collab.getEntityPlacement(oldDoc, pathOf(WINDOW))!;
    collab.setEntityPlacement(oldDoc, pathOf(WINDOW), {
      location: [cur.location[0] + 0.5, cur.location[1], cur.location[2]],
      axis: cur.axis,
      refDirection: cur.refDirection,
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(oldDoc));
    const afterOld = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([afterOld.origin[0], afterOld.origin[1]], [3.5, 5], 'owner STEP after follow-up old-viewer move');
  });

  it('L3-R2-2b: omitted parent + plain-zero / framed-nonzero child batch puts child in placementLeftOut and retries on parent undo', async () => {
    const shared = await startOwnerRoom({ sharedWallPlacement: true });
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(shared.doc));

    // In ONE update: window +(1,0), wall +90°, window +(-1,0).
    // Plain sum is (0, 0), but framed move is (-1, 1) at +90° (which is (1, 1) at 0°!).
    peerTranslate(peerDoc, shared.store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, shared.store, WALL, Math.PI / 2);
    peerTranslate(peerDoc, shared.store, WINDOW, [-1, 0, 0]);
    roomYjs.applyUpdate(shared.doc, roomYjs.encodeStateAsUpdate(peerDoc));

    assert.ok(shared.attempt.placementLeftOut.has(WALL), 'shared wall enters placementLeftOut');
    assert.ok(shared.attempt.placementLeftOut.has(WINDOW), 'plain-zero / framed-nonzero window must enter placementLeftOut');

    // Undo wall turn -> wall leaves placementLeftOut -> window is automatically retried and lands at (6, 4)!
    peerRotate(peerDoc, shared.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(shared.doc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.equal(shared.attempt.placementLeftOut.has(WALL), false, 'wall leaves placementLeftOut after undo');
    assert.equal(shared.attempt.placementLeftOut.has(WINDOW), false, 'window retried and leaves placementLeftOut');
    const recoveredPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([recoveredPose.origin[0], recoveredPose.origin[1]], [6, 4], 'window written at (6, 4) after parent leaves placementLeftOut');
  });

  it('L3-R2-small: overlayPlacementIndex invalidates cached @5 relink when undone', async () => {
    const { doc, store, attempt, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();
    const view = s().mutationViews.get(MODEL_ID)!;

    // Turn WALL (+90°). Relink WALL (#50) onto STOREY's placement #41 via @5 so COLUMN (#80, under #41)
    // sees turned WALL via overlayPlacementIndex(view).
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const relinkMut = view.setPositionalAttribute(WALL, 5, '#41');
    const countBefore = view.getMutationCount();
    const apis = attempt.apis!;
    const mirrorCol = (dx: number) => applyMirroredPlacementEdit({
      session: attempt.session!,
      store,
      attempt,
      apis,
      rt: {
        mirrorPlacement: (docApi: typeof apis.doc, _s: unknown, st: IfcDataStore, id: number, next: collab.LocalPlacement) => {
          const p = pathForEntity(st, id);
          if (!p || !docApi.hasEntity(doc, p)) return false;
          apis.placement.setEntityPlacement(doc, p, next);
          return true;
        },
        rendererDeltaForPlacement: (b: collab.LocalPlacement | null, p: collab.LocalPlacement): Vec3 => {
          const bl = b?.location ?? [0, 0, 0];
          return [p.location[0] - bl[0], p.location[2] - bl[2], -(p.location[1] - bl[1])];
        },
        yawOf: () => 0,
      } as never,
      models: s().models,
      modelPlacement: s().modelPlacement,
      modelId: MODEL_ID,
      entityId: COLUMN,
      deltaIfc: [dx, 0, 0],
      deltaYaw: 0,
      mutationView: view,
    });
    assert.equal(mirrorCol(1), true);
    const frameWhileRelinked = rawMoveFrame(doc, pathOf(COLUMN));
    assert.ok(Math.abs((frameWhileRelinked?.carrierYaw ?? 0) - Math.PI / 2) < 1e-6, 'carrierYaw sees +90° while ancestor @5 relink is active');

    // Undo the @5 relink: getMutationCount stays constant, getMutationRevision increments!
    view.replayRecord(relinkMut, 'undo', () => { view.setPositionalAttribute(WALL, 5, '#51', true); });
    assert.equal(view.getMutationCount(), countBefore, 'undo keeps getMutationCount unchanged');
    assert.equal(mirrorCol(0.5), true);
    const frameAfterUndo = rawMoveFrame(doc, pathOf(COLUMN));
    assert.ok(Math.abs(frameAfterUndo?.carrierYaw ?? 999) < 1e-6, `carrierYaw after undoing ancestor @5 relink must be 0, got ${frameAfterUndo?.carrierYaw}`);
  });

  it('L3-R3-small: repeated sub-YAW_EPS turns accumulate in owner file instead of being silently dropped', async () => {
    const { doc, store } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    // Seed a non-zero plain move so the !change branch runs on each tiny turn
    peerTranslate(peerDoc, store, WALL, [1, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    // Apply 20 tiny turns of 0.00006 rad (< YAW_EPS = 0.0001 rad) one by one -> total 0.0012 rad (~0.07°)
    for (let i = 0; i < 20; i++) {
      peerRotate(peerDoc, store, WALL, 0.00006);
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    }
    const pose = await stepWorldPose(await ownerStepText(), WALL_GUID);
    const yaw = Math.atan2(pose.xDir[1], pose.xDir[0]);
    assert.ok(Math.abs(yaw - 0.0012) < 1.5e-4, `accumulated tiny turns must reach ~0.0012 rad in owner STEP, got ${yaw}`);
  });

  it('design #5: takeEarlierPlacements reconciles an element moved back to start while owner was away', async () => {
    const { doc, store, attempt, pathOf } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    // Peer moves window +2m X -> owner's file takes +2m X -> (7, 3)
    peerTranslate(peerDoc, store, WINDOW, [2, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [7, 3], 'owner STEP at (7, 3)');

    // Peer moves window BACK to [0, 0, 0] in a detached doc (simulating owner offline), then owner runs takeEarlierPlacements.
    peerTranslate(peerDoc, store, WINDOW, [-2, 0, 0]);
    nearVec(collab.getEntityPlacement(peerDoc, pathOf(WINDOW))!.location, [0, 0, 0], 'peerDoc back at start');
    takeEarlierPlacements(
      () => useViewerStore.getState(),
      attempt.apis!,
      peerDoc,
      (mid, eid, p) => reconcilePlacement(attempt, () => useViewerStore.getState(), useViewerStore.setState, mid, store, peerDoc, eid, p),
      attempt,
    );
    const backPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([backPose.origin[0], backPose.origin[1]], [5, 3], 'takeEarlierPlacements restores owner STEP to (5, 3)');
  });

  it('seeded fuzz (ARMY LEAD + L3): 20 deterministic trials with moves, turns, back-to-zero, undos, batched live updates, real 3D remesh, old viewers, and reconnects', async () => {
    let seed = 0x14913a;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;

    for (let trial = 0; trial < 20; trial++) {
      const { doc, blobs, store, attempt, pathOf } = await startOwnerRoom();
      const s = () => useViewerStore.getState();
      // 3D comparison applies to hosted elements (WINDOW) remeshed by the owner on host turn;
      // unhosted elements (COLUMN on a turned storey) are not turned in peers' 3D view until Part (b).
      let remeshBlob: { baseX: number; baseZ: number } | null = null;
      let usedOldViewer = false;
      let wallYaw = 0;

      for (let step = 0; step < 8; step++) {
        const action = Math.floor(rand() * 8);
        const dx = pick([-1, 0.5, 1]);
        const dy = pick([-0.5, 0, 1]);
        const yawStep = pick([Math.PI / 2, -Math.PI / 2, Math.PI / 4]);

        if (action === 0) {
          assert.ok(s().translateEntity(MODEL_ID, WINDOW, [dx, dy, 0]).ok);
        } else if (action === 1) {
          assert.ok(s().rotateEntity(MODEL_ID, WALL, yawStep).ok);
          wallYaw += yawStep;
          const pose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
          remeshBlob = await uploadOwnerRemesh(doc, blobs, pathOf(WINDOW), pose.origin[0], pose.origin[1]);
        } else if (action === 2) {
          if ((s().undoStacks.get(MODEL_ID)?.length ?? 0) > 0) {
            s().undo(MODEL_ID);
            remeshBlob = null;
          }
        } else if (action === 3) {
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          peerTranslate(peerDoc, store, WINDOW, [dx, dy, 0]);
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
        } else if (action === 4) {
          // Multi-edit live batch in one Yjs update (random order: child-before-parent or parent-before-child)
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          if (rand() < 0.5) {
            peerTranslate(peerDoc, store, WINDOW, [dx, dy, 0]);
            peerRotate(peerDoc, store, WALL, yawStep);
          } else {
            peerRotate(peerDoc, store, WALL, yawStep);
            peerTranslate(peerDoc, store, WINDOW, [dx, dy, 0]);
          }
          wallYaw += yawStep;
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
          remeshBlob = null;
        } else if (action === 5) {
          // Move back to plain zero or framed zero
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          const cur = collab.getEntityPlacement(peerDoc, pathOf(WINDOW));
          const raw = rawMoveFrame(peerDoc, pathOf(WINDOW));
          if (cur) {
            const delta: Vec3 = rand() < 0.5 && raw?.framedMove
              ? [-raw.framedMove[0], -raw.framedMove[1], 0]
              : [-cur.location[0], -cur.location[1], 0];
            if (delta[0] !== 0 || delta[1] !== 0) {
              peerTranslate(peerDoc, store, WINDOW, delta);
              roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
            }
          }
        } else if (action === 6) {
          takeEarlierPlacements(() => useViewerStore.getState(), attempt.apis!, doc, (mid, eid, p) => {
            reconcilePlacement(attempt, () => useViewerStore.getState(), useViewerStore.setState, mid, store, doc, eid, p);
          }, attempt);
        } else if (action === 7 && !usedOldViewer && Math.abs(wallYaw) > 1e-6) {
          const oldDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(doc));
          const cur = collab.getEntityPlacement(oldDoc, pathOf(WINDOW)) ?? { location: [0, 0, 0] };
          collab.setEntityPlacement(oldDoc, pathOf(WINDOW), {
            location: [cur.location[0] + dx, cur.location[1] + dy, cur.location[2]],
            axis: cur.axis,
            refDirection: cur.refDirection,
          });
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(oldDoc));
          usedOldViewer = true;
          remeshBlob = null;
        }

        if (remeshBlob && !usedOldViewer) {
          const pose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
          const loc = collab.getEntityPlacement(doc, pathOf(WINDOW))?.location ?? [0, 0, 0];
          nearVec([remeshBlob.baseX + loc[0], -(remeshBlob.baseZ - loc[1])], [pose.origin[0], pose.origin[1]], `fuzz trial ${trial} step ${step} 3D vs owner STEP`);
        }
      }

      const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
      const joined = await inspectJoiner(doc, blobs, WINDOW);
      if (usedOldViewer) {
        const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
        const matches = Math.hypot(joinerPose.origin[0] - ownerPose.origin[0], joinerPose.origin[1] - ownerPose.origin[1]) <= 1e-4;
        assert.ok(joined.omittedWarnings.length > 0 || matches, `fuzz trial ${trial}: silent mismatch after old viewer edit`);
      } else {
        assert.deepEqual(joined.omittedWarnings, [], `fuzz trial ${trial}: unexpected omission warnings`);
        const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
        nearVec(joinerPose.origin, ownerPose.origin, `fuzz trial ${trial} joiner STEP vs owner STEP`);
        nearVec(joined.planStart, [ownerPose.origin[0], ownerPose.origin[1]], `fuzz trial ${trial} guest 2D vs owner STEP`);
      }
      s().stopCollab();
    }
  });
});
