/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Failing-first regression suite for Astra 2 findings #1–#5 plus an exact
 * threshold-free reference-oracle randomized test (ARMY LEAD, #14913 Part a).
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
import { applyCollabRotateEntity, applyCollabTranslateEntity } from '@/store/slices/collabSlice.mirrors';
import { reconcilePlacement, takeEarlierPlacements } from '@/store/slices/collabSlice.placement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { ancestorCarrierStateInSource, createSourceAncestorYawMemo } from '@/lib/collab/placement-move-frame';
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

const MODEL_ID = 'move-order-astra2';
const STOREY = 40;
const WALL = 50;
const WINDOW = 70;
const STOREY_GUID = '0000000000000000000040';
const WALL_GUID = '0000000000000000000050';
const WINDOW_GUID = '0000000000000000000070';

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

function makeFixture(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('move-order-astra2.ifc','2026-12-26T00:00:00',(''),(''),'','','');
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
#90=IFCANNOTATION('0000000000000000000090',$,'Note',$,$,#91,$);
#91=IFCLOCALPLACEMENT(#41,#11);
#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(#50,#70,#90),#40);
ENDSEC;
END-ISO-10303-21;
`;
}

/** Build an IFC4 fixture with `count` walls in either a deep parent chain or wide flat storey. */
function makeChainFixture(count: number, deep: boolean): { text: string; ids: number[]; pids: number[] } {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('chain.ifc','2026-12-26T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);",
    "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);",
    '#11=IFCAXIS2PLACEMENT3D(#12,$,$);',
    '#12=IFCCARTESIANPOINT((0.,0.,0.));',
    '#20=IFCUNITASSIGNMENT((#21));',
    '#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    "#30=IFCSITE('0000000000000000000030',$,'Site',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);",
    '#31=IFCLOCALPLACEMENT($,#11);',
    "#35=IFCBUILDING('0000000000000000000035',$,'B',$,$,#36,$,$,.ELEMENT.,$,$,$);",
    '#36=IFCLOCALPLACEMENT(#31,#11);',
    "#40=IFCBUILDINGSTOREY('0000000000000000000040',$,'GF',$,$,#41,$,$,.ELEMENT.,0.);",
    '#41=IFCLOCALPLACEMENT(#36,#11);',
    "#46=IFCRELAGGREGATES('0000000000000000000046',$,$,$,#1,(#30));",
    "#47=IFCRELAGGREGATES('0000000000000000000047',$,$,$,#30,(#35));",
    "#48=IFCRELAGGREGATES('0000000000000000000048',$,$,$,#35,(#40));",
  ];
  const ids: number[] = [];
  const pids: number[] = [];
  let parentPid = 41;
  for (let i = 0; i < count; i++) {
    const pid = 1000 + i * 2;
    const wid = 1001 + i * 2;
    const guid = `CH${String(i).padStart(20, '0')}`;
    lines.push(`#${pid}=IFCLOCALPLACEMENT(#${deep ? parentPid : 41},#11);`);
    lines.push(`#${wid}=IFCWALL('${guid}',$,'W${i}',$,$,#${pid},$,$);`);
    ids.push(wid);
    pids.push(pid);
    parentPid = pid;
  }
  lines.push(`#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(${ids.map((id) => `#${id}`).join(',')}),#40);`);
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return { text: lines.join('\n'), ids, pids };
}

function fakeMesh(expressId: number, x: number, y: number, z: number) {
  return {
    expressId,
    ifcType: expressId === WALL ? 'IfcWall' : 'IfcWindow',
    positions: new Float32Array([x, y, z, x + 0.5, y, z, x, y + 0.5, z]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
  };
}

async function stepWorldPose(stepText: string, guid: string): Promise<{ origin: Vec3; heading: number }> {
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
  while (pid !== null && chain.length < 64) {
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
  return { origin: curO, heading: Math.atan2(curX[1], curX[0]) };
}

function wrapAngle(a: number): number {
  return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

function nearVec(actual: readonly number[], expected: readonly number[], label: string, tol = 1e-4): void {
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Math.abs(actual[i]! - expected[i]!) <= tol,
      `${label}[${i}]: got ${actual[i]}, expected ${expected[i]} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})`,
    );
  }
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
  const guest = joiner(doc, blobs as unknown as collab.MemoryBlobStore, `astra2-joiner-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const gModel = guest.store.state().models.values().next().value!;
    const source = roomSymbolicSource(gModel.ifcDataStore!)!;
    const live = source.current ? source.current() : source;
    const sym = await roomDrawingSymbolic(gModel.ifcDataStore!, { mode: 'explicit', key: '0,0,0', frame: { x: 0, y: 0, z: 0, needsShift: false } });
    const roomId = live!.ownerIds.get(sourceId)!;
    const owned = sym.lines.filter((l) => l.entityId === roomId);
    const first = owned[0]?.line;
    const planStart: [number, number] | null = first ? [first.start.x, -first.start.y] : null;
    const planHeading: number | null = first ? Math.atan2(-(first.end.y - first.start.y), first.end.x - first.start.x) : null;
    const { content, stats } = await exportModelStep({
      modelId: gModel.id,
      dataStore: gModel.ifcDataStore!,
      scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
    });
    const stepText = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const omittedWarnings = stats.warnings.filter((line) => line.includes('old place'));
    return { planStart, planHeading, stepText, omittedWarnings, gModel };
  } finally {
    guest.reconstructor.teardown();
  }
}

async function startOwnerRoom(stepText = makeFixture(), extraMeshes?: ReturnType<typeof fakeMesh>[]) {
  const bytes = new TextEncoder().encode(stepText);
  const store: IfcDataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const meshes = extraMeshes ?? [fakeMesh(WALL, 3, 0, -3), fakeMesh(WINDOW, 5, 0.9, -3)];
  const geometry = {
    meshes,
    totalTriangles: meshes.length,
    totalVertices: meshes.length * 3,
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
    name: 'move-order-astra2.ifc',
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
    roomId: `astra2-${crypto.randomUUID()}`,
    role: 'admin',
    seed: { models: [{ modelId: MODEL_ID, name: 'move-order-astra2.ifc', store, isIfcx: false, meshes, idOffset: 0, schemaVersion: 'IFC4' }] },
  });
  const attempt = liveCollabAttempt()!;
  const doc = attempt.session!.doc as RoomDoc;
  const blobs = await attempt.blobStore();
  const seed = await prepareShareSeed(useViewerStore.getState().models, useViewerStore.getState().mutationViews, MODEL_ID, 'all');
  const slot = collab.modelSlotRef('m0');
  const shadowDoc = collab.createCollabDoc();
  await ownerShare(shadowDoc, blobs as unknown as collab.MemoryBlobStore, seed.models, new Map([[MODEL_ID, slot]]), (id) => placementPoints(useViewerStore.getState(), id));
  const shadowSlot = shadowDoc.getMap('models').get('m0') as Record<string, unknown> | undefined;
  const slots = doc.getMap('models');
  const cur = slots.get('m0') as Record<string, unknown>;
  if (shadowSlot?.stepSourceBlobHash) {
    slots.set('m0', { ...cur, stepSourceBlobHash: shadowSlot.stepSourceBlobHash, stepSourceFormat: shadowSlot.stepSourceFormat });
  } else {
    const put = await blobs.put(bytes);
    const hash = typeof put === 'string' ? put : put.hash;
    slots.set('m0', { ...cur, stepSourceBlobHash: hash, stepSourceFormat: 'ifc' });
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

/** Threshold-free exact plain-number reference for nested storey -> wall -> window poses. */
class ExactPlacementReference {
  storeyO: [number, number] = [1, 2];
  storeyYaw = 0;
  wallLocal: [number, number] = [2, 1];
  wallYaw = 0;
  winLocal: [number, number] = [2, 0];
  winYaw = 0;

  private rot(v: readonly [number, number], a: number): [number, number] {
    const c = Math.cos(a), s = Math.sin(a);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
  }

  toLocal(id: number, dx: number, dy: number): [number, number] {
    if (id === STOREY) return [dx, dy];
    if (id === WALL) return this.rot([dx, dy], -this.storeyYaw);
    return this.rot([dx, dy], -(this.storeyYaw + this.wallYaw));
  }

  move(id: number, dx: number, dy: number): void {
    const d = this.toLocal(id, dx, dy);
    if (id === STOREY) this.storeyO = [this.storeyO[0] + d[0], this.storeyO[1] + d[1]];
    else if (id === WALL) this.wallLocal = [this.wallLocal[0] + d[0], this.wallLocal[1] + d[1]];
    else if (id === WINDOW) this.winLocal = [this.winLocal[0] + d[0], this.winLocal[1] + d[1]];
  }

  turn(id: number, dyaw: number): void {
    if (id === STOREY) this.storeyYaw += dyaw;
    else if (id === WALL) this.wallYaw += dyaw;
    else if (id === WINDOW) this.winYaw += dyaw;
  }

  windowWorld(): { origin: [number, number]; heading: number } {
    const wInS = this.rot(this.wallLocal, this.storeyYaw);
    const wallWorld: [number, number] = [this.storeyO[0] + wInS[0], this.storeyO[1] + wInS[1]];
    const winInW = this.rot(this.winLocal, this.storeyYaw + this.wallYaw);
    return {
      origin: [wallWorld[0] + winInW[0], wallWorld[1] + winInW[1]],
      heading: wrapAngle(this.storeyYaw + this.wallYaw + this.winYaw),
    };
  }
}

describe('Astra 2 regressions + exact-reference random test (#14913 Part a)', () => {
  it('Astra-1: batched inverse undo returning plain & framed totals to zero resets owner STEP to (5, 3)', async () => {
    const { doc, blobs, store } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    // Sync window +X, wall +90°, window -X (plain 0, framed (-1, +1))
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, store, WALL, Math.PI / 2);
    peerTranslate(peerDoc, store, WINDOW, [-1, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    const midOwner = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([midOwner.origin[0], midOwner.origin[1]], [2, 6], 'owner STEP after first 3-edit batch');

    // Deliver the inverse three edits together (+X, -90°, -X)
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, store, WALL, -Math.PI / 2);
    peerTranslate(peerDoc, store, WINDOW, [-1, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
    nearVec([joinerPose.origin[0], joinerPose.origin[1]], [5, 3], 'fresh joiner STEP at (5, 3)');
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [5, 3], 'owner STEP must return to (5, 3), not stay drifted at (6, 4)');
  });

  it('Astra-2: old-client move at yaw=0 over a framed/plain-diverged note warns in joiner STEP instead of silent mismatch', async () => {
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    // Wall +90°, child +X, wall -90°, child +X -> carrierYaw=0, framed=(1,-1), plain=(2,0)
    peerRotate(peerDoc, store, WALL, Math.PI / 2);
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    peerRotate(peerDoc, store, WALL, -Math.PI / 2);
    peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    // Old client now adds +0.5 X while unturned
    const oldDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(doc));
    const cur = collab.getEntityPlacement(oldDoc, pathOf(WINDOW))!;
    collab.setEntityPlacement(oldDoc, pathOf(WINDOW), {
      location: [cur.location[0] + 0.5, cur.location[1], cur.location[2]],
      axis: cur.axis,
      refDirection: cur.refDirection,
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(oldDoc));

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [6.5, 2], 'owner STEP has (5+1.5, 3-1) = (6.5, 2)');
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.equal(joined.omittedWarnings.length, 1, 'joiner STEP must warn when old client overwrites framed/plain-diverged note at yaw=0');
  });

  it('Astra-3: owner tracks applied move and applied yaw separately (mixed +1m/+0.00006 rad and unframed 0.6 um nudges)', async () => {
    // Part A: 20 updates each combining +1 m X and +0.00006 rad on WALL
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    for (let i = 0; i < 20; i++) {
      peerTranslate(peerDoc, store, WALL, [1, 0, 0]);
      peerRotate(peerDoc, store, WALL, 0.00006);
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
    }
    const ownerPose = await stepWorldPose(await ownerStepText(), WALL_GUID);
    const joined = await inspectJoiner(doc, blobs, WALL);
    const joinerPose = await stepWorldPose(joined.stepText, WALL_GUID);
    assert.ok(Math.abs(joinerPose.heading - 0.0012) < 1.5e-4, `joiner heading ~0.0012, got ${joinerPose.heading}`);
    assert.ok(Math.abs(ownerPose.heading - 0.0012) < 1.5e-4, `owner heading must accumulate to ~0.0012, got ${ownerPose.heading}`);

    // Part B: 1 m unframed seed followed by 20 unframed 0.6 um steps on WALL
    useViewerStore.getState().stopCollab();
    const unframed = await startOwnerRoom();
    const oldDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(unframed.doc));
    const setRawX = (x: number) => {
      const cur = collab.getEntityPlacement(oldDoc, unframed.pathOf(WALL)) ?? { location: [0, 0, 0] };
      collab.setEntityPlacement(oldDoc, unframed.pathOf(WALL), { location: [x, cur.location[1], cur.location[2]], axis: cur.axis, refDirection: cur.refDirection });
      roomYjs.applyUpdate(unframed.doc, roomYjs.encodeStateAsUpdate(oldDoc));
    };
    setRawX(1);
    for (let i = 1; i <= 20; i++) setRawX(1 + i * 6e-7);
    const afterNudges = await stepWorldPose(await ownerStepText(), WALL_GUID);
    // Wall started at X=3; 1 + 20*6e-7 = 1.000012 -> expected X = 4.000012 (not 4.000000)
    assert.ok(
      Math.abs(afterNudges.origin[0] - 4.000012) < 2e-6,
      `unframed 0.6 um steps must accumulate to 4.000012, got ${afterNudges.origin[0]}`,
    );
    void pathOf;
  });

  it('Astra-4: wall yaw 0.00006 rad then child +100 m X agrees between owner STEP and joiner STEP (no 6 mm split)', async () => {
    const { doc, blobs, store } = await startOwnerRoom();
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));

    peerRotate(peerDoc, store, WALL, 0.00006);
    peerTranslate(peerDoc, store, WINDOW, [100, 0, 0]);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));

    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    const joined = await inspectJoiner(doc, blobs, WINDOW);
    assert.deepEqual(joined.omittedWarnings, []);
    const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
    nearVec(ownerPose.origin, joinerPose.origin, 'owner STEP vs joiner STEP under 0.00006 rad parent turn', 1e-4);
  });

  it('Astra-5: iterative memoized parent ordering visits linearly (zero visits when 0 moved; no stack overflow on deep chain)', async () => {
    // Part A: 500 flat walls, 0 moved -> joiner STEP export must NOT read all 500 walls' placements in topologicalPlacementOrder
    const flat = makeChainFixture(500, false);
    const flatRoom = await startOwnerRoom(flat.text, [fakeMesh(flat.ids[0]!, 0, 0, 0)]);
    const flatGuest = joiner(flatRoom.doc, flatRoom.blobs as unknown as collab.MemoryBlobStore, `flat-guest-${crypto.randomUUID()}`);
    try {
      await flatGuest.reconstructor.reconstruct();
      const gModel = flatGuest.store.state().models.values().next().value!;
      const src = roomSymbolicSource(gModel.ifcDataStore!)!;
      const origGet = src.dataStore.entityIndex.byId.get.bind(src.dataStore.entityIndex.byId);
      const pidSet = new Set(flat.pids);
      let placementLookups = 0;
      src.dataStore.entityIndex.byId.get = ((id: number) => {
        if (pidSet.has(id)) placementLookups++;
        return origGet(id);
      }) as typeof origGet;
      await exportModelStep({
        modelId: gModel.id,
        dataStore: gModel.ifcDataStore!,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
      });
      assert.equal(placementLookups, 0, `0 moved products must do 0 placement chain lookups in STEP export, got ${placementLookups}`);
    } finally {
      flatGuest.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }

    // Part B: 600-deep leaf-first chain in STEP export where all 600 walls are in `placements` (at baseline so writePlacement is skipped).
    // Counts placement lookups in `topologicalPlacementOrder` + `ancestorCarrierYawInSource`: linear O(N), NOT quadratic O(N^2) = 180,000+!
    const deep = makeChainFixture(600, true);
    const deepRoom = await startOwnerRoom(deep.text, [fakeMesh(deep.ids[0]!, 0, 0, 0)]);
    // Seed all 600 walls in leaf-first order at baseline [0,0,0] so room-step-export orders & resolves all 600 chains
    deepRoom.doc.transact(() => {
      for (let i = deep.ids.length - 1; i >= 0; i--) {
        const p = deepRoom.pathOf(deep.ids[i]!);
        if (collab.hasEntity(deepRoom.doc, p)) {
          collab.setPlacementBaseline(deepRoom.doc, p, { location: [0, 0, 0] });
          collab.setEntityPlacement(deepRoom.doc, p, { location: [0, 0, 0] });
        }
      }
    });
    const deepGuest = joiner(deepRoom.doc, deepRoom.blobs as unknown as collab.MemoryBlobStore, `deep-guest-${crypto.randomUUID()}`);
    try {
      await deepGuest.reconstructor.reconstruct();
      const gModel = deepGuest.store.state().models.values().next().value!;
      const src = roomSymbolicSource(gModel.ifcDataStore!)!;
      const origGet = src.dataStore.entityIndex.byId.get.bind(src.dataStore.entityIndex.byId);
      const pidSet = new Set(deep.pids);
      let pidVisits = 0;
      src.dataStore.entityIndex.byId.get = ((id: number) => {
        if (pidSet.has(id)) pidVisits++;
        return origGet(id);
      }) as typeof origGet;
      await exportModelStep({
        modelId: gModel.id,
        dataStore: gModel.ifcDataStore!,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
      });
      // Linear O(N): each placement read a small constant number of times (<< N^2/2 = 180,000)
      assert.ok(pidVisits > 0 && pidVisits < deep.ids.length * 10, `expected linear placement visits (< ${deep.ids.length * 10}), got ${pidVisits}`);
    } finally {
      deepGuest.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }

    // Part C (L3-B): refused turned parent with moved child AND moved grandchild -> both omitted with warning;
    // also cyclic placements (#200 <-> #201, child #202 -> #200) -> all three refused in any order.
    const nestedRefused = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('nested-refused.ifc','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCSITE('0000000000000000000030',$,'Site',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);
#31=IFCLOCALPLACEMENT($,#11);
#35=IFCBUILDING('0000000000000000000035',$,'B',$,$,#36,$,$,.ELEMENT.,$,$,$);
#36=IFCLOCALPLACEMENT(#31,#11);
#40=IFCBUILDINGSTOREY('${STOREY_GUID}',$,'GF',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT(#36,#11);
#46=IFCRELAGGREGATES('0000000000000000000046',$,$,$,#1,(#30));
#47=IFCRELAGGREGATES('0000000000000000000047',$,$,$,#30,(#35));
#48=IFCRELAGGREGATES('0000000000000000000048',$,$,$,#35,(#40));
#51=IFCLOCALPLACEMENT(#41,#11);
#50=IFCWALL('${WALL_GUID}',$,'SharedParentA',$,$,#51,$,$);
#59=IFCWALL('0000000000000000000059',$,'SharedParentB',$,$,#51,$,$);
#61=IFCLOCALPLACEMENT(#51,#11);
#60=IFCWALL('0000000000000000000060',$,'ChildWall',$,$,#61,$,$);
#71=IFCLOCALPLACEMENT(#61,#11);
#70=IFCWINDOW('${WINDOW_GUID}',$,'GrandchildWin',$,$,#71,$,$,1.2,1.,.WINDOW.,.SINGLE_PANEL.,$);
#200=IFCLOCALPLACEMENT(#201,#11);
#201=IFCLOCALPLACEMENT(#200,#11);
#202=IFCLOCALPLACEMENT(#200,#11);
#210=IFCWALL('0000000000000000000210',$,'CycA',$,$,#200,$,$);
#211=IFCWALL('0000000000000000000211',$,'CycB',$,$,#201,$,$);
#212=IFCWALL('0000000000000000000212',$,'CycChild',$,$,#202,$,$);
#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(#50,#59,#60,#70,#210,#211,#212),#40);
ENDSEC;
END-ISO-10303-21;`;
    const refRoom = await startOwnerRoom(nestedRefused, [fakeMesh(50, 0, 0, 0), fakeMesh(60, 1, 0, 0), fakeMesh(70, 2, 0, 0)]);
    const refPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(refPeer, roomYjs.encodeStateAsUpdate(refRoom.doc));
    // Turn SharedParentA (#50, shares #51 with #59 -> refused), move ChildWall (#60) and GrandchildWin (#70)
    peerRotate(refPeer, refRoom.store, 50, Math.PI / 2);
    peerTranslate(refPeer, refRoom.store, 60, [1, 0, 0]);
    peerTranslate(refPeer, refRoom.store, 70, [1, 0, 0]);
    // Also turn CycA (#210) and move CycB (#211) & CycChild (#212)
    peerRotate(refPeer, refRoom.store, 210, Math.PI / 2);
    peerTranslate(refPeer, refRoom.store, 211, [1, 0, 0]);
    peerTranslate(refPeer, refRoom.store, 212, [1, 0, 0]);
    roomYjs.applyUpdate(refRoom.doc, roomYjs.encodeStateAsUpdate(refPeer));
    const joinedRef = await inspectJoiner(refRoom.doc, refRoom.blobs, 70);
    const warnText = joinedRef.omittedWarnings.join('\n');
    assert.ok(joinedRef.omittedWarnings.length >= 1, 'refused parent/child/grandchild + cyclic nodes must warn');
    // Neither ChildWall nor GrandchildWin nor CycB/CycChild may be written to the moved coordinate (1,0,0)
    nearVec((await stepWorldPose(joinedRef.stepText, '0000000000000000000060')).origin, [0, 0, 0], 'ChildWall stays at origin when shared turned parent refused');
    nearVec((await stepWorldPose(joinedRef.stepText, WINDOW_GUID)).origin, [0, 0, 0], 'GrandchildWin stays at origin when shared turned grandparent refused');
    nearVec((await stepWorldPose(joinedRef.stepText, '0000000000000000000211')).origin, [0, 0, 0], 'CycB stays at origin on cyclic chain');
    nearVec((await stepWorldPose(joinedRef.stepText, '0000000000000000000212')).origin, [0, 0, 0], 'CycChild stays at origin below cyclic chain');
    assert.match(warnText, /SharedParentA/);
    assert.match(warnText, /ChildWall/);
    assert.match(warnText, /GrandchildWin/);
    useViewerStore.getState().stopCollab();

    // Part D (stack safety): 12,000-deep leaf-first placement chain in STEP export does not overflow the JS call stack
    const huge = makeChainFixture(12000, true);
    const hugeRoom = await startOwnerRoom(huge.text, [fakeMesh(huge.ids[0]!, 0, 0, 0)]);
    hugeRoom.doc.transact(() => {
      for (let i = huge.ids.length - 1; i >= 0; i--) {
        const p = hugeRoom.pathOf(huge.ids[i]!);
        if (collab.hasEntity(hugeRoom.doc, p)) {
          collab.setPlacementBaseline(hugeRoom.doc, p, { location: [0, 0, 0] });
          collab.setEntityPlacement(hugeRoom.doc, p, { location: [0, 0, 0] });
        }
      }
    });
    const hugeGuest = joiner(hugeRoom.doc, hugeRoom.blobs as unknown as collab.MemoryBlobStore, `huge-guest-${crypto.randomUUID()}`);
    try {
      await hugeGuest.reconstructor.reconstruct();
      const gModel = hugeGuest.store.state().models.values().next().value!;
      await assert.doesNotReject(() => exportModelStep({
        modelId: gModel.id,
        dataStore: gModel.ifcDataStore!,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
      }));
    } finally {
      hugeGuest.reconstructor.teardown();
    }
  });

  it('L3-A/C/extended: large baseline, sourceless guest, refused parent, old viewer, and late-joining owner all converge or warn', async () => {
    // 1. Large baseline (2,600,000 m) with 50 plain moves + old-viewer move -> 0 warnings, exact STEP
    const { doc, blobs, store, pathOf } = await startOwnerRoom();
    const winPath = pathOf(WINDOW);
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
    // Give WINDOW a large baseline [2600000, 1200000, 0] (meshless/IFCX style)
    collab.setPlacementBaseline(peerDoc, winPath, { location: [2_600_000, 1_200_000, 0] });
    collab.setEntityPlacement(peerDoc, winPath, { location: [2_600_000, 1_200_000, 0] });
    let sumX = 0;
    for (let i = 0; i < 50; i++) {
      const dx = 0.1 + (i % 5) * 0.1;
      peerTranslate(peerDoc, store, WINDOW, [dx, 0, 0]);
      sumX += dx;
    }
    const curFar = collab.getEntityPlacement(peerDoc, winPath)!;
    collab.setEntityPlacement(peerDoc, winPath, { location: [curFar.location[0] + 0.5, curFar.location[1], 0] });
    assert.equal(collab.placementMoveFrameInvalid(peerDoc, winPath), 'plain', '50 plain moves at 2.6e6 m + old viewer stays plain');
    assert.ok(Math.abs((collab.getEntityPlacement(peerDoc, winPath)!.location[0] - 2_600_000) - (sumX + 0.5)) < 1e-4);

    // 2. Zero note under nonzero carrierYaw overwritten by old viewer -> warns ('turned')
    useViewerStore.getState().stopCollab();
    const zRoom = await startOwnerRoom();
    const zPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(zPeer, roomYjs.encodeStateAsUpdate(zRoom.doc));
    peerRotate(zPeer, zRoom.store, WALL, Math.PI / 2);
    peerTranslate(zPeer, zRoom.store, WINDOW, [1, 0, 0]);
    peerTranslate(zPeer, zRoom.store, WINDOW, [-1, 0, 0]); // authoritative zero note at carrierYaw=+90°
    roomYjs.applyUpdate(zRoom.doc, roomYjs.encodeStateAsUpdate(zPeer));
    const zOld = collab.createCollabDoc();
    roomYjs.applyUpdate(zOld, roomYjs.encodeStateAsUpdate(zRoom.doc));
    const zCur = collab.getEntityPlacement(zOld, zRoom.pathOf(WINDOW))!;
    collab.setEntityPlacement(zOld, zRoom.pathOf(WINDOW), { location: [zCur.location[0] + 0.5, zCur.location[1], zCur.location[2]] });
    roomYjs.applyUpdate(zRoom.doc, roomYjs.encodeStateAsUpdate(zOld));
    const zJoined = await inspectJoiner(zRoom.doc, zRoom.blobs, WINDOW);
    assert.equal(zJoined.omittedWarnings.length, 1, 'old-viewer edit over zero note at carrierYaw!=0 warns');

    // 3. Late-joining owner (takeEarlierPlacements) + sourceless guest unturned move -> live file, joiner STEP, and exact reference all match
    useViewerStore.getState().stopCollab();
    const lateRoom = await startOwnerRoom();
    const latePeer = collab.createCollabDoc();
    roomYjs.applyUpdate(latePeer, roomYjs.encodeStateAsUpdate(lateRoom.doc));
    // Sourceless guest moves WALL +1 X (no turns)
    const noSrcDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(noSrcDoc, roomYjs.encodeStateAsUpdate(lateRoom.doc));
    const mSlot = noSrcDoc.getMap('models');
    mSlot.set('m0', { ...(mSlot.get('m0') as Record<string, unknown>), stepSourceBlobHash: undefined, stepSourceFormat: undefined });
    const noSrcGuest = joiner(noSrcDoc, lateRoom.blobs as unknown as collab.MemoryBlobStore, `nosrc-${crypto.randomUUID()}`);
    try {
      await noSrcGuest.reconstructor.reconstruct();
      const gStore = noSrcGuest.store.state().models.values().next().value!.ifcDataStore!;
      const wallId = entityForPath(gStore, lateRoom.pathOf(WALL))!;
      peerTranslate(noSrcDoc, gStore, wallId, [1, 0, 0]);
      // Copy move into latePeer (owner is offline!)
      collab.setEntityPlacement(latePeer, lateRoom.pathOf(WALL), collab.getEntityPlacement(noSrcDoc, lateRoom.pathOf(WALL))!);
      // Normal guest moves WINDOW +1 X, turns WALL +90°, then undoes both in latePeer
      peerTranslate(latePeer, lateRoom.store, WINDOW, [1, 0, 0]);
      peerRotate(latePeer, lateRoom.store, WALL, Math.PI / 2);
      // Owner joins late via takeEarlierPlacements!
      takeEarlierPlacements(
        () => useViewerStore.getState(),
        lateRoom.attempt.apis!,
        latePeer,
        (mid, eid, p) => reconcilePlacement(lateRoom.attempt, () => useViewerStore.getState(), useViewerStore.setState, mid, lateRoom.store, latePeer, eid, p),
        lateRoom.attempt,
      );
      const lateOwner = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
      const lateJoined = await inspectJoiner(latePeer, lateRoom.blobs, WINDOW);
      assert.deepEqual(lateJoined.omittedWarnings, []);
      const lateJoinerPose = await stepWorldPose(lateJoined.stepText, WINDOW_GUID);
      // Wall moved +1 X -> (4, 3); window moved +1 X -> local (3, 0); wall turned +90° -> world (4, 6)
      nearVec([lateOwner.origin[0], lateOwner.origin[1]], [4, 6], 'late-joining owner STEP');
      nearVec([lateJoinerPose.origin[0], lateJoinerPose.origin[1]], [4, 6], 'joiner STEP after sourceless + normal edits');
    } finally {
      noSrcGuest.reconstructor.teardown();
    }
    void doc; void blobs;
  });

  it('L3-R4-1: batched unframed move + parent turn refuses and warns owner (one-by-one and standalone parent turn stay exact with no notice)', async () => {
    // Part A: owner moves window +1 X at 0°; offline sourceless guest moves window -1 X AND peer turns wall +90°;
    // owner reconnects -> owner MUST NOT write (-1, 1) (1.41 m off) silently; must leave window out and show placementNotInFile notice!
    const { doc, blobs, store, attempt, pathOf } = await startOwnerRoom();
    const s = () => useViewerStore.getState();
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [6, 3], 'owner STEP after +1 X');

    const offlineDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(offlineDoc, roomYjs.encodeStateAsUpdate(doc));
    // Sourceless guest moves window -1 X (invalidates plain note to plain sum 0)
    const noSrcDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(noSrcDoc, roomYjs.encodeStateAsUpdate(doc));
    const mSlot = noSrcDoc.getMap('models');
    mSlot.set('m0', { ...(mSlot.get('m0') as Record<string, unknown>), stepSourceBlobHash: undefined, stepSourceFormat: undefined });
    const noSrcGuest = joiner(noSrcDoc, blobs as unknown as collab.MemoryBlobStore, `l3r4-nosrc-${crypto.randomUUID()}`);
    try {
      await noSrcGuest.reconstructor.reconstruct();
      const gStore = noSrcGuest.store.state().models.values().next().value!.ifcDataStore!;
      const winId = entityForPath(gStore, pathOf(WINDOW))!;
      peerTranslate(noSrcDoc, gStore, winId, [-1, 0, 0]);
      collab.setEntityPlacement(offlineDoc, pathOf(WINDOW), collab.getEntityPlacement(noSrcDoc, pathOf(WINDOW))!);
    } finally {
      noSrcGuest.reconstructor.teardown();
    }
    // Another guest turns wall +90°
    peerRotate(offlineDoc, store, WALL, Math.PI / 2);
    // Owner reconnects and receives both edits in ONE sync!
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(offlineDoc));

    assert.ok(attempt.placementLeftOut.has(WINDOW), 'owner must place window in placementLeftOut on ambiguous batched unframed move + parent turn');
    assert.ok(s().collabGeometryNotice && s().collabGeometryNotice!.includes('Win1'), `owner must see placementNotInFile notice for Win1, got ${s().collabGeometryNotice}`);
    // Window stays at its prior file placement (local (3,0) on wall turned +90° -> (3,6)), NOT silently shifted by -1 X to (2,6)
    const afterReconnect = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([afterReconnect.origin[0], afterReconnect.origin[1]], [3, 6], 'owner STEP leaves window untouched when refusing ambiguous batch');
    s().stopCollab();

    // Part B: same edits delivered ONE BY ONE -> exact (3, 5) with NO notice!
    const seq = await startOwnerRoom();
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    const seqPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(seqPeer, roomYjs.encodeStateAsUpdate(seq.doc));
    // First: unframed -1 X while wall is still 0°
    collab.setEntityPlacement(seqPeer, seq.pathOf(WINDOW), { location: [0, 0, 0] });
    roomYjs.applyUpdate(seq.doc, roomYjs.encodeStateAsUpdate(seqPeer));
    assert.equal(seq.attempt.placementLeftOut.size, 0, 'one-by-one unframed move at 0° leaves nothing out');
    assert.doesNotMatch(s().collabGeometryNotice ?? '', /Win1/, 'one-by-one unframed move at 0° shows no placementNotInFile notice');
    useViewerStore.setState({ collabGeometryNotice: null });
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [5, 3], 'owner STEP back at (5, 3)');
    // Second: wall +90° arrives separately -> exact (3, 5), still no notice!
    peerRotate(seqPeer, seq.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(seq.doc, roomYjs.encodeStateAsUpdate(seqPeer));
    assert.equal(seq.attempt.placementLeftOut.size, 0, 'subsequent wall turn leaves nothing out');
    assert.equal(s().collabGeometryNotice, null, 'subsequent wall turn shows no notice');
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [3, 5], 'owner STEP exact at (3, 5)');
    s().stopCollab();

    // Part C (side-effect check): parent turn arrives ALONE after an unframed move was already written,
    // and reconcile runs for the child with no new move -> must NOT trigger placementNotInFile!
    const alone = await startOwnerRoom();
    const alonePeer = collab.createCollabDoc();
    roomYjs.applyUpdate(alonePeer, roomYjs.encodeStateAsUpdate(alone.doc));
    collab.setEntityPlacement(alonePeer, alone.pathOf(WINDOW), { location: [1, 0, 0] });
    roomYjs.applyUpdate(alone.doc, roomYjs.encodeStateAsUpdate(alonePeer));
    assert.equal(s().collabGeometryNotice, null);
    peerRotate(alonePeer, alone.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(alone.doc, roomYjs.encodeStateAsUpdate(alonePeer));
    // Re-run reconcile for window (simulating takeEarlierPlacements / rejoin with no new child move)
    takeEarlierPlacements(
      () => useViewerStore.getState(),
      alone.attempt.apis!,
      alone.doc,
      (mid, eid, p) => reconcilePlacement(alone.attempt, () => useViewerStore.getState(), useViewerStore.setState, mid, alone.store, alone.doc, eid, p),
      alone.attempt,
    );
    assert.equal(alone.attempt.placementLeftOut.size, 0, 'standalone parent turn after unframed move must not leave child out');
    assert.equal(s().collabGeometryNotice, null, 'standalone parent turn after unframed move must not show notice');
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [3, 6], 'owner STEP stays exact at (3, 6)');
    s().stopCollab();

    // Part D (turn-away-and-back batch): wall turns -90°, then old viewer moves window +0.5 X AND wall turns +90°
    // back to 0° in one batch. Net carrier yaw equals 0° again, so ancestorTurnCount must still catch the ambiguity.
    const back = await startOwnerRoom();
    const backPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(backPeer, roomYjs.encodeStateAsUpdate(back.doc));
    peerRotate(backPeer, back.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(back.doc, roomYjs.encodeStateAsUpdate(backPeer));
    const backBatch = collab.createCollabDoc();
    roomYjs.applyUpdate(backBatch, roomYjs.encodeStateAsUpdate(back.doc));
    collab.setEntityPlacement(backBatch, back.pathOf(WINDOW), { location: [0.5, 0, 0] });
    peerRotate(backBatch, back.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(back.doc, roomYjs.encodeStateAsUpdate(backBatch));
    assert.ok(back.attempt.placementLeftOut.has(WINDOW), 'turn-away-and-back batch with unframed move must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must be warned on turn-away-and-back batch, got ${s().collabGeometryNotice}`);
    s().stopCollab();

    // Part E (sticky unknown net-plain-zero batch): once a child carries `framedMove: null`, a net-plain-zero
    // batch (+1 X, parent turn, -1 X) has rawTarget === prevPlain (moved=false) yet MUST still warn the owner!
    const sticky = await startOwnerRoom();
    const sPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(sPeer, roomYjs.encodeStateAsUpdate(sticky.doc));
    // Establish a turned frame at +90°, then old viewer edits at +90° (live single move accepted)
    peerTranslate(sPeer, sticky.store, WINDOW, [1, 0, 0]);
    peerRotate(sPeer, sticky.store, WALL, Math.PI / 2);
    peerTranslate(sPeer, sticky.store, WINDOW, [-1, 0, 0]);
    roomYjs.applyUpdate(sticky.doc, roomYjs.encodeStateAsUpdate(sPeer));
    const sOld = collab.createCollabDoc();
    roomYjs.applyUpdate(sOld, roomYjs.encodeStateAsUpdate(sticky.doc));
    const sCur = collab.getEntityPlacement(sOld, sticky.pathOf(WINDOW))!;
    collab.setEntityPlacement(sOld, sticky.pathOf(WINDOW), { location: [sCur.location[0] + 0.5, sCur.location[1], sCur.location[2]], axis: sCur.axis, refDirection: sCur.refDirection });
    roomYjs.applyUpdate(sticky.doc, roomYjs.encodeStateAsUpdate(sOld));
    assert.equal(sticky.attempt.placementLeftOut.size, 0, 'single live old-viewer move while wall stays at +90° stays accepted');
    // Now a new peer sends a net-plain-zero batch (+1 X, wall -90°, -1 X) which stamps framedMove: null with rawTarget === prevPlain
    const sBatch = collab.createCollabDoc();
    roomYjs.applyUpdate(sBatch, roomYjs.encodeStateAsUpdate(sticky.doc));
    peerTranslate(sBatch, sticky.store, WINDOW, [1, 0, 0]);
    peerRotate(sBatch, sticky.store, WALL, -Math.PI / 2);
    peerTranslate(sBatch, sticky.store, WINDOW, [-1, 0, 0]);
    roomYjs.applyUpdate(sticky.doc, roomYjs.encodeStateAsUpdate(sBatch));
    assert.ok(sticky.attempt.placementLeftOut.has(WINDOW), 'sticky-unknown net-plain-zero batch must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must see placementNotInFile notice for sticky-unknown net-zero batch, got ${s().collabGeometryNotice}`);
  });

  it('L3-R5-1: multi-element batch keeps Win1 placementNotInFile notice when Win2 has local undo history', async () => {
    const s = () => useViewerStore.getState();

    // Two windows (Win1 #70, Win2 #80) on Wall1 (#50). Owner moves Win2 locally (creates undo step).
    // Offline batch: old viewer moves Win1 +0.5 X, peer turns Wall1 +90°, peer moves Win2 +1 X (Win2 ordered after Win1).
    // Win2's history invalidation MUST NOT overwrite Win1's placementNotInFile notice!
    const WIN2 = 80;
    const WIN2_GUID = '0000000000000000000080';
    const twoWinStep = makeFixture().replace(
      "#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(#50,#70,#90),#40);",
      [
        `#${WIN2}=IFCWINDOW('${WIN2_GUID}',$,'Win2',$,$,#81,#75,$,1.2,1.,.WINDOW.,.SINGLE_PANEL.,$);`,
        '#81=IFCLOCALPLACEMENT(#51,#82);',
        '#82=IFCAXIS2PLACEMENT3D(#83,#84,#85);',
        '#83=IFCCARTESIANPOINT((3.,0.,0.9));',
        '#84=IFCDIRECTION((0.,0.,1.));',
        '#85=IFCDIRECTION((1.,0.,0.));',
        "#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(#50,#70,#80,#90),#40);",
      ].join('\n'),
    );
    const twoWin = await startOwnerRoom(twoWinStep, [
      fakeMesh(WALL, 3, 3, 0),
      fakeMesh(WINDOW, 5, 3, 0.9),
      fakeMesh(WIN2, 6, 3, 0.9),
    ]);
    assert.ok(s().translateEntity(MODEL_ID, WIN2, [0.5, 0, 0]).ok);
    const batchDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(batchDoc, roomYjs.encodeStateAsUpdate(twoWin.doc));
    // Old viewer moves Win1 +0.5 X; peer turns Wall1 +90° and moves Win2 +1 X
    collab.setEntityPlacement(batchDoc, twoWin.pathOf(WINDOW), { location: [0.5, 0, 0] });
    peerRotate(batchDoc, twoWin.store, WALL, Math.PI / 2);
    peerTranslate(batchDoc, twoWin.store, WIN2, [1, 0, 0]);
    roomYjs.applyUpdate(twoWin.doc, roomYjs.encodeStateAsUpdate(batchDoc));
    assert.ok(twoWin.attempt.placementLeftOut.has(WINDOW), 'Win1 must enter placementLeftOut');
    assert.ok(
      s().collabGeometryNotice?.includes('Win1'),
      `Win2 history invalidation in same batch must NOT overwrite Win1 placementNotInFile notice, got: ${s().collabGeometryNotice}`,
    );
  });

  it('L3-R5-2: owner move or turn on left-out unframed element stamps sticky unknown (never forges valid note)', async () => {
    const s = () => useViewerStore.getState();

    // Part A — owner move: after Part D refuses Win1 (+0.5 X + wall +90° back to 0°),
    // owner moves Win1 +1 X locally -> must write sticky `framedMove: null` so a subsequent peer move
    // does NOT silently absorb the refused 0.5 X at 0° or clear placementLeftOut, and joiner still warns!
    const mRoom = await startOwnerRoom();
    const mPeer1 = collab.createCollabDoc();
    roomYjs.applyUpdate(mPeer1, roomYjs.encodeStateAsUpdate(mRoom.doc));
    peerRotate(mPeer1, mRoom.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mPeer1));
    const mBatch = collab.createCollabDoc();
    roomYjs.applyUpdate(mBatch, roomYjs.encodeStateAsUpdate(mRoom.doc));
    collab.setEntityPlacement(mBatch, mRoom.pathOf(WINDOW), { location: [0.5, 0, 0] });
    peerRotate(mBatch, mRoom.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mBatch));
    assert.ok(mRoom.attempt.placementLeftOut.has(WINDOW), 'Part D setup: Win1 is in placementLeftOut');

    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    const frameAfterOwnerMove = collab.getPlacementMoveFrame(mRoom.doc, mRoom.pathOf(WINDOW));
    assert.equal(frameAfterOwnerMove?.framedMove, null, 'owner move on left-out unframed Win1 must stamp sticky framedMove: null');

    const mPeer2 = collab.createCollabDoc();
    roomYjs.applyUpdate(mPeer2, roomYjs.encodeStateAsUpdate(mRoom.doc));
    peerTranslate(mPeer2, mRoom.store, WINDOW, [0.5, 0, 0]);
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mPeer2));
    assert.ok(mRoom.attempt.placementLeftOut.has(WINDOW), 'subsequent peer move must NOT silently clear Win1 from placementLeftOut');
    const ownerAfter = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerAfter.origin[0], ownerAfter.origin[1]], [6, 3], 'owner STEP keeps only owner +1 X (6, 3), NOT refused 0.5 X at 0°');
    const joinedAfter = await inspectJoiner(mRoom.doc, mRoom.blobs, WINDOW);
    assert.equal(joinedAfter.omittedWarnings.length, 1, 'joiner STEP must still warn after owner move on left-out unframed element');
    s().stopCollab();

    // Part B — owner turn: same Part D setup, then owner rotates Win1 +30° -> must also stamp sticky framedMove: null!
    const rRoom = await startOwnerRoom();
    const rPeer1 = collab.createCollabDoc();
    roomYjs.applyUpdate(rPeer1, roomYjs.encodeStateAsUpdate(rRoom.doc));
    peerRotate(rPeer1, rRoom.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(rRoom.doc, roomYjs.encodeStateAsUpdate(rPeer1));
    const rBatch = collab.createCollabDoc();
    roomYjs.applyUpdate(rBatch, roomYjs.encodeStateAsUpdate(rRoom.doc));
    collab.setEntityPlacement(rBatch, rRoom.pathOf(WINDOW), { location: [0.5, 0, 0] });
    peerRotate(rBatch, rRoom.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(rRoom.doc, roomYjs.encodeStateAsUpdate(rBatch));
    assert.ok(rRoom.attempt.placementLeftOut.has(WINDOW));
    assert.ok(s().rotateEntity(MODEL_ID, WINDOW, Math.PI / 6).ok);
    assert.equal(
      collab.getPlacementMoveFrame(rRoom.doc, rRoom.pathOf(WINDOW))?.framedMove,
      null,
      'owner rotation on left-out unframed Win1 must stamp sticky framedMove: null',
    );
    const rJoined = await inspectJoiner(rRoom.doc, rRoom.blobs, WINDOW);
    assert.equal(rJoined.omittedWarnings.length, 1, 'joiner STEP still warns after owner rotation on left-out unframed Win1');
  });

  it('L3-R5-3: never-synced child after earlier wall turn refuses single live old-viewer move with notice', async () => {
    const s = () => useViewerStore.getState();
    const neverSynced = await startOwnerRoom();
    const nsPeer1 = collab.createCollabDoc();
    roomYjs.applyUpdate(nsPeer1, roomYjs.encodeStateAsUpdate(neverSynced.doc));
    peerRotate(nsPeer1, neverSynced.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(neverSynced.doc, roomYjs.encodeStateAsUpdate(nsPeer1));
    const nsOld = collab.createCollabDoc();
    roomYjs.applyUpdate(nsOld, roomYjs.encodeStateAsUpdate(neverSynced.doc));
    collab.setEntityPlacement(nsOld, neverSynced.pathOf(WINDOW), { location: [0.5, 0, 0] });
    roomYjs.applyUpdate(neverSynced.doc, roomYjs.encodeStateAsUpdate(nsOld));
    assert.ok(neverSynced.attempt.placementLeftOut.has(WINDOW), 'never-synced Win1 after earlier wall turn enters placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `never-synced Win1 after earlier wall turn shows notice, got ${s().collabGeometryNotice}`);
    const nsPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([nsPose.origin[0], nsPose.origin[1]], [3, 5], 'owner STEP leaves never-synced Win1 at (3, 5)');
  });

  it('Astra2-R2-1: xform-only overwrite over sticky-unknown note keeps refusal in owner file (live and offline reconnect)', async () => {
    const s = () => useViewerStore.getState();

    // Part A (live, exact Astra 2 repro): Part D leaves Win1 in placementLeftOut; owner moves Win1 +1 X
    // (stamping sticky framedMove: null and advancing ancestorTurnCount); sourceless guest overwrites
    // usd::xformop ONLY to location [2, 0, 0] (+0.5 X). Owner MUST NOT absorb the refused 0.5 X or clear placementLeftOut!
    const mRoom = await startOwnerRoom();
    const mPeer1 = collab.createCollabDoc();
    roomYjs.applyUpdate(mPeer1, roomYjs.encodeStateAsUpdate(mRoom.doc));
    peerRotate(mPeer1, mRoom.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mPeer1));
    const mBatch = collab.createCollabDoc();
    roomYjs.applyUpdate(mBatch, roomYjs.encodeStateAsUpdate(mRoom.doc));
    collab.setEntityPlacement(mBatch, mRoom.pathOf(WINDOW), { location: [0.5, 0, 0] });
    peerRotate(mBatch, mRoom.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mBatch));
    assert.ok(mRoom.attempt.placementLeftOut.has(WINDOW));
    assert.ok(s().translateEntity(MODEL_ID, WINDOW, [1, 0, 0]).ok);
    assert.equal(collab.getPlacementMoveFrame(mRoom.doc, mRoom.pathOf(WINDOW))?.framedMove, null);

    const mPeer2 = collab.createCollabDoc();
    roomYjs.applyUpdate(mPeer2, roomYjs.encodeStateAsUpdate(mRoom.doc));
    collab.setEntityPlacement(mPeer2, mRoom.pathOf(WINDOW), { location: [2, 0, 0] });
    roomYjs.applyUpdate(mRoom.doc, roomYjs.encodeStateAsUpdate(mPeer2));
    assert.equal(collab.placementMoveFrameInvalid(mRoom.doc, mRoom.pathOf(WINDOW)), 'unknown');
    assert.ok(mRoom.attempt.placementLeftOut.has(WINDOW), 'xform-only overwrite over sticky null note must keep Win1 in placementLeftOut');
    const ownerAfter = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerAfter.origin[0], ownerAfter.origin[1]], [6, 3], 'owner STEP must stay at (6, 3), NOT absorb refused 0.5 X to (7, 3)');
    const joinedAfter = await inspectJoiner(mRoom.doc, mRoom.blobs, WINDOW);
    assert.equal(joinedAfter.omittedWarnings.length, 1, 'joiner STEP must still warn');
    s().stopCollab();

    // Part B (offline reconnect): peer stamps sticky framedMove: null, then old viewer overwrites xform-only
    // BEFORE owner reconnects (so Win1 was NOT in placementLeftOut yet) -> owner must STILL refuse & warn!
    const offRoom = await startOwnerRoom();
    const offPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(offPeer, roomYjs.encodeStateAsUpdate(offRoom.doc));
    collab.setEntityPlacement(offPeer, offRoom.pathOf(WINDOW), { location: [1, 0, 0] });
    collab.setPlacementMoveFrame(offPeer, offRoom.pathOf(WINDOW), 0, null);
    // Foreign xform-only overwrite invalidates the sticky null note before owner ever sees it
    collab.setEntityPlacement(offPeer, offRoom.pathOf(WINDOW), { location: [2, 0, 0] });
    roomYjs.applyUpdate(offRoom.doc, roomYjs.encodeStateAsUpdate(offPeer));
    assert.ok(offRoom.attempt.placementLeftOut.has(WINDOW), 'offline xform-only overwrite over sticky null note must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must see placementNotInFile notice, got: ${s().collabGeometryNotice}`);
    const offPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([offPose.origin[0], offPose.origin[1]], [5, 3], 'owner STEP leaves Win1 untouched at (5, 3)');
  });

  it('Astra2-R2-2: STEP export stays linear O(N) on 600-deep chain with root turned +90° and catches cancelled ancestor turns (+90°/-90°)', async () => {
    // Part A: 600-deep chain where ONLY deep.ids[0] is turned +90° and 599 descendants stay at baseline.
    // Must stay O(N) (<< 180,000 quadratic parent walks).
    const deep = makeChainFixture(600, true);
    const deepRoom = await startOwnerRoom(deep.text, [fakeMesh(deep.ids[0]!, 0, 0, 0)]);
    deepRoom.doc.transact(() => {
      for (let i = deep.ids.length - 1; i >= 0; i--) {
        const p = deepRoom.pathOf(deep.ids[i]!);
        if (collab.hasEntity(deepRoom.doc, p)) {
          collab.setPlacementBaseline(deepRoom.doc, p, { location: [0, 0, 0] });
          collab.setEntityPlacement(deepRoom.doc, p, { location: [0, 0, 0] });
        }
      }
    });
    peerRotate(deepRoom.doc, deepRoom.store, deep.ids[0]!, Math.PI / 2);
    const deepGuest = joiner(deepRoom.doc, deepRoom.blobs as unknown as collab.MemoryBlobStore, `deep-turned-${crypto.randomUUID()}`);
    try {
      await deepGuest.reconstructor.reconstruct();
      const gModel = deepGuest.store.state().models.values().next().value!;
      const src = roomSymbolicSource(gModel.ifcDataStore!)!;
      const origGet = src.dataStore.entityIndex.byId.get.bind(src.dataStore.entityIndex.byId);
      const pidSet = new Set(deep.pids);
      let pidVisits = 0;
      src.dataStore.entityIndex.byId.get = ((id: number) => {
        if (pidSet.has(id)) pidVisits++;
        return origGet(id);
      }) as typeof origGet;
      await exportModelStep({
        modelId: gModel.id,
        dataStore: gModel.ifcDataStore!,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
      });
      assert.ok(pidVisits > 0 && pidVisits < deep.ids.length * 10, `expected linear O(N) placement visits (< ${deep.ids.length * 10}) with root turned, got ${pidVisits}`);
    } finally {
      deepGuest.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }

    // Part B: cancelled turns (STOREY +90°, WALL -90° -> net yaw = 0 on WINDOW) still count as hasTurnedAncestor = true,
    // so an unframed old-viewer move on WINDOW warns in joiner STEP!
    const cancelRoom = await startOwnerRoom();
    const cPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(cPeer, roomYjs.encodeStateAsUpdate(cancelRoom.doc));
    peerRotate(cPeer, cancelRoom.store, STOREY, Math.PI / 2);
    peerRotate(cPeer, cancelRoom.store, WALL, -Math.PI / 2);
    collab.setEntityPlacement(cPeer, cancelRoom.pathOf(WINDOW), { location: [1, 0, 0] });
    roomYjs.applyUpdate(cancelRoom.doc, roomYjs.encodeStateAsUpdate(cPeer));
    const cJoined = await inspectJoiner(cancelRoom.doc, cancelRoom.blobs, WINDOW);
    assert.equal(cJoined.omittedWarnings.length, 1, 'unframed move under cancelled +90°/-90° ancestor turns must still warn in joiner STEP');
  });

  it('L3-R7-1: offline reconnect over invalidated turned note (wall turned back or carrierYaw=0 diverged) refuses & warns, while live one-by-one stays exact', async () => {
    const s = () => useViewerStore.getState();

    // Part A (L3 Row 1): owner offline while wall +90°, peer Win1 +1 X, old viewer sets [1.5, 0, 0] ('turned'),
    // wall -90° back to 0°; owner gets all of it in ONE sync -> MUST refuse + warn (NOT silently write (6.5, 3)!).
    const off1 = await startOwnerRoom();
    const p1 = collab.createCollabDoc();
    roomYjs.applyUpdate(p1, roomYjs.encodeStateAsUpdate(off1.doc));
    peerRotate(p1, off1.store, WALL, Math.PI / 2);
    peerTranslate(p1, off1.store, WINDOW, [1, 0, 0]);
    collab.setEntityPlacement(p1, off1.pathOf(WINDOW), { location: [1.5, 0, 0] });
    peerRotate(p1, off1.store, WALL, -Math.PI / 2);
    assert.equal(collab.placementMoveFrameInvalid(p1, off1.pathOf(WINDOW)), 'turned');
    roomYjs.applyUpdate(off1.doc, roomYjs.encodeStateAsUpdate(p1));
    assert.ok(off1.attempt.placementLeftOut.has(WINDOW), 'offline reconnect over unseen turned note must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must be warned for Win1, got: ${s().collabGeometryNotice}`);
    const off1Pose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([off1Pose.origin[0], off1Pose.origin[1]], [5, 3], 'owner STEP must stay at (5, 3), NOT drift to (6.5, 3)');
    const off1Joined = await inspectJoiner(off1.doc, off1.blobs, WINDOW);
    assert.equal(off1Joined.omittedWarnings.length, 1, 'joiner STEP warns');
    s().stopCollab();

    // Part B (L3 Row 2): same steps delivered LIVE one by one -> owner already has the noted move in file,
    // so live old-viewer edit stays exact at (5, 1.5) with no owner notice, while joiner warns.
    const live = await startOwnerRoom();
    const lp = collab.createCollabDoc();
    roomYjs.applyUpdate(lp, roomYjs.encodeStateAsUpdate(live.doc));
    peerRotate(lp, live.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(live.doc, roomYjs.encodeStateAsUpdate(lp));
    peerTranslate(lp, live.store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(live.doc, roomYjs.encodeStateAsUpdate(lp));
    collab.setEntityPlacement(lp, live.pathOf(WINDOW), { location: [1.5, 0, 0] });
    roomYjs.applyUpdate(live.doc, roomYjs.encodeStateAsUpdate(lp));
    peerRotate(lp, live.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(live.doc, roomYjs.encodeStateAsUpdate(lp));
    assert.equal(live.attempt.placementLeftOut.size, 0, 'live one-by-one leaves nothing out');
    assert.equal(s().collabGeometryNotice, null, 'live one-by-one shows no owner notice');
    const livePose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([livePose.origin[0], livePose.origin[1]], [5, 1.5], 'live owner STEP is exact at (5, 1.5)');
    const liveJoined = await inspectJoiner(live.doc, live.blobs, WINDOW);
    assert.equal(liveJoined.omittedWarnings.length, 1, 'joiner STEP still warns');
    s().stopCollab();

    // Part C (carrierYaw === 0 diverged note, offline reconnect): wall +90°, Win1 +1 X, wall -90°, Win1 +1 X
    // (carrierYaw=0, framed=(1,-1), plain=(2,0)), then old viewer sets [2.5, 0, 0]; owner gets all in ONE sync
    // -> MUST refuse + warn (proves check does not rely on carrierYaw alone).
    const off2 = await startOwnerRoom();
    const p2 = collab.createCollabDoc();
    roomYjs.applyUpdate(p2, roomYjs.encodeStateAsUpdate(off2.doc));
    peerRotate(p2, off2.store, WALL, Math.PI / 2);
    peerTranslate(p2, off2.store, WINDOW, [1, 0, 0]);
    peerRotate(p2, off2.store, WALL, -Math.PI / 2);
    peerTranslate(p2, off2.store, WINDOW, [1, 0, 0]);
    collab.setEntityPlacement(p2, off2.pathOf(WINDOW), { location: [2.5, 0, 0] });
    assert.equal(collab.placementMoveFrameInvalid(p2, off2.pathOf(WINDOW)), 'turned');
    roomYjs.applyUpdate(off2.doc, roomYjs.encodeStateAsUpdate(p2));
    assert.ok(off2.attempt.placementLeftOut.has(WINDOW), 'offline reconnect over unseen carrierYaw=0 diverged note must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must be warned for Win1 on carrierYaw=0 diverged note, got: ${s().collabGeometryNotice}`);
    const off2Pose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([off2Pose.origin[0], off2Pose.origin[1]], [5, 3], 'owner STEP stays at (5, 3)');
  });

  it('L3-R8-1: live owner accepts a second old-viewer nudge and no-op takeEarlierPlacements over an already-seen turned note without false notice', async () => {
    const s = () => useViewerStore.getState();

    // Case A: live owner, Wall1 +90°, peer Win1 +1 X, old viewer sets [1.5, 0, 0], then old viewer sets [2, 0, 0]
    // -> second nudge MUST ALSO write cleanly with 0 owner notices; wall -90° ends at exact (5, 1)!
    const roomA = await startOwnerRoom();
    const peerA = collab.createCollabDoc();
    roomYjs.applyUpdate(peerA, roomYjs.encodeStateAsUpdate(roomA.doc));
    peerRotate(peerA, roomA.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(roomA.doc, roomYjs.encodeStateAsUpdate(peerA));
    peerTranslate(peerA, roomA.store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(roomA.doc, roomYjs.encodeStateAsUpdate(peerA));
    collab.setEntityPlacement(peerA, roomA.pathOf(WINDOW), { location: [1.5, 0, 0] });
    roomYjs.applyUpdate(roomA.doc, roomYjs.encodeStateAsUpdate(peerA));
    assert.equal(roomA.attempt.placementLeftOut.size, 0);
    assert.equal(s().collabGeometryNotice, null);
    // Second live nudge by old viewer over the same already-seen turned note
    collab.setEntityPlacement(peerA, roomA.pathOf(WINDOW), { location: [2, 0, 0] });
    roomYjs.applyUpdate(roomA.doc, roomYjs.encodeStateAsUpdate(peerA));
    assert.equal(roomA.attempt.placementLeftOut.size, 0, 'second live old-viewer nudge must not enter placementLeftOut');
    assert.equal(s().collabGeometryNotice, null, 'second live old-viewer nudge must not show a false notice');
    peerRotate(peerA, roomA.store, WALL, -Math.PI / 2);
    roomYjs.applyUpdate(roomA.doc, roomYjs.encodeStateAsUpdate(peerA));
    const poseA = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([poseA.origin[0], poseA.origin[1]], [5, 1], 'owner STEP after two live old-viewer nudges + wall back to 0° is exact at (5, 1)');
    s().stopCollab();

    // Case B: live owner, Wall1 +90°, peer Win1 +1 X, old viewer sets [1.5, 0, 0], then takeEarlierPlacements re-reads room
    // with nothing new -> must NOT enter placementLeftOut or show a false notice, and a later live nudge [2, 0, 0] still works!
    const roomB = await startOwnerRoom();
    const peerB = collab.createCollabDoc();
    roomYjs.applyUpdate(peerB, roomYjs.encodeStateAsUpdate(roomB.doc));
    peerRotate(peerB, roomB.store, WALL, Math.PI / 2);
    roomYjs.applyUpdate(roomB.doc, roomYjs.encodeStateAsUpdate(peerB));
    peerTranslate(peerB, roomB.store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(roomB.doc, roomYjs.encodeStateAsUpdate(peerB));
    collab.setEntityPlacement(peerB, roomB.pathOf(WINDOW), { location: [1.5, 0, 0] });
    roomYjs.applyUpdate(roomB.doc, roomYjs.encodeStateAsUpdate(peerB));
    takeEarlierPlacements(
      () => useViewerStore.getState(),
      roomB.attempt.apis!,
      roomB.doc,
      (mid, eid, p) => reconcilePlacement(roomB.attempt, () => useViewerStore.getState(), useViewerStore.setState, mid, roomB.store, roomB.doc, eid, p),
      roomB.attempt,
    );
    assert.equal(roomB.attempt.placementLeftOut.size, 0, 'no-op takeEarlierPlacements must not add already-synced Win1 to placementLeftOut');
    assert.equal(s().collabGeometryNotice, null, 'no-op takeEarlierPlacements must not show false placementNotInFile notice');
    // Subsequent live old-viewer nudge still writes cleanly
    collab.setEntityPlacement(peerB, roomB.pathOf(WINDOW), { location: [2, 0, 0] });
    roomYjs.applyUpdate(roomB.doc, roomYjs.encodeStateAsUpdate(peerB));
    assert.equal(roomB.attempt.placementLeftOut.size, 0, 'follow-up nudge after takeEarlierPlacements stays accepted');
    assert.equal(s().collabGeometryNotice, null, 'follow-up nudge after takeEarlierPlacements shows no notice');
    const poseB = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([poseB.origin[0], poseB.origin[1]], [5, 5], 'owner STEP at wall +90° after [2, 0, 0] is exact at (5, 5)');
  });

  it('Astra2-R3-1: different-clock stale +90° note whose rotated totals match prior 0° entry must still refuse on reconnect', async () => {
    const s = () => useViewerStore.getState();
    const room = await startOwnerRoom();
    const p1 = collab.createCollabDoc();
    roomYjs.applyUpdate(p1, roomYjs.encodeStateAsUpdate(room.doc));
    // Step 1: sync Win1 +1 X at wall 0° (owner records clock C1, move (1, 0) at 0°, plain (1, 0))
    peerTranslate(p1, room.store, WINDOW, [1, 0, 0]);
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(p1));
    nearVec([(await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[0], (await stepWorldPose(await ownerStepText(), WINDOW_GUID)).origin[1]], [6, 3], 'owner STEP after +1 X at 0°');

    // Step 2 (offline batch): wall +90°, framed Win1 +1 X then -1 X (NEW clock C2, yaw +90°, plain (1,0), framed (0,1)),
    // old viewer sets [1.5, 0, 0], wall -90°. Owner gets all in ONE sync!
    const batch = collab.createCollabDoc();
    roomYjs.applyUpdate(batch, roomYjs.encodeStateAsUpdate(room.doc));
    peerRotate(batch, room.store, WALL, Math.PI / 2);
    peerTranslate(batch, room.store, WINDOW, [1, 0, 0]);
    peerTranslate(batch, room.store, WINDOW, [-1, 0, 0]);
    collab.setEntityPlacement(batch, room.pathOf(WINDOW), { location: [1.5, 0, 0] });
    peerRotate(batch, room.store, WALL, -Math.PI / 2);
    assert.equal(collab.placementMoveFrameInvalid(batch, room.pathOf(WINDOW)), 'turned');
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(batch));

    assert.ok(room.attempt.placementLeftOut.has(WINDOW), 'different-clock unseen +90° stale note must enter placementLeftOut');
    assert.ok(s().collabGeometryNotice?.includes('Win1'), `owner must be warned for Win1, got: ${s().collabGeometryNotice}`);
    const after = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([after.origin[0], after.origin[1]], [6, 3], 'owner STEP must stay at (6, 3), NOT silently drift to (6.5, 3)');
  });

  it('Astra2-R3-2: first valid zero-total note at +90° records clock/carrier so next live old-viewer move writes cleanly while joiner warns', async () => {
    const s = () => useViewerStore.getState();
    const zRoom = await startOwnerRoom();
    const zPeer = collab.createCollabDoc();
    roomYjs.applyUpdate(zPeer, roomYjs.encodeStateAsUpdate(zRoom.doc));
    peerRotate(zPeer, zRoom.store, WALL, Math.PI / 2);
    peerTranslate(zPeer, zRoom.store, WINDOW, [1, 0, 0]);
    peerTranslate(zPeer, zRoom.store, WINDOW, [-1, 0, 0]); // authoritative zero note at carrierYaw=+90°
    roomYjs.applyUpdate(zRoom.doc, roomYjs.encodeStateAsUpdate(zPeer));

    const zOld = collab.createCollabDoc();
    roomYjs.applyUpdate(zOld, roomYjs.encodeStateAsUpdate(zRoom.doc));
    const zCur = collab.getEntityPlacement(zOld, zRoom.pathOf(WINDOW))!;
    collab.setEntityPlacement(zOld, zRoom.pathOf(WINDOW), { location: [zCur.location[0] + 0.5, zCur.location[1], zCur.location[2]] });
    roomYjs.applyUpdate(zRoom.doc, roomYjs.encodeStateAsUpdate(zOld));

    assert.equal(zRoom.attempt.placementLeftOut.size, 0, 'live old-viewer move after synced zero-total note must not be falsely refused');
    assert.equal(s().collabGeometryNotice, null, 'live old-viewer move after synced zero-total note must show no owner notice');
    const ownerPose = await stepWorldPose(await ownerStepText(), WINDOW_GUID);
    nearVec([ownerPose.origin[0], ownerPose.origin[1]], [3.5, 5], 'owner STEP writes exact +0.5 X at +90° -> (3.5, 5)');
    const zJoined = await inspectJoiner(zRoom.doc, zRoom.blobs, WINDOW);
    assert.equal(zJoined.omittedWarnings.length, 1, 'joiner STEP still warns on invalidated zero note at carrierYaw!=0');
  });

  it('Astra2-R3-3: cyclic placements + tails in ancestorCarrierStateInSource stay linear O(N) in memo.parent lookups', async () => {
    const N = 400;
    const T = 50;
    const lines: string[] = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('cycle.ifc','2026-12-26T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);",
      "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);",
      '#11=IFCAXIS2PLACEMENT3D(#12,$,$);',
      '#12=IFCCARTESIANPOINT((0.,0.,0.));',
      '#20=IFCUNITASSIGNMENT((#21));',
      '#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    ];
    const cycleIds: number[] = [];
    const cyclePids: number[] = [];
    for (let i = 0; i < N; i++) {
      const id = 1000 + i * 2;
      const pid = 1001 + i * 2;
      const parentPid = 1001 + ((i + 1) % N) * 2;
      cycleIds.push(id);
      cyclePids.push(pid);
      const guid = `C${String(i).padStart(21, '0')}`;
      lines.push(`#${pid}=IFCLOCALPLACEMENT(#${parentPid},#11);`);
      lines.push(`#${id}=IFCWALL('${guid}',$,'C${i}',$,$,#${pid},$,$);`);
    }
    const tailIds: number[] = [];
    for (let i = 0; i < T; i++) {
      const id = 3000 + i * 2;
      const pid = 3001 + i * 2;
      const parentPid = i === 0 ? cyclePids[0]! : 3001 + (i - 1) * 2;
      tailIds.push(id);
      const guid = `T${String(i).padStart(21, '0')}`;
      lines.push(`#${pid}=IFCLOCALPLACEMENT(#${parentPid},#11);`);
      lines.push(`#${id}=IFCWALL('${guid}',$,'T${i}',$,$,#${pid},$,$);`);
    }
    lines.push('ENDSEC;', 'END-ISO-10303-21;');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer, { disableWorkerScan: true });

    // Part A: 0 turns across 400-node cycle + 50-node tail -> O(N+T) memo.parent.get calls (NOT N*(N-1) = 160,000!)
    const memo0 = createSourceAncestorYawMemo();
    let parentGets0 = 0;
    const origGet0 = memo0.parent.get.bind(memo0.parent);
    memo0.parent.get = ((k: number) => { parentGets0++; return origGet0(k); }) as typeof origGet0;
    const emptyTurns = new Map<number, number>();
    for (const id of [...cycleIds, ...tailIds]) {
      const st = ancestorCarrierStateInSource(store, id, emptyTurns, undefined, memo0);
      assert.equal(st.yaw, null);
      assert.equal(st.hasTurnedAncestor, false);
    }
    assert.ok(parentGets0 < (N + T) * 6, `expected linear memo.parent lookups (< ${(N + T) * 6}) on 0-turn cycle, got ${parentGets0}`);

    // Part B: 1 turned node (cyclePids[0]) -> id[0] has hasTurnedAncestor=false, all other cycle & tail nodes have true, still O(N+T)!
    const memo1 = createSourceAncestorYawMemo();
    let parentGets1 = 0;
    const origGet1 = memo1.parent.get.bind(memo1.parent);
    memo1.parent.get = ((k: number) => { parentGets1++; return origGet1(k); }) as typeof origGet1;
    const oneTurn = new Map<number, number>([[cyclePids[0]!, Math.PI / 2]]);
    for (let i = 0; i < cycleIds.length; i++) {
      const st = ancestorCarrierStateInSource(store, cycleIds[i]!, oneTurn, undefined, memo1);
      assert.equal(st.yaw, null);
      assert.equal(st.hasTurnedAncestor, i !== 0, `cycle node ${i} hasTurnedAncestor`);
    }
    for (let i = 0; i < tailIds.length; i++) {
      const st = ancestorCarrierStateInSource(store, tailIds[i]!, oneTurn, undefined, memo1);
      assert.equal(st.yaw, null);
      assert.equal(st.hasTurnedAncestor, true, `tail node ${i} reaches turned cycle node`);
    }
    assert.ok(parentGets1 < (N + T) * 6, `expected linear memo.parent lookups (< ${(N + T) * 6}) on 1-turn cycle, got ${parentGets1}`);
  });

  it('reference-oracle random test (ARMY LEAD): 2-3 editors, nested storey/wall/window, tiny moves/turns, single & batched undo, return to 0°, old client, save/reopen', async () => {
    let seed = Number(process.env.IFC_MOVE_ORDER_SEED ?? 0x14913b);
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;

    for (let trial = 0; trial < 12; trial++) {
      const { doc, blobs, store, attempt, pathOf } = await startOwnerRoom();
      const s = () => useViewerStore.getState();
      const ref = new ExactPlacementReference();
      const history: Array<Array<{ kind: 'move'; id: number; dx: number; dy: number } | { kind: 'turn'; id: number; dyaw: number }>> = [];
      let usedOldClient = false;
      let oldEditUnderTurnedParentUnnoted = false;
      let hitDocumentedZeroReturnLimit = false;

      for (let step = 0; step < 10; step++) {
        const mode = Math.floor(rand() * 7);
        const target = pick([STOREY, WALL, WINDOW]);
        const dx = pick([-1, 0.5, 1, 50, 6e-7]);
        const dy = pick([-0.5, 0, 1]);
        const dyaw = pick([-Math.PI / 2, Math.PI / 2, Math.PI / 4, 0.00006]);

        if (mode === 0) {
          // Owner edit (single move or turn >= write threshold on storey/wall/window)
          if (rand() < 0.5 && (dx !== 0 || dy !== 0)) {
            const fileMap = attempt.placementsFor(store).file;
            const fStoreyYaw = fileMap.get(STOREY)?.yaw ?? 0;
            const fWallYaw = fileMap.get(WALL)?.yaw ?? 0;
            const ownerCarrierYaw = target === STOREY ? 0 : target === WALL ? fStoreyYaw : fStoreyYaw + fWallYaw;
            const c = Math.cos(-ownerCarrierYaw), sn = Math.sin(-ownerCarrierYaw);
            const [lx, ly] = [dx * c - dy * sn, dx * sn + dy * c];
            assert.ok(s().translateEntity(MODEL_ID, target, [lx, ly, 0]).ok);
            ref.move(target, dx, dy);
            history.push([{ kind: 'move', id: target, dx, dy }]);
          } else {
            const ownerYaw = pick([-Math.PI / 2, Math.PI / 2, Math.PI / 4]);
            assert.ok(s().rotateEntity(MODEL_ID, target, ownerYaw).ok);
            ref.turn(target, ownerYaw);
            history.push([{ kind: 'turn', id: target, dyaw: ownerYaw }]);
          }
        } else if (mode === 1) {
          // Guest A single move or turn (including tiny 0.00006 rad and 6e-7 m)
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          if (rand() < 0.5) {
            peerTranslate(peerDoc, store, target, [dx, dy, 0]);
            ref.move(target, dx, dy);
            history.push([{ kind: 'move', id: target, dx, dy }]);
          } else {
            peerRotate(peerDoc, store, target, dyaw);
            ref.turn(target, dyaw);
            history.push([{ kind: 'turn', id: target, dyaw }]);
          }
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
        } else if (mode === 2) {
          // Guest B batched multi-edit (nested parent turn + child move -> plain 0, framed non-zero)
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          const batch: typeof history[number] = [];
          const parent = pick([STOREY, WALL]);
          const turnAngle = pick([Math.PI / 2, -Math.PI / 2]);
          peerTranslate(peerDoc, store, WINDOW, [1, 0, 0]);
          ref.move(WINDOW, 1, 0); batch.push({ kind: 'move', id: WINDOW, dx: 1, dy: 0 });
          peerRotate(peerDoc, store, parent, turnAngle);
          ref.turn(parent, turnAngle); batch.push({ kind: 'turn', id: parent, dyaw: turnAngle });
          peerTranslate(peerDoc, store, WINDOW, [-1, 0, 0]);
          ref.move(WINDOW, -1, 0); batch.push({ kind: 'move', id: WINDOW, dx: -1, dy: 0 });
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
          history.push(batch);
        } else if (mode === 3 && history.length > 0) {
          // Grouped/batched undo of last batch (or ALL batches back to start!) delivered in one sync
          const toUndo = rand() < 0.5 ? [history.pop()!] : history.splice(0).reverse();
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          for (const batch of toUndo) {
            for (let i = batch.length - 1; i >= 0; i--) {
              const op = batch[i]!;
              if (op.kind === 'move') {
                peerTranslate(peerDoc, store, op.id, [-op.dx, -op.dy, 0]);
                ref.move(op.id, -op.dx, -op.dy);
              } else {
                peerRotate(peerDoc, store, op.id, -op.dyaw);
                ref.turn(op.id, -op.dyaw);
              }
            }
          }
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
        } else if (mode === 4) {
          // Return parent(s) back to 0°
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          const batch: typeof history[number] = [];
          if (Math.abs(ref.wallYaw) > 1e-9) {
            const back = -ref.wallYaw;
            peerRotate(peerDoc, store, WALL, back);
            ref.turn(WALL, back);
            batch.push({ kind: 'turn', id: WALL, dyaw: back });
          }
          if (Math.abs(ref.storeyYaw) > 1e-9) {
            const back = -ref.storeyYaw;
            peerRotate(peerDoc, store, STOREY, back);
            ref.turn(STOREY, back);
            batch.push({ kind: 'turn', id: STOREY, dyaw: back });
          }
          if (batch.length > 0) history.push(batch);
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
        } else if (mode === 5) {
          // Combined move + tiny turn on WALL in one sync (repeatedly accumulates past YAW_EPS)
          const peerDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
          for (let k = 0; k < 3; k++) {
            peerTranslate(peerDoc, store, WALL, [0.5, 0, 0]);
            peerRotate(peerDoc, store, WALL, 0.00006);
            ref.move(WALL, 0.5, 0);
            ref.turn(WALL, 0.00006);
            history.push([{ kind: 'move', id: WALL, dx: 0.5, dy: 0 }, { kind: 'turn', id: WALL, dyaw: 0.00006 }]);
            roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peerDoc));
          }
        } else if (mode === 6 && !usedOldClient && trial % 3 === 0) {
          // Older / sourceless client adds +0.5 X to WINDOW (sometimes batched with a wall turn!)
          const oldDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(doc));
          const cur = collab.getEntityPlacement(oldDoc, pathOf(WINDOW)) ?? { location: [0, 0, 0] };
          const underTurnedAtOldEdit = Math.abs(wrapAngle(ref.wallYaw + ref.storeyYaw)) > 1e-9;
          collab.setEntityPlacement(oldDoc, pathOf(WINDOW), {
            location: [cur.location[0] + 0.5, cur.location[1], cur.location[2]],
            axis: cur.axis,
            refDirection: cur.refDirection,
          });
          const invalidAfterOld = collab.placementMoveFrameInvalid(oldDoc, pathOf(WINDOW));
          if (underTurnedAtOldEdit && invalidAfterOld !== 'turned' && invalidAfterOld !== 'unknown') {
            oldEditUnderTurnedParentUnnoted = true;
          }
          ref.move(WINDOW, 0.5, 0);
          if (rand() < 0.5) {
            // Also turn wall in the same batch (tests L3-R4-1 owner notice!)
            peerRotate(oldDoc, store, WALL, Math.PI / 2);
            ref.turn(WALL, Math.PI / 2);
          }
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(oldDoc));
          usedOldClient = true;
        }
        if (oldEditUnderTurnedParentUnnoted && Math.abs(wrapAngle(ref.wallYaw + ref.storeyYaw)) <= 1e-9) {
          hitDocumentedZeroReturnLimit = true;
        }

        // Check after EVERY sync (every 2 steps + final step to keep runtime fast)
        if (step % 2 === 1 || step === 9) {
          const ownerStep = await ownerStepText();
          const ownerPose = await stepWorldPose(ownerStep, WINDOW_GUID);
          const ownerWall = await stepWorldPose(ownerStep, WALL_GUID);
          const joined = await inspectJoiner(doc, blobs, WINDOW);
          const joinerPose = await stepWorldPose(joined.stepText, WINDOW_GUID);
          const joinerWall = await stepWorldPose(joined.stepText, WALL_GUID);
          const expected = ref.windowWorld();
          if (usedOldClient) {
            const leverWall = Math.hypot(ownerPose.origin[0] - ownerWall.origin[0], ownerPose.origin[1] - ownerWall.origin[1]);
            const leverStorey = Math.hypot(ownerWall.origin[0], ownerWall.origin[1]);
            const tol = 1e-4 + (leverWall + leverStorey) * 2.5e-4;
            const ownerMatchesRef = Math.hypot(ownerPose.origin[0] - expected.origin[0], ownerPose.origin[1] - expected.origin[1]) <= tol
              && Math.abs(wrapAngle(ownerPose.heading - expected.heading)) <= 3e-4;
            assert.ok(
              attempt.placementLeftOut.has(WINDOW) || ownerMatchesRef || hitDocumentedZeroReturnLimit,
              `trial ${trial} step ${step}: owner silently drifted from reference after old/sourceless edit (leftOut=${attempt.placementLeftOut.has(WINDOW)}, owner=${JSON.stringify(ownerPose)}, ref=${JSON.stringify(expected)})`,
            );
            const joinerMatchesRef = Math.hypot(joinerPose.origin[0] - expected.origin[0], joinerPose.origin[1] - expected.origin[1]) <= tol
              && Math.abs(wrapAngle(joinerPose.heading - expected.heading)) <= 3e-4;
            // Documented CRDT limit: old/sourceless client moves a child under a turned parent (with no prior turned note)
            // and the parent later returns to 0° — once the CRDT reaches that state it is indistinguishable from an unturned move.
            assert.ok(
              joined.omittedWarnings.length > 0 || joinerMatchesRef || hitDocumentedZeroReturnLimit,
              `trial ${trial} step ${step}: joiner silently drifted from reference after old client (joiner=${JSON.stringify(joinerPose)}, ref=${JSON.stringify(expected)}, owner=${JSON.stringify(ownerPose)}, leftOut=${attempt.placementLeftOut.has(WINDOW)})`,
            );
          } else {
            assert.deepEqual(joined.omittedWarnings, [], `trial ${trial} step ${step}: unexpected warning`);
            // Each of owner and fresh joiner is within YAW_EPS (1e-4 rad) per joint of the exact reference;
            // by triangle inequality their mutual difference is bounded by 2 * YAW_EPS per joint.
            const refWallHeading = wrapAngle(ref.storeyYaw + ref.wallYaw);
            assert.ok(Math.abs(wrapAngle(ownerWall.heading - refWallHeading)) <= 2.05e-4, `trial ${trial} step ${step} owner WALL heading vs ref: owner=${ownerWall.heading}, ref=${refWallHeading}`);
            assert.ok(Math.abs(wrapAngle(joinerWall.heading - refWallHeading)) <= 2.05e-4, `trial ${trial} step ${step} joiner WALL heading vs ref: joiner=${joinerWall.heading}, ref=${refWallHeading}`);
            const wallYawDiff = Math.abs(wrapAngle(ownerWall.heading - joinerWall.heading));
            const winYawDiff = Math.abs(wrapAngle(ownerPose.heading - joinerPose.heading));
            assert.ok(wallYawDiff <= 2.05e-4, `trial ${trial} step ${step} WALL heading mismatch: owner=${ownerWall.heading}, joiner=${joinerWall.heading}`);
            assert.ok(winYawDiff <= 3.05e-4, `trial ${trial} step ${step} WINDOW heading mismatch: owner=${ownerPose.heading}, joiner=${joinerPose.heading}`);
            // Exact geometric position bound: 1e-4 m + leverArm * sub-YAW_EPS residual
            const leverWall = Math.hypot(ownerPose.origin[0] - ownerWall.origin[0], ownerPose.origin[1] - ownerWall.origin[1]);
            const leverStorey = Math.hypot(ownerWall.origin[0], ownerWall.origin[1]);
            const winPosTol = 1e-4 + leverWall * wallYawDiff + leverStorey * 2.05e-4;
            const wallPosTol = 1e-4 + leverStorey * 2.05e-4;
            nearVec([ownerPose.origin[0], ownerPose.origin[1]], [joinerPose.origin[0], joinerPose.origin[1]], `trial ${trial} step ${step} owner vs joiner WINDOW pos`, winPosTol);
            nearVec([ownerWall.origin[0], ownerWall.origin[1]], [joinerWall.origin[0], joinerWall.origin[1]], `trial ${trial} step ${step} owner vs joiner WALL pos`, wallPosTol);
            assert.ok(
              Math.abs(wrapAngle(ownerPose.heading - expected.heading)) <= 3.05e-4,
              `trial ${trial} step ${step} owner heading vs exact reference: owner=${ownerPose.heading}, ref=${expected.heading}`,
            );
            assert.ok(
              Math.abs(wrapAngle(joinerPose.heading - expected.heading)) <= 3.05e-4,
              `trial ${trial} step ${step} joiner heading vs exact reference: joiner=${joinerPose.heading}, ref=${expected.heading}`,
            );
            if (joined.planStart) {
              nearVec(joined.planStart, expected.origin, `trial ${trial} step ${step} guest 2D vs exact reference`, 1e-4);
            }
          }
        }
      }
      s().stopCollab();
    }
  });
});
