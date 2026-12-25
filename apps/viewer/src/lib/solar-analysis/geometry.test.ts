/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { materializeShardOccurrences, Renderer } from '@ifc-lite/renderer';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { startGeometryBacking, stopGeometryBacking } from '@/lib/geometry-backing/active-backing';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { configureMutationView } from '@/utils/configureMutationView';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { toGlobalIdFromModels, useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { collectSources } from './geometry.js';

it('detects roof parts, slabs and coverings while preserving isolated-out blockers and model placement', async t => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCROOF('0000000000000000000001',$,'Assembly',$,$,$,$,.FLAT_ROOF.);
#2=IFCSLAB('0000000000000000000002',$,'Part',$,$,$,$,$,.FLOOR.);
#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));
#4=IFCSLAB('0000000000000000000004',$,'Roof slab',$,$,$,$,$,.ROOF.);
#5=IFCCOVERING('0000000000000000000005',$,'Finish',$,$,$,$,$,.ROOFING.);
#6=IFCWALL('0000000000000000000006',$,'Blocker',$,$,$,$,$,.NOTDEFINED.);
#7=IFCPROJECT('0000000000000000000007',$,$,$,$,$,$,$,#8);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);

ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 1 } };
  const makeModel = (id: string, idOffset: number) => {
    const model = fixtureModel(id, { idOffset });
    const models = new Map([[id, model]]);
    const geometryResult: GeometryResult = {
      meshes: [2, 4, 5, 6].map(expressId => ({
        expressId: toGlobalIdFromModels(models, id, expressId),
        origin: [1, 2, 3], positions: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0]),
        normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
      })),
      totalTriangles: 4, totalVertices: 12,
      coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
    };
    return { ...model, maxExpressId: 9, ifcDataStore, geometryResult };
  };
  const a = makeModel('a', 0);
  const b = makeModel('b', 1000000);
  useViewerStore.setState({ ...fixtureModels(a),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['b', { translation: [10, 20, 30], locked: false }]])),
    isolatedEntities: new Set([2]),
  });
  const signal = new AbortController().signal;
  const auto = await collectSources([], signal);
  assert.deepEqual(auto.map(s => [s.id, s.receiver]), [[2, true], [4, true], [5, true], [6, false]]);
  assert.equal(auto[0].name, 'Part');
  assert.equal(auto[0].guid, '0000000000000000000002');

  const selectedRoof = await collectSources([1], signal);
  assert.deepEqual(selectedRoof.filter(s => s.receiver).map(s => s.id), [2]); // #13853
  useViewerStore.setState(fixtureModels(a, b));
  const aggregate = await collectSources([1000001], signal);
  assert.deepEqual(aggregate.filter(s => s.receiver).map(s => [s.model, s.id]), [['b', 1000002]]);
  const picked = await collectSources([1000006], signal);
  assert.equal(picked.length, 8);
  assert.deepEqual(picked.filter(s => s.receiver).map(s => [s.model, s.id]), [['b', 1000006]]);
  const scoped = await collectSources([1000006], signal, ['b']);
  assert.equal(scoped.length, 4);
  assert.deepEqual(Array.from(scoped[0].triangles.subarray(0, 3)), [11, 32, -17]);
  assert.equal(b.geometryResult.meshes[0].positions[0], 0);

  // #13853 Geometry-only models still carry IFC classes on their mesh pieces.
  const geometryOnly = (model: typeof a) => ({
    ...model, ifcDataStore: null, geometryResult: {
      ...model.geometryResult,
      meshes: model.geometryResult.meshes.map((mesh, index) =>
        index === 0 ? { ...mesh, ifcType: 'IfcRoof' } : mesh),
    },
  });
  useViewerStore.setState(fixtureModels(geometryOnly(a)));
  const single = await collectSources([], signal);
  assert.deepEqual(single.filter(s => s.receiver).map(s => s.id), [2]);
  useViewerStore.setState(fixtureModels(a, geometryOnly(b)));
  const blockers = (await collectSources([], signal)).filter(source => source.model === 'b');
  assert.ok(blockers.some(source => source.id === 1000006 && !source.receiver && source.triangles.length)); // #13853

  assert.deepEqual(blockers.filter(s => s.receiver).map(s => s.id), [1000002]);
  const explicit = await collectSources([1000006], signal);
  assert.deepEqual(explicit.filter(s => s.receiver).map(s => s.id), [1000006]);

  const renderer = new Renderer(document.createElement('canvas'));
  const scene = renderer.getScene();
  useViewerStore.setState(fixtureModels(a, { ...b, geometryResult: null }));
  const owner = modelIndices(useViewerStore.getState().models).get('b');
  const occurrence: MeshData = { ...b.geometryResult.meshes[0], modelIndex: owner, origin: [40, 50, 60] };
  t.mock.method(scene, 'getInstancedEntityIds', function* () { yield occurrence.expressId; });
  t.mock.method(scene, 'getInstancedMeshDataPieces', () => [occurrence]);
  setGlobalRendererRef({ current: renderer });
  try {
    const instanced = await collectSources([occurrence.expressId], signal, ['b']);
    assert.equal(instanced.length, 1);
    assert.ok(instanced[0].receiver);
    assert.deepEqual(Array.from(instanced[0].triangles.subarray(0, 3)), [40, 50, 60]);
  } finally {
    setGlobalRendererRef({ current: null });
  }
});

