/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `requestRemesh` end to end in the store (#6232 WP1), with a scripted
 * worker in place of the wasm one. The real store runs: a wall authored by
 * `addWall`, resized by `resizeWall`, undone by `undo`. What the worker is
 * sent is checked against the model (targets, frame, a parseable subgraph);
 * what it answers is checked in `geometryResult` and `pendingMeshEdits`.
 * Mesh parity with the load is `scripts/lib/wasm-remesh-contracts.mjs`.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { RemeshRequest, RemeshResult, StyleWire } from '@ifc-lite/geometry/remesh';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { getToasts } from '@/components/ui/toast-store';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { capturePreAlignment } from '@/hooks/ingest/federationRealign';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { convergeFederationRtcFrame } from '@/hooks/ingest/federationRtcRebase';
import { createModelFinalizer, type ModelFinalizerContext } from '@/hooks/ingest/modelFinalize';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { whenSceneSettled } from '@/lib/scene-settled';
import { prepareNativeAlignmentGeometry } from '@/lib/element-transform/prepare-alignment';
import { disposeRemeshClient, requestRemesh, setRemeshClientFactory, watchModelUnloads, type RemeshClientLike } from './remesh-service';

const MODEL_ID = 'ifc';
const STOREY = 40;
const FRAME = { x: 100, y: 200, z: 0, needsShift: true };
const FIXTURE = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#21);
#70=IFCRELAGGREGATES('0kTvXnbbzCWw8lcMd1dR4o',$,$,$,#1,(#40));
ENDSEC;
END-ISO-10303-21;
`;

interface Call { request: RemeshRequest; resolve: (result: RemeshResult) => void; reject: (error: Error) => void }

class ScriptedClient implements RemeshClientLike {
  alive = true;
  readonly calls: Call[] = [];
  remesh(request: RemeshRequest): Promise<RemeshResult> {
    return new Promise((resolve, reject) => this.calls.push({ request, resolve, reject }));
  }
  styleWire(): Promise<StyleWire> {
    return Promise.resolve({
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
    });
  }
  setConfig(): void {}
  dispose(): void { this.alive = false; }
}

let clients: ScriptedClient[] = [];

function mesh(expressId: number, x: number): MeshData {
  return {
    expressId, ifcType: 'IfcWall',
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.5, 0.5, 0.5, 1],
  } as MeshData;
}

const answer = (meshes: MeshData[]): RemeshResult => ({ meshes, csgFailures: 0, ms: { prepass: 1, produce: 1 } });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function seed(frame: typeof FRAME | null = FRAME): Promise<void> {
  const bytes = new TextEncoder().encode(FIXTURE);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const geometry = {
    meshes: [], totalTriangles: 0, totalVertices: 0,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      hasLargeCoordinates: false,
      ...(frame ? { wasmRtcFrame: frame } : {}),
    },
  } as unknown as GeometryResult;
  const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore, geometryResult: geometry } as unknown as FederatedModel;
  useViewerStore.setState({
    ...fixtureModels(model),
    editEnabled: true,
    geometryResult: geometry,
    mutationViews: new Map([[MODEL_ID, new MutablePropertyView(dataStore.properties || null, MODEL_ID)]]),
    storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
    removedNewEntities: new Map(), removedMeshes: new Map(),
    pendingMeshRemovals: null, pendingMeshEdits: null, geometryContentVersion: 0, mutationVersion: 0,
  });
}

/**
 * Author a wall and let its creation re-mesh land (an add re-meshes what it
 * creates, #6232), so each test starts from a wall with a mesh and a worker
 * with no calls.
 */
async function addWall(): Promise<number> {
  const wall = useViewerStore.getState().addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.25, Height: 2.8 });
  assert.ok('expressId' in wall);
  await flush();
  for (const client of clients) {
    for (const call of client.calls.splice(0)) call.resolve(answer([mesh(wall.expressId, 0)]));
  }
  await flush();
  return wall.expressId;
}

function wallMeshes(id: number): MeshData[] {
  return (useViewerStore.getState().models.get(MODEL_ID)?.geometryResult?.meshes ?? []).filter((m) => m.expressId === id);
}

describe('requestRemesh (#6232)', () => {
  beforeEach(async () => {
    clients = [];
    setRemeshClientFactory(async () => {
      const client = new ScriptedClient();
      clients.push(client);
      return client;
    });
    await seed();
  });
  afterEach(() => setRemeshClientFactory(null));

  it('a resize sends the wall to the worker in the load frame and swaps its mesh in', async () => {
    const wall = await addWall();
    const authored = wallMeshes(wall);
    useViewerStore.getState().resizeWall(MODEL_ID, wall, [-1, 0, 0], [5, 0, 0]);
    await flush();
    const [call] = clients[0].calls;
    assert.deepEqual([...call.request.targets], [wall]);
    assert.deepEqual(call.request.frame, FRAME);
    const text = new TextDecoder().decode(call.request.buffer);
    assert.match(text, new RegExp(`#${wall}=IFCWALL\\(`));
    // The resize's own edit is in the buffer: the new start point.
    assert.match(text, /IFCCARTESIANPOINT\(\(-1\.,0\.,0\.\)\)/);

    call.resolve(answer([mesh(wall, 7)]));
    await flush();
    const meshes = wallMeshes(wall);
    assert.equal(meshes.length, 1);
    assert.notEqual(meshes[0], authored[0]);
    assert.equal(meshes[0].positions[0], 7);
    const edits = useViewerStore.getState().pendingMeshEdits;
    assert.ok(edits?.ids.has(wall));
    assert.equal(edits?.tick, useViewerStore.getState().geometryUpdateTick);
  });

  it('drops a result a later request for the same element superseded', async () => {
    const wall = await addWall();
    const first = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    // An edit in between: an identical request with no edit in between shares the first.
    useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
    const second = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    const [older, newer] = clients[0].calls;
    newer.resolve(answer([mesh(wall, 2)]));
    assert.equal((await second).status, 'applied');
    older.resolve(answer([mesh(wall, 1)]));
    assert.equal((await first).status, 'stale');
    assert.equal(wallMeshes(wall)[0].positions[0], 2, 'the newer mesh stays');
  });

  it('drops a result for an element deleted while it was meshed', async () => {
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    useViewerStore.getState().removeEntity(MODEL_ID, wall);
    clients[0].calls[0].resolve(answer([mesh(wall, 1)]));
    assert.equal((await pending).status, 'stale');
    assert.equal(wallMeshes(wall).length, 0);
  });

  it('undo and redo of a resize re-mesh the wall from the restored data', async () => {
    const wall = await addWall();
    useViewerStore.getState().resizeWall(MODEL_ID, wall, [-1, 0, 0], [5, 0, 0]);
    await flush();
    clients[0].calls[0].resolve(answer([mesh(wall, 1)]));
    await flush();

    useViewerStore.getState().undo(MODEL_ID);
    await flush();
    assert.equal(clients[0].calls.length, 2, 'undo re-meshes');
    const undone = new TextDecoder().decode(clients[0].calls[1].request.buffer);
    assert.doesNotMatch(undone, /IFCCARTESIANPOINT\(\(-1\.,0\.,0\.\)\)/, 'the undone start point is gone');

    useViewerStore.getState().redo(MODEL_ID);
    await flush();
    assert.equal(clients[0].calls.length, 3, 'redo re-meshes');
    assert.match(new TextDecoder().decode(clients[0].calls[2].request.buffer), /IFCCARTESIANPOINT\(\(-1\.,0\.,0\.\)\)/);
  });

  it('a dead worker is reported and replaced by the next request', async () => {
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    clients[0].alive = false;
    clients[0].calls[0].reject(new Error('Re-mesh worker failed: boom'));
    const outcome = await pending;
    assert.equal(outcome.status, 'failed');
    const next = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    assert.equal(clients.length, 2, 'a new worker is started');
    clients[1].calls[0].resolve(answer([mesh(wall, 3)]));
    assert.equal((await next).status, 'applied');
  });

  it('unloading a model terminates the worker', async () => {
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    clients[0].calls[0].resolve(answer([mesh(wall, 1)]));
    assert.equal((await pending).status, 'applied');
    const unwatch = watchModelUnloads(useViewerStore.subscribe);
    try {
      useViewerStore.setState({ models: new Map() });
      await flush();
      assert.equal(clients[0].alive, false, 'the idle worker is gone with the model');
    } finally {
      unwatch();
    }
  });

  it('a request cut off by that termination is sent again, not reported as a failure', async () => {
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    // Another model unloaded: the worker goes, and its in-flight request rejects.
    disposeRemeshClient();
    clients[0].calls[0].reject(new Error('RemeshClient is disposed'));
    await flush();
    assert.equal(clients.length, 2, 'a new worker is started');
    clients[1].calls[0].resolve(answer([mesh(wall, 4)]));
    assert.equal((await pending).status, 'applied');
    assert.equal(wallMeshes(wall)[0].positions[0], 4);
  });

  it('refuses a model loaded without a wasm frame, and a colour-merged mesh', async () => {
    await seed(null);
    const wall = await addWall();
    assert.deepEqual(await requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape'), { status: 'refused', reason: 'noFrame' });

    await seed();
    const merged = await addWall();
    const host = wallMeshes(merged)[0];
    host.entityIds = new Uint32Array(host.positions.length / 3).fill(merged);
    host.entityIds[0] = 999_999;
    assert.deepEqual(await requestRemesh(useViewerStore.getState, MODEL_ID, [merged], 'shape'), { status: 'refused', reason: 'colourMerged' });
    assert.equal(clients.flatMap((c) => c.calls).length, 0, 'nothing was sent to a worker');
  });

  /*
   * An aligned model's re-meshed element lands in the frame its other meshes
   * were re-baked into (#9229). "Make anchor" pins another anchor but moves
   * no mesh until a re-align.
   */
  it('a re-mesh after pinning another anchor stays in the frame the meshes were aligned into; a re-align moves it (#9229)', async () => {
    const crs = { id: 3, name: 'EPSG:2056', verticalDatum: 'EPSG:5729', mapUnitScale: 1 } as ProjectedCRS;
    const georeference = (store: object, eastings: number) => Object.assign(store, { lengthUnitScale: 1,
      georeferencing: { hasGeoreference: true, projectedCRS: crs, mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3,
        eastings, northings: 1_200_000, orthogonalHeight: 400, xAxisAbscissa: 1, xAxisOrdinate: 0,
        factorX: 1, factorY: 1, factorZ: 1 } as MapConversion } });
    const frameModel = (id: string, idOffset: number, eastings: number, loadedAt: number) => {
      const model = Object.assign(fixtureModel(id, { idOffset }), { loadedAt });
      model.geometryResult = { meshes: [], totalTriangles: 0, totalVertices: 0,
        coordinateInfo: structuredClone(useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!.coordinateInfo) };
      georeference(model.ifcDataStore!, eastings);
      return model;
    };
    // `ifc` (10 m east of `anchor`) was aligned into `anchor` on load; `third` lies 100 m east.
    const ifc = useViewerStore.getState().models.get(MODEL_ID)!;
    georeference(ifc.ifcDataStore!, 2_600_010);
    const anchor = Object.assign(frameModel('anchor', 1_000_000, 2_600_000, 1), { federationAlignmentStatus: 'anchor' as const });
    const third = frameModel('third', 2_000_000, 2_600_100, 3);
    useViewerStore.setState({ models: new Map<string, FederatedModel>([[MODEL_ID, { ...ifc, loadedAt: 2,
      federationAlignmentStatus: 'same-crs', preAlignment: capturePreAlignment(ifc.geometryResult!) }],
    ['anchor', anchor], ['third', third]]), georefMutations: new Map(), anchorModelIdOverride: null });
    useViewerStore.getState().updateModel(MODEL_ID, { alignmentReference: findReferenceSpatialModel()!.placement });
    const wall = await addWall();

    /** The world x (local-frame origin + position) the re-meshed wall lands at when the worker meshes it at source x 7. */
    const remeshed = async (): Promise<number> => {
      const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
      await flush();
      const calls = clients.flatMap((client) => client.calls.splice(0));
      assert.equal(calls.length, 1);
      calls[0].resolve(answer([mesh(wall, 7)]));
      assert.equal((await pending).status, 'applied');
      const [placed] = wallMeshes(wall);
      return (placed.origin?.[0] ?? 0) + placed.positions[0];
    };
    const aligned = await remeshed();
    assert.ok(Math.abs(aligned - 7) > 1, `the re-mesh is moved into the anchor frame (x ${aligned})`);

    useViewerStore.getState().setAnchorModelIdOverride('third');
    assert.equal(findReferenceSpatialModel()?.modelId, 'third', 'fixture: the federation now picks the pinned anchor');
    assert.equal(await remeshed(), aligned, 'no mesh moved on the pin, so the re-meshed wall stays with them');

    // A re-align re-bakes `ifc` into `third`'s frame and records it.
    useViewerStore.getState().updateModel(MODEL_ID, { alignmentReference: findReferenceSpatialModel()!.placement });
    const realigned = await remeshed();
    assert.ok(Math.abs(Math.abs(realigned - aligned) - 100) < 0.01, `the re-mesh follows the re-align 100 m (x ${aligned} -> ${realigned})`);
  });

  it('meshes again around the new origin when a far model moves the federation meanwhile (#14950)', async () => {
    await seed({ x: 0, y: 0, z: 0, needsShift: false });
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    const far = Object.assign(fixtureModel('far', { idOffset: 1_000_000 }), { loadedAt: 9 });
    const { coordinateInfo } = structuredClone(useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!);
    const origin = { x: 5000, y: 7000, z: 0 };
    far.geometryResult = { meshes: [], totalTriangles: 0, totalVertices: 0,
      coordinateInfo: { ...coordinateInfo, wasmRtcOffset: origin, wasmRtcFrame: { ...origin, needsShift: true } } };
    useViewerStore.setState((state) => ({ models: new Map([...state.models, ['far', far]]) }));
    convergeFederationRtcFrame();
    const [moved] = wallMeshes(wall);
    assert.equal(moved.origin![0], -5000, 'fixture: the wall is drawn around the new origin');

    clients[0].calls[0].resolve(answer([mesh(wall, 7)]));
    await flush();
    assert.equal(wallMeshes(wall)[0], moved, 'the shape made around the old origin is not used');
    assert.equal(clients[0].calls.length, 2);
    assert.deepEqual(clients[0].calls[1].request.frame, { ...origin, needsShift: true });
    clients[0].calls[1].resolve(answer([mesh(wall, 7 - 5000)]));
    assert.equal((await pending).status, 'applied');
    assert.equal(wallMeshes(wall)[0].positions[0], -4993);
  });

  it('reports only targets that produced replacement meshes in producedGlobalIds (#13182)', async () => {
    const wall1 = await addWall();
    const wall2 = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall1, wall2], 'shape');
    await flush();
    // Worker produces a mesh for wall1 only (wall2 yields no mesh).
    clients[0].calls[0].resolve(answer([mesh(wall1, 5)]));
    const outcome = await pending;
    assert.equal(outcome.status, 'applied');
    assert.deepEqual(outcome.globalIds.sort((a, b) => a - b), [wall1, wall2].sort((a, b) => a - b));
    assert.deepEqual(outcome.producedGlobalIds, [wall1], 'unproduced target wall2 must not appear in producedGlobalIds');
  });

  /** The mini file of a request. */
  const sent = (call: Call) => new TextDecoder().decode(call.request.buffer);

  it('meshes an element again that was moved while it was meshed, and applies only that (#14913)', async () => {
    const wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, wall, [3, 0, 0]).ok);
    clients[0].calls[0].resolve(answer([mesh(wall, 7)]));
    await flush();
    assert.equal(clients[0].calls.length, 2, 'asked again');
    assert.notEqual(wallMeshes(wall)[0].positions[0], 7, 'a mesh without the move is not shown');
    assert.match(sent(clients[0].calls[1]), /IFCCARTESIANPOINT\(\(3\.,0\.,0\.\)\)/);
    clients[0].calls[1].resolve(answer([mesh(wall, 10)]));
    assert.equal((await pending).status, 'applied');
    assert.equal(wallMeshes(wall)[0].positions[0], 10);
    assert.equal(useViewerStore.getState().pendingElementMoves ?? null, null, 'the move is in the mesh, not in the queue');
  });

  it('applies a mesh although something else was edited meanwhile (#14913)', async () => {
    const other = await addWall(), wall = await addWall();
    const pending = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'shape');
    await flush();
    assert.ok(useViewerStore.getState().setAttribute(MODEL_ID, other, 'Name', 'another wall'));
    clients[0].calls[0].resolve(answer([mesh(wall, 7)]));
    assert.equal((await pending).status, 'applied');
    assert.equal(clients[0].calls.length, 1);
  });

  it('meshes a turned element again, and again on undo and redo (#14913)', async () => {
    const wall = await addWall(), before = useViewerStore.getState().undoStacks.get(MODEL_ID)?.length ?? 0;
    useViewerStore.setState({ pendingMeshRotations: null });
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, Math.PI / 2).ok);
    await flush();
    const turned = sent(clients[0].calls[0]);
    assert.ok([...clients[0].calls[0].request.targets].includes(wall));
    useViewerStore.getState().undo(MODEL_ID);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL_ID)?.length ?? 0, before, 'one undo step');
    await flush();
    assert.notEqual(sent(clients[0].calls[1]), turned, 'without the turn');
    useViewerStore.getState().redo(MODEL_ID);
    await flush();
    assert.equal(sent(clients[0].calls[2]), turned);
    assert.equal(useViewerStore.getState().pendingMeshRotations, null, 'the drawn mesh is not turned as well');
  });

  for (const why of ['the element shares one mesh with others', 'the worker fails']) it(`keeps the drawn mesh and says so each time a turned element cannot be meshed again: ${why} (#14913)`, async () => {
    const wall = await addWall(), [drawn] = wallMeshes(wall), before = [...drawn.positions];
    const state = useViewerStore.getState, steps = () => state().undoStacks.get(MODEL_ID)?.length ?? 0, undoable = steps();
    const merged = why !== 'the worker fails';
    if (merged) { drawn.entityIds = new Uint32Array(before.length / 3).fill(wall); drawn.entityIds[0] = 999_999; }
    const said = async (edit: () => void) => {
      const last = Math.max(-1, ...getToasts().map(({ seq }) => seq));
      edit();
      await flush();
      if (!merged) { clients[0].calls.at(-1)!.reject(new Error('boom')); await flush(); }
      return getToasts().filter(({ seq }) => seq > last).map(({ message }) => message); // the same one again only counts up
    };
    const turn = () => { assert.ok(state().rotateEntity(MODEL_ID, wall, 0.5).ok); };
    for (const edit of [turn, turn, () => state().undo(MODEL_ID)]) {
      const messages = await said(edit);
      assert.equal(messages.length, 1); assert.match(messages[0], /The edit is kept/);
    }
    assert.deepEqual([...wallMeshes(wall)[0].positions], before);
    assert.equal(state().pendingMeshRotations, null);
    assert.equal(steps(), undoable + 1, 'the first turn is kept');
    assert.deepEqual(await said(() => void requestRemesh(state, MODEL_ID, [wall], 'shape')), [], 'other edits say it once');
  });

  it('sends a shared room the turn at once and the new mesh when it is there (#14913)', async () => {
    const wall = await addWall(), sentToRoom: unknown[][] = [];
    const { mirrorEntityGeometry, mirrorPlacementEdit } = useViewerStore.getState();
    useViewerStore.setState({ mirrorEntityGeometry: (_model, id, meshes) => { sentToRoom.push(['mesh', id, meshes[0].positions[0]]); },
      mirrorPlacementEdit: (...args) => { sentToRoom.push(['placement', ...args]); return true; } });
    try {
      useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5);
      assert.deepEqual(sentToRoom, [['placement', MODEL_ID, wall, [0, 0, 0], 0.5]]);
      await flush();
      clients[0].calls[0].resolve(answer([mesh(wall, 4)]));
      await flush();
      assert.deepEqual(sentToRoom.slice(1), [['mesh', wall, 4]]);
    } finally { useViewerStore.setState({ mirrorEntityGeometry, mirrorPlacementEdit }); }
  });

  it('re-meshes a turned wall from the updated file when its hosted window is turned before the first mesh returns (#14913)', async () => {
    const wall = await addWall();
    const placed = useViewerStore.getState().addHostedFill(MODEL_ID, wall, { kind: 'window', params: { Offset: 2, Sill: 0.9, Width: 1, Height: 1.2 } });
    assert.ok('expressId' in placed);
    const win = placed.expressId;
    await flush();
    // Drain the initial addHostedFill remesh so both wall and window start at x = 0.
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([...c.request.targets].map((id) => mesh(id, 0))));
    await flush();

    const lastToast = Math.max(-1, ...getToasts().map(({ seq }) => seq));
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    const [wallReq] = clients[0].calls;
    assert.ok([...wallReq.request.targets].includes(wall) && [...wallReq.request.targets].includes(win));

    // Turn the window before the wall's remesh finishes; this supersedes the window/opening targets.
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, win, 0.3).ok);
    await flush();
    const [, winReq] = clients[0].calls;
    assert.ok([...winReq.request.targets].includes(win));

    // First request finishes with stale cut (x = 5): must NOT apply x = 5, must re-mesh ONLY the wall from current file.
    wallReq.resolve(answer([...wallReq.request.targets].map((id) => mesh(id, 5))));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 0, 'wall is not applied with the stale pre-window-turn cut');
    assert.equal(clients[0].calls.length, 3, 'remaining wall target re-meshed');
    assert.deepEqual([...clients[0].calls[2].request.targets], [wall], 'retry does not supersede window request');

    // Both the window request and the wall retry land cleanly.
    winReq.resolve(answer([...winReq.request.targets].map((id) => mesh(id, 9))));
    clients[0].calls[2].resolve(answer([mesh(wall, 11)]));
    await flush();
    assert.equal(wallMeshes(win)[0].positions[0], 9);
    assert.equal(wallMeshes(wall)[0].positions[0], 11);
    assert.deepEqual(getToasts().filter(({ seq }) => seq > lastToast), []);
  });

  it('re-meshes a turned wall without the old cut when its hosted window is deleted in flight (#14913)', async () => {
    const wall = await addWall();
    const placed = useViewerStore.getState().addHostedFill(MODEL_ID, wall, { kind: 'window', params: { Offset: 2, Sill: 0.9, Width: 1, Height: 1.2 } });
    assert.ok('expressId' in placed);
    const win = placed.expressId;
    await flush();
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([...c.request.targets].map((id) => mesh(id, 0))));
    await flush();

    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    const [wallReq] = clients[0].calls;
    assert.ok([...wallReq.request.targets].includes(wall) && [...wallReq.request.targets].includes(win));

    assert.ok(useViewerStore.getState().removeEntity(MODEL_ID, win));
    await flush();
    const callsBefore = clients[0].calls.length;

    // Resolving the stale pre-delete mesh (x = 5) must NOT apply the old mesh; remaining targets re-mesh without the deleted window.
    wallReq.resolve(answer([...wallReq.request.targets].map((id) => mesh(id, 5))));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 0, 'wall is not applied with deleted window cut');
    assert.equal(clients[0].calls.length, callsBefore + 1);
    const retry = clients[0].calls.at(-1)!;
    assert.ok([...retry.request.targets].includes(wall) && ![...retry.request.targets].includes(win));
    assert.doesNotMatch(sent(retry), /IFCWINDOW\(/, 're-meshed subgraph reflects the deletion');
    retry.resolve(answer([mesh(wall, 12)]));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 12);
  });

  it('keeps both turns when two walls bounding one generated room are turned back to back (#14913)', async () => {
    const s = useViewerStore.getState;
    // Extend walls 0.5 m past each corner so small turns keep the 4-wall room closed and regenerate room #167 each time.
    const segments: [[number, number, number], [number, number, number]][] = [
      [[-0.5, 0, 0], [5.5, 0, 0]], [[5, -0.5, 0], [5, 4.5, 0]], [[5.5, 4, 0], [-0.5, 4, 0]], [[0, 4.5, 0], [0, -0.5, 0]],
    ];
    const walls = segments.map(([Start, End]) => {
      const added = s().addWall(MODEL_ID, STOREY, { Start, End, Thickness: 0.2, Height: 3 });
      assert.ok('expressId' in added);
      return added.expressId;
    });
    const gen = s().generateSpacesFromWalls(MODEL_ID, STOREY);
    assert.ok('emitted' in gen && gen.emitted.length === 1);
    const roomId = gen.emitted[0].result.spaceId;
    await flush();
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([...c.request.targets].map((id) => mesh(id, 0))));
    await flush();

    // Turn wall 0, then turn wall 1 before the first remesh finishes; both share generated room `roomId`.
    assert.ok(s().rotateEntity(MODEL_ID, walls[0], 0.05).ok);
    await flush();
    assert.ok(s().rotateEntity(MODEL_ID, walls[1], 0.05).ok);
    await flush();
    const [req0, req1] = clients[0].calls;
    assert.ok([...req0.request.targets].includes(walls[0]) && [...req0.request.targets].includes(roomId));
    assert.ok([...req1.request.targets].includes(walls[1]) && [...req1.request.targets].includes(roomId));

    req0.resolve(answer([...req0.request.targets].map((id) => mesh(id, 5))));
    await flush();
    assert.equal(clients[0].calls.length, 3);
    assert.deepEqual([...clients[0].calls[2].request.targets], [walls[0]], 'first wall re-meshes without superseding wall 1 or the room');

    req1.resolve(answer([...req1.request.targets].map((id) => mesh(id, 9))));
    clients[0].calls[2].resolve(answer([mesh(walls[0], 11)]));
    await flush();
    assert.equal(wallMeshes(walls[0])[0].positions[0], 11);
    assert.equal(wallMeshes(walls[1])[0].positions[0], 9);
    assert.equal(wallMeshes(roomId)[0].positions[0], 9);
  });

  it('meshes a turned wall even when its hosted window is colour-merged, and notifies about the merged neighbour (#14913)', async () => {
    const wall = await addWall();
    const placed = useViewerStore.getState().addHostedFill(MODEL_ID, wall, { kind: 'window', params: { Offset: 2, Sill: 0.9, Width: 1, Height: 1.2 } });
    assert.ok('expressId' in placed);
    const win = placed.expressId;
    await flush();
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([wall, win].filter((id) => c.request.targets.includes(id)).map((id) => mesh(id, 0))));
    await flush();

    // Mark only the window mesh as colour-merged; wall remains dedicated.
    const winMesh = wallMeshes(win)[0];
    winMesh.entityIds = new Uint32Array(winMesh.positions.length / 3).fill(win);
    winMesh.entityIds[0] = 999_999;

    const lastToast = Math.max(-1, ...getToasts().map(({ seq }) => seq));
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    assert.equal(clients[0].calls.length, 1);
    assert.ok([...clients[0].calls[0].request.targets].includes(wall) && ![...clients[0].calls[0].request.targets].includes(win));
    clients[0].calls[0].resolve(answer([mesh(wall, 14)]));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 14);
    assert.equal(getToasts().filter(({ seq }) => seq > lastToast).length, 1);
  });

  it('refuses whole when a colour-merged wall with an unmerged hosted window is turned or moved, and still meshes an unmerged moved wall with a merged window (#14913)', async () => {
    const wall = await addWall();
    const placed = useViewerStore.getState().addHostedFill(MODEL_ID, wall, { kind: 'window', params: { Offset: 2, Sill: 0.9, Width: 1, Height: 1.2 } });
    assert.ok('expressId' in placed);
    const win = placed.expressId;
    await flush();
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([wall, win].filter((id) => c.request.targets.includes(id)).map((id) => mesh(id, 0))));
    await flush();

    // Mark the host wall as colour-merged while the hosted window stays dedicated.
    const hostMesh = wallMeshes(wall)[0];
    hostMesh.entityIds = new Uint32Array(hostMesh.positions.length / 3).fill(wall);
    hostMesh.entityIds[0] = 999_999;

    const latestSeq = () => Math.max(-1, ...getToasts().map(({ seq }) => seq));
    const beforeTurn = latestSeq();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    assert.equal(clients.flatMap((cl) => cl.calls).length, 0, 'turning a colour-merged host must not mesh its unmerged window alone');
    assert.ok(latestSeq() > beforeTurn, 'refused turn notifies the user');

    // Moving a colour-merged host wall (hostsChanged) also refuses whole instead of detaching its window.
    const movedHost = await requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'hostsChanged');
    assert.deepEqual(movedHost, { status: 'refused', reason: 'colourMerged' });
    assert.equal(clients.flatMap((cl) => cl.calls).length, 0);

    // Reverse for a moved wall: separate wall, colour-merged window -> wall still meshes and notifies.
    delete hostMesh.entityIds;
    const winMesh = wallMeshes(win)[0];
    winMesh.entityIds = new Uint32Array(winMesh.positions.length / 3).fill(win);
    winMesh.entityIds[0] = 999_999;
    const movedSeparate = requestRemesh(useViewerStore.getState, MODEL_ID, [wall], 'hostsChanged');
    await flush();
    const calls = clients.flatMap((cl) => cl.calls.splice(0));
    assert.equal(calls.length, 1);
    assert.ok([...calls[0].request.targets].includes(wall) && ![...calls[0].request.targets].includes(win));
    calls[0].resolve(answer([mesh(wall, 16)]));
    assert.equal((await movedSeparate).status, 'applied');
    assert.equal(wallMeshes(wall)[0].positions[0], 16);
  });

  it('meshes each streaming-time edit independently on finalize so a colour-merged neighbour never drops the rest (#14913)', async () => {
    const twoWallsStep = FIXTURE.replace('ENDSEC;\nEND-ISO-10303-21;', [
      "#50=IFCWALL('1hQBAVPOr5VxhS3Jl0O47a',$,'A',$,$,#51,#55,$);",
      '#51=IFCLOCALPLACEMENT(#41,#52);', '#52=IFCAXIS2PLACEMENT3D(#53,$,$);', '#53=IFCCARTESIANPOINT((0.,0.,0.));',
      '#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));', "#56=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#57));",
      '#57=IFCEXTRUDEDAREASOLID(#58,#52,#59,3.);', "#58=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);", '#59=IFCDIRECTION((0.,0.,1.));',
      "#60=IFCWALL('1hQBAVPOr5VxhS3Jl0O47b',$,'B',$,$,#61,#55,$);",
      '#61=IFCLOCALPLACEMENT(#41,#62);', '#62=IFCAXIS2PLACEMENT3D(#63,$,$);', '#63=IFCCARTESIANPOINT((0.,5.,0.));',
      "#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0kTvXnbbzCWw8lcMd1dR4p',$,$,$,(#50,#60),#40);",
      'ENDSEC;\nEND-ISO-10303-21;',
    ].join('\n'));
    const bytes = new TextEncoder().encode(twoWallsStep);
    const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const mA = mesh(50, 0), mB = mesh(60, 0);
    mB.entityIds = new Uint32Array(mB.positions.length / 3).fill(60);
    mB.entityIds[0] = 999_999; // wall #60 shares a colour-merged mesh
    const geometryResult = {
      ...useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!,
      meshes: [mA, mB],
    };
    const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore, geometryResult, loadState: 'streaming-geometry' as const, loadedAt: 42 } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      geometryResult,
      mutationViews: new Map([[MODEL_ID, new MutablePropertyView(dataStore.properties ?? null, MODEL_ID)]]),
      storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
    });
    // Edit both walls while streaming: translateEntity records both ids via noteEditWhileLoading.
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, 50, [1, 0, 0]).ok);
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, 60, [1, 0, 0]).ok);

    const finalize = createModelFinalizer({
      modelId: MODEL_ID, fileName: 'fixture.ifc', target: { kind: 'primary' }, options: undefined, processedModel: undefined, file: undefined,
      trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false,
      setProgress: () => undefined, registerModelOffset: () => 0, updateModel: useViewerStore.getState().updateModel,
      live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: MODEL_ID, loadedBufferByteLength: bytes.byteLength, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken(MODEL_ID) },
    } as unknown as ModelFinalizerContext);
    await finalize(dataStore, geometryResult, 'IFC4');
    await whenSceneSettled();
    await flush();
    const calls = clients.flatMap((cl) => cl.calls);
    assert.equal(calls.length, 1, 'unmerged wall #50 is still meshed while colour-merged wall #60 is refused on its own');
    assert.deepEqual([...calls[0].request.targets], [50]);
    calls[0].resolve(answer([mesh(50, 15)]));
    await flush();
    assert.equal(wallMeshes(50)[0].positions[0], 15);
  });

  it('prepareNativeAlignmentGeometry refuses a partly superseded remesh instead of reading an old box (#14913)', async () => {
    const wallA = await addWall();
    const wallB = await addWall();
    // Resize wall B and leave its replacement mesh in flight.
    useViewerStore.getState().resizeWall(MODEL_ID, wallB, [2, 0, 0], [7, 0, 0]);
    await flush();
    const resizeCall = clients[0].calls.shift()!;

    // Align prepares [wallA, wallB], then a gpu-fallback request supersedes wallB without a new edit.
    const prepared = prepareNativeAlignmentGeometry(useViewerStore.getState, MODEL_ID, STOREY, [wallA, wallB]);
    await flush();
    const alignCall = clients[0].calls.shift()!;
    assert.deepEqual([...alignCall.request.targets].sort((a, b) => a - b), [wallA, wallB].sort((a, b) => a - b));

    const fallback = requestRemesh(useViewerStore.getState, MODEL_ID, [wallB], 'gpu-fallback');
    await flush();
    const fallbackCall = clients[0].calls.shift()!;

    // Let Align's first pass return so it retries only wallA; fallback stays in flight so wallB still holds its old mesh.
    resizeCall.resolve(answer([mesh(wallB, 2)]));
    alignCall.resolve(answer([mesh(wallA, 0), mesh(wallB, 0)]));
    await flush();
    const retryA = clients[0].calls.shift()!;
    assert.deepEqual([...retryA.request.targets], [wallA]);
    retryA.resolve(answer([mesh(wallA, 1)]));

    await assert.rejects(prepared, /Align native geometry preparation stale; retry/);
    fallbackCall.resolve(answer([mesh(wallB, 2)]));
    await fallback;
  });

  it('notifies on empty or partial worker output for a turned element while keeping existing meshes (#14913)', async () => {
    const wall = await addWall();
    const placed = useViewerStore.getState().addHostedFill(MODEL_ID, wall, { kind: 'window', params: { Offset: 2, Sill: 0.9, Width: 1, Height: 1.2 } });
    assert.ok('expressId' in placed);
    const win = placed.expressId;
    await flush();
    for (const c of clients.flatMap((cl) => cl.calls.splice(0))) c.resolve(answer([wall, win].filter((id) => c.request.targets.includes(id)).map((id) => mesh(id, 0))));
    await flush();

    const latestSeq = () => Math.max(-1, ...getToasts().map(({ seq }) => seq));

    // Empty worker output: old meshes stay intact and a notice is posted.
    const beforeEmpty = latestSeq();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    clients[0].calls.shift()!.resolve(answer([]));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 0, 'empty output keeps existing wall mesh');
    assert.ok(latestSeq() > beforeEmpty, 'empty output for a turned element posts a notice');

    // Partial worker output (wall replaced, hosted window missing): wall updates, window keeps old mesh, notice posted again.
    const beforePartial = latestSeq();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    clients[0].calls.shift()!.resolve(answer([mesh(wall, 12)]));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 12, 'produced wall mesh is applied');
    assert.equal(wallMeshes(win)[0].positions[0], 0, 'missing window keeps existing mesh');
    assert.ok(latestSeq() > beforePartial, 'partial output missing a drawn turned neighbour posts a notice');

    // Full output for drawn targets (wall + window; drawn IfcOpeningStandardCase has no replacement): no false-positive notice.
    const openingId = useViewerStore.getState().mutationViews.get(MODEL_ID)?.getNewEntities().find((e) => e.type.toUpperCase().startsWith('IFCOPENING'))?.expressId;
    assert.ok(openingId !== undefined, 'hosted fill created an opening entity');
    const m = useViewerStore.getState().models.get(MODEL_ID)!;
    const openingMesh = { ...mesh(openingId, 0), ifcType: 'IfcOpeningStandardCase' };
    const geometryResult = { ...m.geometryResult!, meshes: [...m.geometryResult!.meshes, openingMesh] };
    useViewerStore.setState({ models: new Map([[MODEL_ID, { ...m, geometryResult }]]), geometryResult });
    const beforeFull = latestSeq();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
    await flush();
    clients[0].calls.shift()!.resolve(answer([mesh(wall, 18), mesh(win, 18)]));
    await flush();
    assert.equal(wallMeshes(wall)[0].positions[0], 18);
    assert.equal(wallMeshes(win)[0].positions[0], 18);
    assert.equal(latestSeq(), beforeFull, 'opening subtype mesh with no replacement does not trigger a false-positive notice');

    // X1: hosted window is drawn only as an instanced entity in the scene (not in geometryResult.meshes); omitting it notifies.
    const modelBeforeX1 = useViewerStore.getState().models.get(MODEL_ID)!;
    const flatWithoutWin = { ...modelBeforeX1.geometryResult!, meshes: modelBeforeX1.geometryResult!.meshes.filter((m) => m.expressId !== win) };
    useViewerStore.setState({ models: new Map([[MODEL_ID, { ...modelBeforeX1, geometryResult: flatWithoutWin }]]), geometryResult: flatWithoutWin });
    setGlobalRendererRef({ current: { getScene: () => ({ isInstancedEntity: (id: number) => id === win }) } as unknown as Renderer });
    try {
      const beforeInstanced = latestSeq();
      assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, wall, 0.5).ok);
      await flush();
      clients[0].calls.shift()!.resolve(answer([mesh(wall, 22)]));
      await flush();
      assert.equal(wallMeshes(wall)[0].positions[0], 22);
      assert.ok(latestSeq() > beforeInstanced, 'omitting an instanced hosted window notifies');
    } finally {
      setGlobalRendererRef({ current: null });
    }

    // X2: element with no drawn 3D shape at all (not in meshes, scene instances, or GPU-parametric): empty output posts no notice.
    const shapeless = await addWall();
    const modelBeforeX2 = useViewerStore.getState().models.get(MODEL_ID)!;
    const withoutShapeless = { ...modelBeforeX2.geometryResult!, meshes: modelBeforeX2.geometryResult!.meshes.filter((m) => m.expressId !== shapeless) };
    useViewerStore.setState({ models: new Map([[MODEL_ID, { ...modelBeforeX2, geometryResult: withoutShapeless }]]), geometryResult: withoutShapeless });
    const beforeShapeless = latestSeq();
    assert.ok(useViewerStore.getState().rotateEntity(MODEL_ID, shapeless, 0.5).ok);
    await flush();
    clients[0].calls.shift()!.resolve(answer([]));
    await flush();
    assert.equal(latestSeq(), beforeShapeless, 'turning an element with no drawn 3D shape posts no false-positive error');
  });

  it('notifies once with no unhandled rejection if lazy-loading remesh fails after streaming edits, and stays silent if closed (#14913)', async () => {
    const step = FIXTURE.replace('ENDSEC;\nEND-ISO-10303-21;', [
      "#50=IFCWALL('1hQBAVPOr5VxhS3Jl0O47a',$,'A',$,$,#51,#55,$);",
      '#51=IFCLOCALPLACEMENT(#41,#52);', '#52=IFCAXIS2PLACEMENT3D(#53,$,$);', '#53=IFCCARTESIANPOINT((0.,0.,0.));',
      '#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));', "#56=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#57));",
      '#57=IFCEXTRUDEDAREASOLID(#58,#52,#59,3.);', "#58=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);", '#59=IFCDIRECTION((0.,0.,1.));',
      "#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0kTvXnbbzCWw8lcMd1dR4p',$,$,$,(#50),#40);",
      'ENDSEC;\nEND-ISO-10303-21;',
    ].join('\n'));
    const bytes = new TextEncoder().encode(step);
    const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const geometryResult = {
      ...useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!,
      meshes: [mesh(50, 0)],
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const stillCurrent of [true, false]) {
        const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore, geometryResult, loadState: 'streaming-geometry' as const, loadedAt: stillCurrent ? 101 : 102 } as unknown as FederatedModel;
        useViewerStore.setState({
          ...fixtureModels(model),
          geometryResult,
          mutationViews: new Map([[MODEL_ID, new MutablePropertyView(dataStore.properties ?? null, MODEL_ID)]]),
          storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
        });
        assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, 50, [1, 0, 0]).ok);
        let current = true;
        const lastToast = Math.max(-1, ...getToasts().map(({ seq }) => seq));
        const finalize = createModelFinalizer({
          modelId: MODEL_ID, fileName: 'fixture.ifc', target: { kind: 'primary' }, options: undefined, processedModel: undefined, file: undefined,
          trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => current, refusedBesideStreamed: () => false,
          setProgress: () => undefined, registerModelOffset: () => 0, updateModel: useViewerStore.getState().updateModel,
          live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: MODEL_ID, loadedBufferByteLength: bytes.byteLength, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken(MODEL_ID) },
          loadRemesh: () => {
            if (!stillCurrent) current = false;
            return Promise.reject(new Error('chunk load failed'));
          },
        } as unknown as ModelFinalizerContext);
        await finalize(dataStore, geometryResult, 'IFC4');
        await whenSceneSettled();
        await new Promise((resolve) => setTimeout(resolve, 25));
        const added = getToasts().filter(({ seq }) => seq > lastToast);
        if (stillCurrent) {
          assert.equal(added.length, 1, 'shows remesh.failed notice once when model is still current');
          assert.match(added[0].message, /chunk load failed/);
        } else {
          assert.equal(added.length, 0, 'shows no notice when model was closed or superseded');
        }
      }
      assert.deepEqual(unhandled, [], 'no unhandled promise rejection');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('waits past 120s for a busy scene to settle before re-meshing streaming edits, and skips if cancelled (#14913)', async (t) => {
    const step = FIXTURE.replace('ENDSEC;\nEND-ISO-10303-21;', [
      "#50=IFCWALL('1hQBAVPOr5VxhS3Jl0O47a',$,'A',$,$,#51,#55,$);",
      '#51=IFCLOCALPLACEMENT(#41,#52);', '#52=IFCAXIS2PLACEMENT3D(#53,$,$);', '#53=IFCCARTESIANPOINT((0.,0.,0.));',
      '#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));', "#56=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#57));",
      '#57=IFCEXTRUDEDAREASOLID(#58,#52,#59,3.);', "#58=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);", '#59=IFCDIRECTION((0.,0.,1.));',
      "#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0kTvXnbbzCWw8lcMd1dR4p',$,$,$,(#50),#40);",
      'ENDSEC;\nEND-ISO-10303-21;',
    ].join('\n'));
    const bytes = new TextEncoder().encode(step);
    const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const geometryResult = {
      ...useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!,
      meshes: [mesh(50, 0)],
    };
    const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore, geometryResult, loadState: 'streaming-geometry' as const, loadedAt: 201 } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      geometryResult,
      geometryStreamingActive: true,
      mutationViews: new Map([[MODEL_ID, new MutablePropertyView(dataStore.properties ?? null, MODEL_ID)]]),
      storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
    });
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, 50, [1, 0, 0]).ok);

    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
      const requested: number[][] = [];
      const finalize = createModelFinalizer({
        modelId: MODEL_ID, fileName: 'fixture.ifc', target: { kind: 'primary' }, options: undefined, processedModel: undefined, file: undefined,
        trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false,
        setProgress: () => undefined, registerModelOffset: () => 0, updateModel: useViewerStore.getState().updateModel,
        live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: MODEL_ID, loadedBufferByteLength: bytes.byteLength, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken(MODEL_ID) },
        loadRemesh: async () => ({
          requestRemesh: async (_get: unknown, _modelId: string, ids: Iterable<number>) => {
            requested.push([...ids]);
            return { status: 'stale' as const };
          },
        }),
      } as unknown as ModelFinalizerContext);
      await finalize(dataStore, geometryResult, 'IFC4');
      // Advance well past the default 120s settle timeout while the scene is still streaming.
      for (let i = 0; i < 130; i++) t.mock.timers.tick(1_000);
      for (let i = 0; i < 6; i++) await Promise.resolve();
      assert.deepEqual(requested, [], 'must not start replay before the scene actually settles');

      // Once streaming stops, the replay runs after the settle frame.
      useViewerStore.setState({ geometryStreamingActive: false });
      for (let i = 0; i < 5; i++) t.mock.timers.tick(500);
      for (let i = 0; i < 6; i++) await Promise.resolve();
      assert.deepEqual(requested, [[50]], 'replay runs once the scene settles after >120s');

      // Cancellation while streaming resolves `whenSceneSettled` to false and skips the replay.
      const cancelledRequested: number[][] = [];
      useViewerStore.setState({
        ...fixtureModels({ ...model, loadState: 'streaming-geometry' as const, loadedAt: 202 } as unknown as FederatedModel),
        geometryResult,
        geometryStreamingActive: true,
        mutationViews: new Map([[MODEL_ID, new MutablePropertyView(dataStore.properties ?? null, MODEL_ID)]]),
        storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
      });
      assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, 50, [1, 0, 0]).ok);
      let current = true;
      const finalizeCancel = createModelFinalizer({
        modelId: MODEL_ID, fileName: 'fixture.ifc', target: { kind: 'primary' }, options: undefined, processedModel: undefined, file: undefined,
        trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => current, refusedBesideStreamed: () => false,
        setProgress: () => undefined, registerModelOffset: () => 0, updateModel: useViewerStore.getState().updateModel,
        live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: MODEL_ID, loadedBufferByteLength: bytes.byteLength, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken(MODEL_ID) },
        loadRemesh: async () => ({
          requestRemesh: async (_get: unknown, _modelId: string, ids: Iterable<number>) => {
            cancelledRequested.push([...ids]);
            return { status: 'stale' as const };
          },
        }),
      } as unknown as ModelFinalizerContext);
      await finalizeCancel(dataStore, geometryResult, 'IFC4');
      current = false;
      for (let i = 0; i < 5; i++) t.mock.timers.tick(500);
      useViewerStore.setState({ geometryStreamingActive: false });
      for (let i = 0; i < 5; i++) t.mock.timers.tick(500);
      for (let i = 0; i < 6; i++) await Promise.resolve();
      assert.deepEqual(cancelledRequested, [], 'cancelled wait never starts replay even after streaming stops');
    } finally {
      useViewerStore.setState({ geometryStreamingActive: false });
      t.mock.timers.reset();
    }
  });
});
