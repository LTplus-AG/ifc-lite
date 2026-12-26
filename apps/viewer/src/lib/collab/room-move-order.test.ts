/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared-room move/turn edit-order agreement across owner STEP, guest 2D plan,
 * and joiner STEP export (#14913 Part (a)).
 *
 * Uses only public viewer/collab entry points that exist on main so the revert
 * oracle loads and fails cleanly against unpatched production code.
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
import { applyCollabTranslateEntity } from '@/store/slices/collabSlice.mirrors';
import { exportModelStep } from '@/lib/export/model-step-export';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { placementPoints } from '@/lib/collab/placement-point';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { roomDrawingSymbolic } from '@/lib/collab/room-drawing-symbolic.js';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { takeEarlierPlacements, reconcilePlacement } from '@/store/slices/collabSlice.placement';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { installInProcessOverlayWorker } from '@/test/overlay-worker-shim.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { sourceWatermark } from '@/utils/source-watermark';
import type { FederatedModel } from '@/store/types';

type Vec3 = [number, number, number];

const MODEL_ID = 'move-order-model';
const STOREY = 40;
const WALL = 50;
const WINDOW = 70;
const COLUMN = 80;
const WALL_GUID = '0000000000000000000050';
const WINDOW_GUID = '0000000000000000000070';
const STOREY_GUID = '0000000000000000000040';
const COLUMN_GUID = '0000000000000000000080';

// Serve file:// URLs off disk and use buffered WebAssembly.instantiate under happy-dom.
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

function makeFixture({
  storeyAxisZ = 1,
  sharedWallPlacement = false,
}: { storeyAxisZ?: 1 | -1; sharedWallPlacement?: boolean } = {}): string {
  const extraWall = sharedWallPlacement
    ? "#59=IFCWALL('0000000000000000000059',$,'Wall2',$,$,#51,#55,$);\n"
    : '';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('move-order.ifc','2026-12-26T00:00:00',(''),(''),'','','');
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
#44=IFCDIRECTION((0.,0.,${storeyAxisZ}.));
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

/** Independent STEP world-placement evaluator: parses STEP text and resolves origin & local +X in IFC world coords. */
async function stepWorldPose(stepText: string, guid: string): Promise<{ origin: Vec3; xDir: Vec3 }> {
  const bytes = new TextEncoder().encode(stepText);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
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
  assert.ok(targetId !== null, `Entity ${guid} not found in exported STEP`);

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
  let curO: Vec3 = [0, 0, 0];
  let curX: Vec3 = [1, 0, 0];
  let curY: Vec3 = [0, 1, 0];
  let curZ: Vec3 = [0, 0, 1];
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
    const nextO = xfPt(loc);
    const nextX = xfDir(x);
    const nextY = xfDir(y);
    const nextZ = xfDir(z);
    curO = nextO;
    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }
  return { origin: curO, xDir: curX };
}

/** Parse owner's current STEP export with mutations applied. */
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

/** Join the given room doc + blobs, inspect guest 2D symbolic endpoints and joiner STEP export. */
async function inspectJoiner(
  doc: RoomDoc,
  blobs: collab.MemoryBlobStore,
  sourceIdForPlan = WINDOW,
): Promise<{
  planStart: [number, number];
  planEnd: [number, number];
  stepText: string;
  omittedWarnings: string[];
}> {
  const guest = joiner(doc, blobs, `joiner-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const gModel = guest.store.state().models.values().next().value!;
    const source = roomSymbolicSource(gModel.ifcDataStore!)!;
    assert.ok(source, 'joiner must carry portable symbolic source');
    const live = source.current ? source.current() : source;
    assert.ok(live, 'live portable symbolic source');
    const sym = await roomDrawingSymbolic(gModel.ifcDataStore!, { mode: 'explicit', key: '0,0,0', frame: { x: 0, y: 0, z: 0, needsShift: false } });
    const roomId = live.ownerIds.get(sourceIdForPlan)!;
    const owned = sym.lines.filter((line) => line.entityId === roomId);
    assert.ok(owned.length >= 1, `expected plan line for #${sourceIdForPlan} (roomId=${roomId}), got ${owned.length}`);
    // Drawing lines use Y-up (X, -Y_ifc) -> convert back to IFC (X, Y) for direct comparison with STEP.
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
    return { planStart, planEnd, stepText, omittedWarnings };
  } finally {
    guest.reconstructor.teardown();
  }
}

function nearVec(actual: readonly number[], expected: readonly number[], label: string, tol = 1e-5): void {
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Math.abs(actual[i]! - expected[i]!) <= tol,
      `${label}[${i}]: got ${actual[i]}, expected ${expected[i]} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})`,
    );
  }
}