it('supersedes stale OPFS-cached pieces with resident geometry per federated entity (#13853)', async () => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCROOF('0000000000000000000001',$,'Roof',$,$,$,$,.FLAT_ROOF.);
#2=IFCWALL('0000000000000000000002',$,'Wall',$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const model = { ...fixtureModel('cached', { idOffset: 1_000_000 }), maxExpressId: 2, ifcDataStore };
  const models = new Map([[model.id, model]]);
  const editedRoof: MeshData = {
    expressId: toGlobalIdFromModels(models, model.id, 1), origin: [10, 2, 3],
    positions: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1]),
    normals: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 2, 1, 3]), color: [1, 1, 1, 1],
  };
  const bounds = { min: { x: 1, y: 2, z: 3 }, max: { x: 11, y: 2, z: 4 } };
  const geometryResult: GeometryResult = {
    meshes: [editedRoof], totalTriangles: 2, totalVertices: 4,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };
  const staleRoof = { ...editedRoof, expressId: 1, origin: [1, 2, 3] as [number, number, number], positions: editedRoof.positions.slice() };
  const cachedWall = { ...editedRoof, expressId: 2, origin: [20, 0, 0] as [number, number, number], positions: editedRoof.positions.slice() };
  setOpfsAnalysisBacking(ifcDataStore, {
    flatEvidence: [],
    readMeshes: async () => [
      staleRoof,
      { ...staleRoof, origin: [4, 2, 3] },
      cachedWall,
    ],
  });
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('primary'), { ...model, geometryResult }),
    modelPlacement: emptyPlacementState(), pendingMeshTranslations: new Map(),
  });

  const sources = await collectSources([], new AbortController().signal, [model.id]);
  assert.equal(sources.length, 2);
  const roofSource = sources.find(source => source.id === toGlobalIdFromModels(models, model.id, 1));
  const wallSource = sources.find(source => source.id === toGlobalIdFromModels(models, model.id, 2));
  assert.ok(roofSource?.receiver);
  assert.equal(wallSource?.receiver, false);
  // Old stale OPFS roof pieces at origin [1,2,3] and [4,2,3] must not remain once entity #1 has resident geometry.
  assert.deepEqual(Array.from(roofSource.triangles), [
    10, 2, 3, 10, 2, 4, 11, 2, 3,
    11, 2, 3, 10, 2, 4, 11, 2, 4,
  ]);
  assert.equal(wallSource?.triangles.length, 18);

  // Multi-piece resident replacement also drops all stale OPFS cache pieces.
  const halves = [0, 3].map(start => ({ ...editedRoof, indices: editedRoof.indices.slice(start, start + 3) }));
  geometryResult.meshes.splice(0, 1, ...halves);
  const splitSources = await collectSources([], new AbortController().signal, [model.id]);
  const splitRoof = splitSources.find(source => source.id === editedRoof.expressId);
  assert.deepEqual(Array.from(splitRoof?.triangles ?? []), Array.from(roofSource.triangles));

  // Large float32 origins keep superseding OPFS without losing placed sub-metre offsets.
  geometryResult.meshes.splice(0, 2, { ...editedRoof, origin: [100_000_000, 2, 3] });
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(),
      new Map([[model.id, { translation: [-100_000_000, 0, 0], locked: false }]])),
  });
  setOpfsAnalysisBacking(ifcDataStore, {
    flatEvidence: [],
    readMeshes: async () => [{ ...staleRoof, origin: [100_000_001, 2, 3] }],
  });
  const [placed] = await collectSources([], new AbortController().signal, [model.id]);
  assert.equal(placed.triangles.length, 18);
  assert.deepEqual([...new Set(placed.triangles.filter((_, i) => i % 3 === 0))].sort(), [0, 1]);
});

it('detects standalone IfcSlabStandardCase roof slabs as receivers', async () => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSLABSTANDARDCASE('0000000000000000000001',$,'Roof slab std',$,$,$,$,$,.ROOF.);
#2=IFCSLABSTANDARDCASE('0000000000000000000002',$,'Floor slab std',$,$,$,$,$,.FLOOR.);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 1 } };
  const base = fixtureModel('std');
  const models = new Map([['std', base]]);
  const geometryResult: GeometryResult = {
    meshes: [1, 2].map(expressId => ({
      expressId: toGlobalIdFromModels(models, 'std', expressId),
      origin: [0, 0, 0], positions: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0]),
      normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
    })),
    totalTriangles: 2, totalVertices: 6,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };
  useViewerStore.setState({
    ...fixtureModels({ ...base, maxExpressId: 2, ifcDataStore, geometryResult }),
    modelPlacement: emptyPlacementState(), pendingMeshTranslations: new Map(),
  });
  const sources = await collectSources([], new AbortController().signal);
  assert.deepEqual(sources.map(s => [s.id, s.receiver]), [[1, true], [2, false]]);
});

it('supersedes stale OPFS-cached roof pieces when resident replacement geometry is CPU-released (#14186)', async () => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCROOF('0000000000000000000001',$,'Roof',$,$,$,$,.FLAT_ROOF.);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const model = { ...fixtureModel('released-cached', { idOffset: 1_000_000 }), maxExpressId: 1, ifcDataStore };
  const models = new Map([[model.id, model]]);
  const editedRoof: MeshData = {
    expressId: toGlobalIdFromModels(models, model.id, 1), origin: [10, 2, 3],
    positions: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1]),
    normals: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 2, 1, 3]), color: [1, 1, 1, 1],
  };
  const bounds = { min: { x: 1, y: 2, z: 3 }, max: { x: 11, y: 2, z: 4 } };
  const geometryResult: GeometryResult = {
    meshes: [editedRoof], totalTriangles: 2, totalVertices: 4,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };
  const staleRoof = { ...editedRoof, expressId: 1, origin: [1, 2, 3] as [number, number, number], positions: editedRoof.positions.slice() };
  setOpfsAnalysisBacking(ifcDataStore, {
    flatEvidence: [],
    readMeshes: async () => [staleRoof],
  });
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('primary'), { ...model, geometryResult }),
    modelPlacement: emptyPlacementState(), pendingMeshTranslations: new Map(),
  });
  const previousKeyRange = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
  let tap: Awaited<ReturnType<typeof startGeometryBacking>> | undefined;
  try {
    Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange });
    tap = await startGeometryBacking(useViewerStore, {
      chunkBytes: 64, queueBytes: 4096,
      database: { name: `solar-opfs-release-${process.pid}`, factory: new IDBFactory(), locks: null },
    });
    await tap.seal();
    releaseCpuMeshBuffers([editedRoof]);
    assert.equal(meshIsResident(editedRoof), false);
    assert.equal(editedRoof.indices.length, 0);

    const sources = await collectSources([], new AbortController().signal, [model.id]);
    assert.equal(sources.length, 1);
    assert.ok(sources[0].receiver);
    assert.deepEqual(Array.from(sources[0].triangles), [
      10, 2, 3, 10, 2, 4, 11, 2, 3,
      11, 2, 3, 10, 2, 4, 11, 2, 4,
    ]);
  } finally {
    if (tap) await stopGeometryBacking(tap);
    if (previousKeyRange) Object.defineProperty(globalThis, 'IDBKeyRange', previousKeyRange);
    else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
  }
});