/** Seed owner model in `useViewerStore` and start a live collab room sharing it. */
async function startOwnerRoom(opts: { storeyAxisZ?: 1 | -1; sharedWallPlacement?: boolean } = {}) {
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
    name: 'move-order.ifc',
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
    roomId: `move-order-${crypto.randomUUID()}`,
    role: 'admin',
    seed: { models: [{ modelId: MODEL_ID, name: 'move-order.ifc', store, isIfcx: false, meshes, idOffset: 0, schemaVersion: 'IFC4' }] },
  });
  const attempt = liveCollabAttempt()!;
  const doc = attempt.session!.doc as RoomDoc;
  const blobs = new collab.MemoryBlobStore();
  // Seed a clean portable STEP blob matching the shared model so joiners can reconstruct from `doc + blobs`.
  const seed = await prepareShareSeed(useViewerStore.getState().models, useViewerStore.getState().mutationViews, MODEL_ID, 'all');
  const slot = collab.modelSlotRef('m0');
  const shadowDoc = collab.createCollabDoc();
  await ownerShare(shadowDoc, blobs, seed.models, new Map([[MODEL_ID, slot]]), (id) => placementPoints(useViewerStore.getState(), id));
  const shadowSlot = shadowDoc.getMap('models').get('m0') as Record<string, unknown> | undefined;
  if (shadowSlot?.stepSourceBlobHash) {
    const slots = doc.getMap('models');
    const cur = slots.get('m0') as Record<string, unknown>;
    slots.set('m0', {
      ...cur,
      stepSourceBlobHash: shadowSlot.stepSourceBlobHash,
      stepSourceFormat: shadowSlot.stepSourceFormat,
    });
  }
  const pathOf = (id: number) => pathForEntity(store, id)!;
  return { doc, blobs, store, pathOf };
}

/** Verify owner STEP, guest 2D plan, and joiner STEP export all agree on `guid`'s world XY origin & +X endpoint. */
async function assertAllThreeAgree(
  doc: RoomDoc,
  blobs: collab.MemoryBlobStore,
  guid: string,
  sourceId: number,
  planLength: number,
  label: string,
): Promise<{ origin: Vec3; xDir: Vec3 }> {
  const ownerText = await ownerStepText();
  const ownerPose = await stepWorldPose(ownerText, guid);
  const joined = await inspectJoiner(doc, blobs, sourceId);
  assert.deepEqual(joined.omittedWarnings, [], `${label}: expected zero omitted placement warnings`);
  const joinerPose = await stepWorldPose(joined.stepText, guid);
  nearVec(joinerPose.origin, ownerPose.origin, `${label} joiner STEP origin vs owner STEP`);
  nearVec(joinerPose.xDir, ownerPose.xDir, `${label} joiner STEP xDir vs owner STEP`);
  nearVec(joined.planStart, [ownerPose.origin[0], ownerPose.origin[1]], `${label} guest 2D start vs owner STEP`);
  nearVec(
    joined.planEnd,
    [ownerPose.origin[0] + ownerPose.xDir[0] * planLength, ownerPose.origin[1] + ownerPose.xDir[1] * planLength],
    `${label} guest 2D end vs owner STEP`,
  );
  return ownerPose;
}