it('#14770 keeps live sibling of a CPU-released shared colour-merged mesh as a solar blocker when host is deleted', async () => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCROOF('0000000000000000000001',$,'Roof',$,$,$,$,.FLAT_ROOF.);
#2=IFCWALL('0000000000000000000002',$,'Deleted Host Wall',$,$,$,$,$,.STANDARD.);
#3=IFCWALL('0000000000000000000003',$,'Live Sibling Wall',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const base = { ...fixtureModel('released-shared'), maxExpressId: 3, ifcDataStore };
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 2, z: 2 } };
  const roof: MeshData = {
    expressId: 1, origin: [0, 0, 0],
    positions: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ifcType: 'IfcRoof',
  };
  const sharedWalls: MeshData = {
    expressId: 2, origin: [0, 0, 0],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]), color: [0.6, 0.6, 0.6, 1], ifcType: 'IfcWall',
    entityIds: new Uint32Array([2, 2, 2, 3, 3, 3]),
  };
  const geometryResult: GeometryResult = {
    meshes: [roof, sharedWalls], totalTriangles: 3, totalVertices: 9,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };
  const view = new MutablePropertyView(null, base.id);
  configureMutationView(view, ifcDataStore);
  assert.equal(view.deleteEntity(2), true);
  useViewerStore.setState({
    ...fixtureModels({ ...base, geometryResult }),
    mutationViews: new Map([[base.id, view]]),
    modelPlacement: emptyPlacementState(),
    pendingMeshTranslations: new Map(),
  });
  const previousKeyRange = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
  let tap: Awaited<ReturnType<typeof startGeometryBacking>> | undefined;
  try {
    Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange });
    tap = await startGeometryBacking(useViewerStore, {
      chunkBytes: 64, queueBytes: 4096,
      database: { name: `solar-released-shared-${process.pid}`, factory: new IDBFactory(), locks: null },
    });
    await tap.seal();
    releaseCpuMeshBuffers([roof, sharedWalls]);
    assert.equal(meshIsResident(sharedWalls), false);
    assert.equal(sharedWalls.indices.length, 0);

    const sources = await collectSources([], new AbortController().signal, [base.id]);
    assert.deepEqual(
      sources.map((s) => [s.id, s.receiver]),
      [[1, true], [3, false]],
      'deleted host wall 2 is excluded while live sibling wall 3 survives CPU release as a solar blocker',
    );
    assert.equal(sources.find((s) => s.id === 3)?.triangles.length, 9);
  } finally {
    if (tap) await stopGeometryBacking(tap);
    useViewerStore.setState({ mutationViews: new Map() });
    if (previousKeyRange) Object.defineProperty(globalThis, 'IDBKeyRange', previousKeyRange);
    else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
  }
});

it('rejects an aborted collection', async () => {
  await assert.rejects(collectSources([], AbortSignal.abort()), { name: 'AbortError' });
});

it('a mirrored copy of a roof faces up, with and without usable normals', async t => {
  // A slab face looking up in the engine's Z-up frame, placed plain and mirrored.
  const place = (x: number) => Float32Array.from([x, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 3, 0, 0, 0, 1]);
  const model = { ...fixtureModel('mirrored'), maxExpressId: 9, ifcDataStore: null, geometryResult: null };
  useViewerStore.setState({ ...fixtureModels(model), modelPlacement: emptyPlacementState(), pendingMeshTranslations: new Map() });
  const owner = modelIndices(useViewerStore.getState().models).get(model.id) ?? 0;
  const renderer = new Renderer(document.createElement('canvas'));
  const scene = renderer.getScene();
  setGlobalRendererRef({ current: renderer });
  try {
    for (const up of [1, 0]) {
      const roofs = materializeShardOccurrences({
        carriesItemIds: false, ownOrder: true,
        templates: [{ positions: Float32Array.from([0, 0, 0, 2, 0, 0, 0, 2, 0]), normals: Float32Array.from([0, 0, up, 0, 0, up, 0, 0, up]), indices: Uint32Array.from([0, 1, 2]), origin: [0, 0, 0] }],
        instances: [1, -1].map((x, i) => ({ templateIndex: 0, entityId: i + 1, color: [1, 1, 1, 1], transform: place(x) })),
      }, owner, 'roof:');
      t.mock.method(scene, 'getInstancedEntityIds', () => [1, 2].values());
      t.mock.method(scene, 'getInstancedMeshDataPieces', (id: number) => roofs.filter(roof => roof.expressId === id));
      const sources = await collectSources([1, 2], new AbortController().signal);
      assert.deepEqual(sources.map(source => source.id), [1, 2]);
      for (const { id, triangles: p } of sources) {
        // Y of (b - a) x (c - a), the side the solar grid takes for the outside.
        const y = (p[5] - p[2]) * (p[6] - p[0]) - (p[3] - p[0]) * (p[8] - p[2]);
        assert.ok(y > 0, `roof #${id} with normals of length ${up} looks ${y > 0 ? 'up' : 'down'}`);
      }
    }
  } finally {
    setGlobalRendererRef({ current: null });
  }
});