/** Write a new-viewer peer translation on `doc` through the app's real `applyCollabTranslateEntity` path. */
function peerTranslate(
  peerDoc: RoomDoc,
  peerStore: IfcDataStore,
  entityId: number,
  deltaIfc: Vec3,
): void {
  const apis = collabAttemptApis(collab);
  const session = {
    doc: peerDoc,
    transact: (fn: () => void) => peerDoc.transact(fn),
  };
  const rt = {
    mirrorPlacement: (docApi: typeof apis.doc, _s: unknown, st: IfcDataStore, id: number, next: collab.LocalPlacement) => {
      const path = pathForEntity(st, id);
      if (!path || !docApi.hasEntity(peerDoc, path)) return false;
      apis.placement.setEntityPlacement(peerDoc, path, next);
      return true;
    },
  };
  assert.equal(
    applyCollabTranslateEntity({
      session: session as never,
      store: peerStore,
      apis,
      rt: rt as never,
      entityId,
      deltaIfc,
      reconcile: () => {},
    }),
    true,
  );
}

/** Read raw `meta.placementMoveFrame` without referencing new exports directly (keeps revert-oracle loadable). */
function rawMoveFrame(doc: RoomDoc, path: string): unknown {
  const entity = collab.getEntity(doc, path);
  const meta = entity?.get('meta') as { get(k: string): unknown } | undefined;
  return meta?.get('placementMoveFrame');
}

describe('shared-room move/turn edit order (#14913 Part a)', () => {
  it('agrees across owner STEP, guest 2D plan, and joiner STEP for move-then-turn AND turn-then-move', async () => {
    // Case A: move window +1m X, THEN turn wall +90° -> move rotates with wall to +1m Y.
    const a = await startOwnerRoom();
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const poseA = await assertAllThreeAgree(a.doc, a.blobs, WINDOW_GUID, WINDOW, 1, 'move-then-turn');
    // Wall origin is (3, 3); window starts at local (2, 0) + (1, 0) = (3, 0) -> rotated +90° = (3, 6).
    nearVec([poseA.origin[0], poseA.origin[1]], [3, 6], 'move-then-turn exact world XY');
    useViewerStore.getState().stopCollab();

    // Case B: turn wall +90°, THEN move window +1m along world +X (local [0, -1, 0] in wall's +90° axes) -> stays along world +X.
    const b = await startOwnerRoom();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, WINDOW, [0, -1, 0]).ok);
    const poseB = await assertAllThreeAgree(b.doc, b.blobs, WINDOW_GUID, WINDOW, 1, 'turn-then-move');
    // Wall origin (3, 3); window at local (2, 0) rotated +90° = (3, 5), then +1m world X = (4, 5).
    nearVec([poseB.origin[0], poseB.origin[1]], [4, 5], 'turn-then-move exact world XY');
  });

  it('handles second move under new carrier yaw and full Undo/Redo chain (move1 -> turn -> move2)', async () => {
    const { doc, blobs } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    // Step 1: move window +1m X at wall yaw=0 -> (6, 3)
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    const p1 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after move1');
    nearVec([p1.origin[0], p1.origin[1]], [6, 3], 'after move1 XY');

    // Step 2: turn wall +90° -> (3, 6)
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    const p2 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after wall turn');
    nearVec([p2.origin[0], p2.origin[1]], [3, 6], 'after wall turn XY');

    // Step 3: move window +1m along world +X (local [0, -1, 0]) at wall yaw=+90° -> (4, 6)
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [0, -1, 0]).ok);
    const p3 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after move2');
    nearVec([p3.origin[0], p3.origin[1]], [4, 6], 'after move2 XY');

    // Undo Move 2 -> back to (3, 6)
    s().undo(MODEL_ID);
    const u2 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after undo move2');
    nearVec([u2.origin[0], u2.origin[1]], [3, 6], 'after undo move2 XY');

    // Undo Wall Turn -> back to (6, 3)
    s().undo(MODEL_ID);
    const uTurn = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after undo wall turn');
    nearVec([uTurn.origin[0], uTurn.origin[1]], [6, 3], 'after undo wall turn XY');

    // Undo Move 1 -> back to original (5, 3) and note cleared
    s().undo(MODEL_ID);
    const u1 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after undo move1');
    nearVec([u1.origin[0], u1.origin[1]], [5, 3], 'after undo move1 XY');

    // Redo all three -> back to (4, 6)
    s().redo(MODEL_ID);
    s().redo(MODEL_ID);
    s().redo(MODEL_ID);
    const r3 = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after full redo');
    nearVec([r3.origin[0], r3.origin[1]], [4, 6], 'after full redo XY');
  });

  it('handles two turns with a move between (+45°, move, +45°)', async () => {
    const { doc, blobs } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 4).ok);
    // Move window +1m along world +X (local [cos(-45°), sin(-45°), 0]) while wall is at +45°
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [Math.SQRT1_2, -Math.SQRT1_2, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 4).ok);
    const pose = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, '+45 -> move -> +45');
    // Original window local (2, 0) rotated +90° = (3, 5); +1m world-X move made at +45° rotates by second +45° to (cos45, sin45).
    nearVec([pose.origin[0], pose.origin[1]], [3 + Math.SQRT1_2, 5 + Math.SQRT1_2], '+45 -> move -> +45 exact XY');
  });

  it('handles two turned carriers (storey + wall), child own turn + move, storey sibling, and inverted storey', async () => {
    const { doc, blobs } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().translateEntity(MODEL_ID, COLUMN, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, STOREY, Math.PI / 2).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WINDOW, Math.PI / 6).ok);

    await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'two turned carriers + child turn');
    await assertAllThreeAgree(doc, blobs, COLUMN_GUID, COLUMN, 0.4, 'storey sibling unturned by wall');
    s().stopCollab();

    // Inverted storey (Axis = (0, 0, -1))
    const inv = await startOwnerRoom({ storeyAxisZ: -1 });
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);
    await assertAllThreeAgree(inv.doc, inv.blobs, WINDOW_GUID, WINDOW, 1, 'inverted storey move-then-turn');
  });

  it('handles Undo and Redo of owner wall turn after a peer moved the window in between', async () => {
    const { doc, blobs } = await startOwnerRoom();
    const s = () => useViewerStore.getState();

    // Owner turns wall +90°
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);

    // Peer joins and moves window +1m X in the room (wall already at +90°)
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    const peer = joiner(peerDoc, blobs, 'peer-move');
    try {
      await peer.reconstructor.reconstruct();
      const pModel = peer.store.state().models.values().next().value!;
      const pSource = roomSymbolicSource(pModel.ifcDataStore!)!;
      const peerWindowId = pSource.ownerIds.get(WINDOW)!;
      // Peer moves window via real applyCollabTranslateEntity path (wall already at +90°).
      peerTranslate(peerDoc, pModel.ifcDataStore!, peerWindowId, [1, 0, 0]);
      // Sync peer move back to owner doc so owner's STEP file receives it.
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    } finally {
      peer.reconstructor.teardown();
    }

    const afterPeer = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after peer move on turned wall');
    nearVec([afterPeer.origin[0], afterPeer.origin[1]], [4, 5], 'after peer move XY');

    // Owner undoes wall turn -> wall returns to 0°, window's local (2, -1) lands at (5, 2)
    s().undo(MODEL_ID);
    const afterUndo = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after owner undo wall turn');
    nearVec([afterUndo.origin[0], afterUndo.origin[1]], [5, 2], 'after owner undo wall turn XY');

    // Owner redoes wall turn -> back to (4, 5)
    s().redo(MODEL_ID);
    const afterRedo = await assertAllThreeAgree(doc, blobs, WINDOW_GUID, WINDOW, 1, 'after owner redo wall turn');
    nearVec([afterRedo.origin[0], afterRedo.origin[1]], [4, 5], 'after owner redo wall turn XY');
  });

  it('merges concurrent window move + wall turn identically in both orders, and handles concurrent wall turns', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const baseUpdate = roomYjs.encodeStateAsUpdate(doc);
    const wallPath = pathOf(WALL);

    // Peer A moves window +1m X at carrierYaw=0 via real applyCollabTranslateEntity
    const docA = collab.createCollabDoc();
    roomYjs.applyUpdate(docA, baseUpdate);
    peerTranslate(docA, store, WINDOW, [1, 0, 0]);

    // Peer B concurrently turns wall +90°
    const docB = collab.createCollabDoc();
    roomYjs.applyUpdate(docB, baseUpdate);
    docB.transact(() => {
      collab.setEntityPlacement(docB, wallPath, { location: [0, 0, 0], refDirection: [0, 1, 0] });
    });

    const mergeAB = collab.createCollabDoc();
    roomYjs.applyUpdate(mergeAB, baseUpdate);
    roomYjs.applyUpdate(mergeAB, roomYjs.encodeStateAsUpdate(docA));
    roomYjs.applyUpdate(mergeAB, roomYjs.encodeStateAsUpdate(docB));

    const mergeBA = collab.createCollabDoc();
    roomYjs.applyUpdate(mergeBA, baseUpdate);
    roomYjs.applyUpdate(mergeBA, roomYjs.encodeStateAsUpdate(docB));
    roomYjs.applyUpdate(mergeBA, roomYjs.encodeStateAsUpdate(docA));

    const resAB = await inspectJoiner(mergeAB, blobs, WINDOW);
    const resBA = await inspectJoiner(mergeBA, blobs, WINDOW);
    assert.deepEqual(resAB.omittedWarnings, []);
    assert.deepEqual(resBA.omittedWarnings, []);
    nearVec(resAB.planStart, [3, 6], 'merge A->B guest 2D');
    nearVec(resBA.planStart, [3, 6], 'merge B->A guest 2D');
    const poseAB = await stepWorldPose(resAB.stepText, WINDOW_GUID);
    const poseBA = await stepWorldPose(resBA.stepText, WINDOW_GUID);
    nearVec(poseAB.origin, poseBA.origin, 'merge order independence STEP');
    nearVec([poseAB.origin[0], poseAB.origin[1]], [3, 6], 'concurrent move + turn exact XY');

    // Two concurrent wall turns: LWW winner applies once
    const docC = collab.createCollabDoc();
    roomYjs.applyUpdate(docC, baseUpdate);
    docC.transact(() => {
      collab.setEntityPlacement(docC, wallPath, { location: [0, 0, 0], refDirection: [Math.SQRT1_2, Math.SQRT1_2, 0] });
    });
    const mergeTurns = collab.createCollabDoc();
    roomYjs.applyUpdate(mergeTurns, baseUpdate);
    roomYjs.applyUpdate(mergeTurns, roomYjs.encodeStateAsUpdate(docA));
    roomYjs.applyUpdate(mergeTurns, roomYjs.encodeStateAsUpdate(docB));
    roomYjs.applyUpdate(mergeTurns, roomYjs.encodeStateAsUpdate(docC));
    const resTurns = await inspectJoiner(mergeTurns, blobs, WINDOW);
    assert.deepEqual(resTurns.omittedWarnings, []);
    const winningWall = collab.getEntityPlacement(mergeTurns, wallPath)!;
    const winYaw = Math.atan2(winningWall.refDirection![1], winningWall.refDirection![0]);
    const expectedXY = [3 + 3 * Math.cos(winYaw), 3 + 3 * Math.sin(winYaw)];
    nearVec(resTurns.planStart, expectedXY, 'concurrent wall turns LWW winner once');
  });

  it('rejects note on ABA old-viewer overwrite (move away & back to exact same coordinates), concurrent split write, and copied Y.Doc; preserves across Yjs reload', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();
    const winPath = pathOf(WINDOW);

    // New viewer moves window +1m X at yaw=0, then turns wall +90°
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(s().rotateEntity(MODEL_ID, WALL, Math.PI / 2).ok);

    // 1. Yjs binary save/reload preserves [client, clock] -> still exact (3, 6) with zero warnings
    const reloaded = collab.createCollabDoc();
    roomYjs.applyUpdate(reloaded, roomYjs.encodeStateAsUpdate(doc));
    const resReload = await inspectJoiner(reloaded, blobs, WINDOW);
    assert.deepEqual(resReload.omittedWarnings, [], 'Yjs reload keeps valid moveFrame');
    nearVec(resReload.planStart, [3, 6], 'Yjs reload guest 2D');
    nearVec([(await stepWorldPose(resReload.stepText, WINDOW_GUID)).origin[0], (await stepWorldPose(resReload.stepText, WINDOW_GUID)).origin[1]], [3, 6], 'Yjs reload STEP');

    // 2. Copied/rebuilt Y.Doc (fresh client/clock) invalidates note -> omitted with warning, never wrong position
    const rebuilt = collab.createCollabDoc();
    rebuilt.transact(() => {
      const srcModels = doc.getMap('models'), dstModels = rebuilt.getMap('models');
      srcModels.forEach((v, k) => dstModels.set(k, structuredClone(v)));
      for (const [path, entity] of collab.iterEntities(doc)) {
        const attrs = entity.get('attributes') as { toJSON(): Record<string, unknown> } | undefined;
        const meta = entity.get('meta') as { toJSON(): Record<string, unknown> } | undefined;
        const ifcClass = entity.get('ifcClass');
        const geomRef = collab.getGeometryRef(doc, path);
        collab.createEntity(rebuilt, path, {
          ifcClass: typeof ifcClass === 'string' ? ifcClass : 'IfcProduct',
          attributes: attrs ? structuredClone(attrs.toJSON()) : {},
          meta: meta ? structuredClone(meta.toJSON()) : {},
          geometryRef: geomRef ? structuredClone(geomRef) : undefined,
          stampCreatedAt: false,
        });
      }
    });
    const resRebuilt = await inspectJoiner(rebuilt, blobs, WINDOW);
    assert.equal(resRebuilt.omittedWarnings.length, 1, 'rebuilt Y.Doc must flag omitted placement');
    assert.match(resRebuilt.omittedWarnings[0]!, /Win1 \(#70\)/);
    // Window stays at its share-time local (2, 0) on the turned wall -> (3, 5), NOT guessed
    const rebuiltPose = await stepWorldPose(resRebuilt.stepText, WINDOW_GUID);
    nearVec([rebuiltPose.origin[0], rebuiltPose.origin[1]], [3, 5], 'rebuilt Y.Doc leaves window at share-time local');

    // 3. ABA old viewer: moves window away to +2m X, then back to exact same [1, 0, 0] without touching placementMoveFrame
    const abaDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(abaDoc, roomYjs.encodeStateAsUpdate(doc));
    collab.setEntityPlacement(abaDoc, winPath, { location: [2, 0, 0] });
    collab.setEntityPlacement(abaDoc, winPath, { location: [1, 0, 0] });
    const resAba = await inspectJoiner(abaDoc, blobs, WINDOW);
    assert.equal(resAba.omittedWarnings.length, 1, 'ABA overwrite must warn instead of rotating to wrong spot');
    assert.match(resAba.omittedWarnings[0]!, /Win1 \(#70\)/);
    const abaPose = await stepWorldPose(resAba.stepText, WINDOW_GUID);
    nearVec([abaPose.origin[0], abaPose.origin[1]], [3, 5], 'ABA overwrite leaves window at share-time local');

    // 4. Concurrent split write: two peers move window concurrently; old viewer wins LWW on usd::xformop
    const baseUpdate = roomYjs.encodeStateAsUpdate(doc);
    const peerNew = collab.createCollabDoc();
    const peerOld = collab.createCollabDoc();
    peerNew.clientID = 100;
    peerOld.clientID = 900; // higher clientID wins LWW on usd::xformop
    roomYjs.applyUpdate(peerNew, baseUpdate);
    roomYjs.applyUpdate(peerOld, baseUpdate);
    peerTranslate(peerNew, store, WINDOW, [2, 0, 0]);
    peerOld.transact(() => {
      collab.setEntityPlacement(peerOld, winPath, { location: [4, 0, 0] });
    });
    const mergedSplit = collab.createCollabDoc();
    roomYjs.applyUpdate(mergedSplit, baseUpdate);
    roomYjs.applyUpdate(mergedSplit, roomYjs.encodeStateAsUpdate(peerNew));
    roomYjs.applyUpdate(mergedSplit, roomYjs.encodeStateAsUpdate(peerOld));
    const resSplit = await inspectJoiner(mergedSplit, blobs, WINDOW);
    assert.equal(resSplit.omittedWarnings.length, 1, 'split LWW write must warn instead of applying foreign moveFrame');
  });

  it('never writes placementMoveFrame into IFCX, refreshes authoritative zero frame cleanly with no-op rejoin, omits child when turned parent is omitted, and orders owner reconnect parents-first', async () => {
    const { doc, store, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();
    const winPath = pathOf(WINDOW);

    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.ok(rawMoveFrame(doc, winPath) !== undefined, 'plain move writes moveFrame');
    const ifcxJson = JSON.stringify(collab.snapshotToIfcx(doc));
    assert.equal(ifcxJson.includes('placementMoveFrame'), false, 'placementMoveFrame must never enter IFCX');
    assert.equal(ifcxJson.includes('xformClock'), false, 'xformClock must never enter IFCX');

    // Moving back to net zero refreshes an authoritative [0,0,0] frame cleanly (Astra #1) and rejoin is a no-op (L3-C)
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [-1, 0, 0]).ok);
    const zeroFrame = collab.getPlacementMoveFrame(doc, winPath);
    assert.ok(zeroFrame !== null, 'net-zero move refreshes authoritative zero moveFrame');
    assert.deepEqual(zeroFrame.framedMove, [0, 0, 0]);
    assert.equal(zeroFrame.carrierYaw, 0);
    const view = s().mutationViews.get(MODEL_ID)!;
    const countBeforeRejoin = view.getMutationCount();
    const attempt0 = liveCollabAttempt()!;
    takeEarlierPlacements(
      () => useViewerStore.getState(),
      attempt0.apis!,
      doc,
      (mid, eid, p) => reconcilePlacement(attempt0, () => useViewerStore.getState(), useViewerStore.setState, mid, store, doc, eid, p),
      attempt0,
    );
    assert.equal(view.getMutationCount(), countBeforeRejoin, 'rejoin with zero moveFrame writes no file edits');
    assert.equal(s().collabGeometryNotice, null, 'rejoin with zero moveFrame shows no notice');
    s().stopCollab();

    // Turned parent whose own turn is omitted (shared placement) must also omit child move instead of writing wrong rotation
    const shared = await startOwnerRoom({ sharedWallPlacement: true });
    peerTranslate(shared.doc, shared.store, WINDOW, [1, 0, 0]);
    shared.doc.transact(() => {
      collab.setEntityPlacement(shared.doc, shared.pathOf(WALL), { location: [0, 0, 0], refDirection: [0, 1, 0] });
    });
    const resShared = await inspectJoiner(shared.doc, shared.blobs, WINDOW);
    assert.ok(resShared.omittedWarnings.length >= 1, 'omitted turned parent must warn');
    assert.match(resShared.omittedWarnings.join('\n'), /Wall1 \(#50\)/);
    assert.match(resShared.omittedWarnings.join('\n'), /Win1 \(#70\)/);
    // Window must remain at share-time (5, 3), never rotated by +90° onto an unturned wall
    const sharedPose = await stepWorldPose(resShared.stepText, WINDOW_GUID);
    nearVec([sharedPose.origin[0], sharedPose.origin[1]], [5, 3], 'child stays at share-time when turned wall omitted');
    s().stopCollab();

    // Owner reconnect (`takeEarlierPlacements`): replays wall turn before window move so owner STEP matches joiner STEP
    const reconn = await startOwnerRoom();
    const remoteDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(remoteDoc, roomYjs.encodeStateAsUpdate(reconn.doc));
    peerTranslate(remoteDoc, reconn.store, WINDOW, [1, 0, 0]);
    remoteDoc.transact(() => {
      collab.setEntityPlacement(remoteDoc, reconn.pathOf(WALL), { location: [0, 0, 0], refDirection: [0, 1, 0] });
    });
    const attempt = liveCollabAttempt()!;
    const visitedOrder: number[] = [];
    takeEarlierPlacements(
      () => useViewerStore.getState(),
      attempt.apis!,
      remoteDoc,
      (modelId, entityId, placement) => {
        visitedOrder.push(entityId);
        reconcilePlacement(attempt, () => useViewerStore.getState(), useViewerStore.setState, modelId, reconn.store, remoteDoc, entityId, placement);
      },
    );
    assert.ok(
      visitedOrder.indexOf(WALL) !== -1 && visitedOrder.indexOf(WINDOW) !== -1 && visitedOrder.indexOf(WALL) < visitedOrder.indexOf(WINDOW),
      `takeEarlierPlacements must visit WALL before WINDOW, got ${JSON.stringify(visitedOrder)}`,
    );
    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [3, 6], 'owner reconnect STEP matches move-then-turn');
  });
});
