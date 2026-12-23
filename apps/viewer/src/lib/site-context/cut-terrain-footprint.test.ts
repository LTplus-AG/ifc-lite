/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { anchorFootprintMask, cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';
import { reconcileTerrainReplacement } from './terrain-replacement';
import { releaseContextBudgetsAfterSceneCleanup } from './context-budget-session';

afterEach(() => {
  setGlobalRendererRef(null);
  useViewerStore.setState({ models: new Map(), siteContextModels: new Map(), hiddenEntities: new Set(), isolatedEntities: null });
  mock.restoreAll();
});

test('cutAnchorFootprintFromTerrain subtracts the anchor footprint from terrain while preserving draped texture metadata', async () => {
  const anchor = {
    ...fixtureModel('anchor-ifc'),
    geometryResult: {
      meshes: [],
      totalVertices: 0,
      totalTriangles: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        shiftedBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        hasLargeCoordinates: false,
      },
    },
  };
  const terrainMesh = {
    expressId: 1,
    ifcType: 'IfcGeographicElement',
    origin: [0, 0, 0] as [number, number, number],
    positions: new Float32Array([
      -50, 3, -50, 50, 3, -50, 50, 3, 50, -50, 3, 50,
    ]),
    normals: new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    ]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    color: [0.8, 0.78, 0.72, 1] as [number, number, number, number],
    textureRef: { textureId: -7, url: 'esri.png', repeatS: false, repeatT: false },
  };
  const terrain = {
    ...fixtureModel('terrain-dsm'),
    geometryResult: {
      meshes: [terrainMesh],
      totalVertices: 4,
      totalTriangles: 2,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
        shiftedBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
        hasLargeCoordinates: false,
      },
    },
  };

  useViewerStore.setState({
    models: new Map([['anchor-ifc', anchor], ['terrain-dsm', terrain]]),
    siteContextModels: new Map([['terrain-dsm', {
      kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    }]]),
  });

  const mask = anchorFootprintMask('anchor-ifc', 2);
  assert.ok(mask && mask.length === 2);
  const cut = await cutAnchorFootprintFromTerrain('anchor-ifc', 2);
  assert.equal(cut, true);

  const updated = useViewerStore.getState().models.get('terrain-dsm')?.geometryResult?.meshes ?? [];
  assert.equal(updated.length, 1);
  assert.ok(updated[0]!.indices.length > 6, 'clipped terrain should subdivide around the cutout');
  assert.equal(updated[0]!.textureRef?.textureId, -7, 'draped texture reference preserved');
  assert.ok(updated[0]!.uvs && updated[0]!.uvs.length === (updated[0]!.positions.length / 3) * 2, 'interpolated UVs preserved');
});

test('cutAnchorFootprintFromTerrain rolls back and keeps store consistent when GPU upload is refused', async () => {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  let failNext = true;
  mock.method(renderer, 'addMeshes', (meshes: MeshData[]) => {
    if (failNext) {
      failNext = false;
      return { ok: false as const, reason: 'device-lost' as const };
    }
    native.scene.appendToBatches(meshes, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });

  const anchor = {
    ...fixtureModel('anchor-ifc'),
    geometryResult: {
      meshes: [],
      totalVertices: 0,
      totalTriangles: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        shiftedBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        hasLargeCoordinates: false,
      },
    },
  };
  const terrainGeometry = {
    meshes: [{
      expressId: 1,
      positions: new Float32Array([-50, 3, -50, 50, 3, -50, 50, 3, 50, -50, 3, 50]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.8, 0.78, 0.72, 1] as [number, number, number, number],
    }],
    totalVertices: 4,
    totalTriangles: 2,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
      shiftedBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
      hasLargeCoordinates: false,
    },
  };
  useViewerStore.setState({
    models: new Map([
      ['anchor-ifc', anchor],
      ['terrain-dsm', { ...fixtureModel('terrain-dsm'), geometryResult: terrainGeometry }],
    ]),
    siteContextModels: new Map([['terrain-dsm', {
      kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    }]]),
  });

  const cut = await cutAnchorFootprintFromTerrain('anchor-ifc', 2);
  assert.equal(cut, false);
  assert.equal(useViewerStore.getState().models.get('terrain-dsm')?.geometryResult, terrainGeometry);
  assert.ok(useViewerStore.getState().siteContextModels.get('terrain-dsm')?.issues.some((i) => i.code === 'terrain-cut-upload-refused'));
  assert.ok(native.scene.getMeshData(1), 'rolled-back surface remains resident in scene');
});

test('cutAnchorFootprintFromTerrain cuts true baseline under active regional replacement and restores regional hole on hide', async () => {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  mock.method(renderer, 'addMeshes', (meshes: MeshData[]) => {
    native.scene.appendToBatches(meshes, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });

  const anchor = {
    ...fixtureModel('anchor-ifc'),
    geometryResult: {
      meshes: [] as MeshData[],
      totalVertices: 0,
      totalTriangles: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 8, z: 5 } },
        shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 8, z: 5 } },
        hasLargeCoordinates: false,
      },
    },
  };
  const baseGeom = {
    meshes: [{
      expressId: 10,
      positions: new Float32Array([-50, 0, -50, 50, 0, -50, 50, 0, 50, -50, 0, 50]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 1, 1, 1] as [number, number, number, number],
    }],
    totalVertices: 4,
    totalTriangles: 2,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: -50, y: 0, z: -50 }, max: { x: 50, y: 0, z: 50 } },
      shiftedBounds: { min: { x: -50, y: 0, z: -50 }, max: { x: 50, y: 0, z: 50 } },
      hasLargeCoordinates: false,
    },
  };
  // Regional overlay covers [15..45, 15..45] (disjoint from anchor [-5..5, -5..5]).
  const regionalGeom = {
    meshes: [{
      expressId: 20,
      positions: new Float32Array([15, 1, 15, 45, 1, 15, 45, 1, 45, 15, 1, 45]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 1, 1, 1] as [number, number, number, number],
    }],
    totalVertices: 4,
    totalTriangles: 2,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 15, y: 1, z: 15 }, max: { x: 45, y: 1, z: 45 } },
      shiftedBounds: { min: { x: 15, y: 1, z: 15 }, max: { x: 45, y: 1, z: 45 } },
      hasLargeCoordinates: false,
    },
  };
  const info = {
    kind: 'terrain' as const,
    origin: [0, 0, 0] as [number, number, number],
    attribution: [],
    issues: [],
    complete: true,
    terrainReplacement: { compatibilityKey: 'DSM/EGM2008', sourceId: 'src' },
    snapshot: {
      sources: [],
      frame: { crs: 'EPSG:32632', verticalCrs: 'EPSG:3855', origin: [0, 0, 0] as [number, number, number], axes: 'east-north-up' as const, unit: 'metre' as const },
      coverage: { status: 'complete' as const, requestedExtent: null, receivedExtent: null, reasons: [] },
    },
  };
  useViewerStore.setState({
    models: new Map([
      ['anchor-ifc', anchor],
      ['base', { ...fixtureModel('base'), geometryResult: baseGeom, federationAlignmentStatus: 'same-crs' as const }],
      ['regional', { ...fixtureModel('regional'), geometryResult: regionalGeom, federationAlignmentStatus: 'same-crs' as const }],
    ]),
    siteContextModels: new Map([['base', info], ['regional', info]]),
  });
  native.scene.appendToBatches(
    regionalGeom.meshes.map((m) => ({ ...m, modelIndex: modelIndices(useViewerStore.getState().models).get('regional') })),
    native.device,
    native.pipeline,
    false,
  );
  await reconcileTerrainReplacement();
  const clippedBeforeCut = useViewerStore.getState().models.get('base')!.geometryResult!;
  assert.notEqual(clippedBeforeCut, baseGeom, 'regional overlay initially clips baseline');

  // Now cut anchor pad while regional overlay is active.
  assert.equal(await cutAnchorFootprintFromTerrain('anchor-ifc', 1), true);
  const withBothCuts = useViewerStore.getState().models.get('base')!.geometryResult!;

  // Compute surface area helper (2D XZ triangle area sum).
  const xzArea = (meshes: readonly MeshData[]) => {
    let area = 0;
    for (const m of meshes) {
      for (let i = 0; i < m.indices.length; i += 3) {
        const a = m.indices[i]! * 3, b = m.indices[i + 1]! * 3, c = m.indices[i + 2]! * 3;
        const ax = m.positions[a]!, az = m.positions[a + 2]!;
        const bx = m.positions[b]!, bz = m.positions[b + 2]!;
        const cx = m.positions[c]!, cz = m.positions[c + 2]!;
        area += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
      }
    }
    return area;
  };
  const bothArea = xzArea(withBothCuts.meshes);
  // Base = 100x100 = 10000; pad = 12x12 = 144; regional = 30x30 = 900 -> ~8956.
  assert.ok(Math.abs(bothArea - (10000 - 144 - 900)) < 1, `expected both holes removed (~8956), got ${bothArea}`);

  // Hide regional overlay: regional 900 m² hole MUST be restored while the 144 m² pad cut stays!
  useViewerStore.getState().updateModel('regional', { visible: false });
  await reconcileTerrainReplacement();
  const afterRegionalHidden = useViewerStore.getState().models.get('base')!.geometryResult!;
  const restoredArea = xzArea(afterRegionalHidden.meshes);
  assert.ok(Math.abs(restoredArea - (10000 - 144)) < 1, `expected regional restored & pad kept (~9856), got ${restoredArea}`);

  native.scene.clearFlatGeometryForRebuild([], new Set());
  releaseContextBudgetsAfterSceneCleanup(native.scene, new Set());
});

// ---- #14742: cutting again --------------------------------------------------

/** Nodes per side and spacing of the IGN terrain at the panel's 100 m radius: 10,201 vertices. */
const NODES = 101;
const STEP = 2;
const SURFACE = ((NODES - 1) * STEP) ** 2;
/** The 12 x 10 m model with the default 0.25 m margin around it. */
const PAD = 12.5 * 10.5;

function terrainGrid(nodes = NODES): MeshData {
  const half = ((nodes - 1) * STEP) / 2;
  const positions = new Float32Array(nodes * nodes * 3);
  const normals = new Float32Array(nodes * nodes * 3);
  const indices: number[] = [];
  for (let row = 0; row < nodes; row += 1) {
    for (let col = 0; col < nodes; col += 1) {
      const i = row * nodes + col;
      positions.set([col * STEP - half, 30 + Math.sin(col / 9) + Math.cos(row / 7), row * STEP - half], i * 3);
      normals[i * 3 + 1] = 1;
      if (row < nodes - 1 && col < nodes - 1) indices.push(i, i + nodes, i + nodes + 1, i, i + nodes + 1, i + 1);
    }
  }
  return { expressId: 1, positions, normals, indices: new Uint32Array(indices), color: [0.8, 0.78, 0.72, 1] };
}

/** A 12 x 10 m model on `meshes`, in a real scene, so the model can be moved as the viewer moves it. */
function modelOnTerrain(meshes: MeshData[]) {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  mock.method(renderer, 'addMeshes', (added: MeshData[]) => {
    native.scene.appendToBatches(added, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });
  const bounds = { min: { x: -6, y: 30, z: -5 }, max: { x: 6, y: 38, z: 5 } };
  const coordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  useViewerStore.setState({
    models: new Map([
      ['anchor-ifc', { ...fixtureModel('anchor-ifc'), geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo } }],
      ['terrain', { ...fixtureModel('terrain'), geometryResult: { meshes, totalVertices: 0, totalTriangles: 0, coordinateInfo } }],
    ]),
    siteContextModels: new Map([['terrain', { kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0] }]]),
  });
  const terrain = () => useViewerStore.getState().models.get('terrain')!.geometryResult!.meshes;
  return {
    terrain,
    cut: () => cutAnchorFootprintFromTerrain('anchor-ifc'),
    move: (x: number, z: number) => {
      const index = modelIndices(useViewerStore.getState().models).get('anchor-ifc')!;
      native.scene.setModelTranslation(index, [x, 0, z]);
      assert.deepEqual([...native.scene.getModelTranslation(index)!], [x, 0, z]);
    },
  };
}

/** Area of the surface in plan, and whether a point has ground under it. */
function triangles(meshes: readonly MeshData[]): number[][] {
  return meshes.flatMap((mesh) => Array.from({ length: mesh.indices.length / 3 }, (_, t) => (
    [0, 1, 2].flatMap((c) => { const i = mesh.indices[t * 3 + c]! * 3; return [mesh.positions[i]!, mesh.positions[i + 2]!]; })
  )));
}
const planArea = (meshes: readonly MeshData[]) => triangles(meshes)
  .reduce((sum, [ax, az, bx, bz, cx, cz]) => sum + Math.abs((bx! - ax!) * (cz! - az!) - (cx! - ax!) * (bz! - az!)) / 2, 0);
const hasGround = (meshes: readonly MeshData[], x: number, z: number) => triangles(meshes).some(([ax, az, bx, bz, cx, cz]) => {
  const sides = [(bx! - ax!) * (z - az!) - (bz! - az!) * (x - ax!), (cx! - bx!) * (z - bz!) - (cz! - bz!) * (x - bx!), (ax! - cx!) * (z - cz!) - (az! - cz!) * (x - cx!)];
  return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
});
const vertexCount = (meshes: readonly MeshData[]) => meshes.reduce((n, mesh) => n + mesh.positions.length / 3, 0);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.5, `expected about ${expected} m², got ${actual}`);

test('a pad can be cut again and again at the same place on detailed terrain, without growing it (#14742)', async () => {
  const { cut, terrain } = modelOnTerrain([terrainGrid()]);
  const before = vertexCount(terrain());
  assert.equal(before, 10_201);

  assert.equal(await cut(), true);
  const first = terrain()[0]!;
  near(planArea(terrain()), SURFACE - PAD);
  assert.equal(hasGround(terrain(), 0.3, 0.1), false);
  assert.ok(vertexCount(terrain()) < before + 500, `only the edge of the pad adds vertices, got ${vertexCount(terrain())}`);

  for (let again = 0; again < 5; again += 1) assert.equal(await cut(), true);
  assert.deepEqual(terrain()[0]!.positions, first.positions);
  assert.deepEqual(terrain()[0]!.indices, first.indices);
});

test('after the model moved, a cut closes the old hole and opens one under the model (#14742)', async () => {
  const { cut, move, terrain } = modelOnTerrain([terrainGrid()]);
  assert.equal(await cut(), true);
  const first = terrain()[0]!;

  move(40.3, -30.7);
  assert.equal(await cut(), true);
  near(planArea(terrain()), SURFACE - PAD);
  assert.equal(hasGround(terrain(), 0.3, 0.1), true, 'the old hole is closed');
  assert.equal(hasGround(terrain(), 40.3, -30.7), false, 'the new hole is under the model');

  // Partly over the edge of the terrain, then clear of it.
  move(100, 0);
  assert.equal(await cut(), true);
  near(planArea(terrain()), SURFACE - PAD / 2);
  move(500, 0);
  assert.equal(await cut(), true);
  near(planArea(terrain()), SURFACE);

  // A pad cut has no undo of its own: moving the model back and cutting again gives the first cut.
  move(0, 0);
  assert.equal(await cut(), true);
  assert.deepEqual(terrain()[0]!.positions, first.positions);
  assert.deepEqual(terrain()[0]!.indices, first.indices);
});

test('a cut for a second model keeps the pad of the first, until that model is gone (#14742)', async () => {
  const { cut, move, terrain } = modelOnTerrain([terrainGrid()]);
  const models = useViewerStore.getState().models;
  const bounds = { min: { x: -46, y: 30, z: 25 }, max: { x: -34, y: 38, z: 35 } };
  const second = { ...models.get('anchor-ifc')!, id: 'second-ifc' };
  second.geometryResult = { ...second.geometryResult!, coordinateInfo: { ...second.geometryResult!.coordinateInfo, shiftedBounds: bounds } };
  useViewerStore.setState({ models: new Map([...models, ['second-ifc', second]]) });

  assert.equal(await cut(), true);
  assert.equal(await cutAnchorFootprintFromTerrain('second-ifc'), true);
  near(planArea(terrain()), SURFACE - 2 * PAD);
  move(40.3, -30.7);
  assert.equal(await cut(), true);
  near(planArea(terrain()), SURFACE - 2 * PAD);
  assert.equal(hasGround(terrain(), -40.3, 30.1), false, 'the pad of the second model stays');
  assert.ok(vertexCount(terrain()) < 10_201 + 1_000);

  const left = new Map(useViewerStore.getState().models);
  left.delete('second-ifc');
  useViewerStore.setState({ models: left });
  assert.equal(await cut(), true);
  near(planArea(terrain()), SURFACE - PAD);
});

test('a terrain piece the pad covered whole comes back when the model has moved (#14742)', async () => {
  const small: MeshData = { ...terrainGrid(3), expressId: 2, origin: [0, 0, 0] };
  const { cut, move, terrain } = modelOnTerrain([small]);
  assert.equal(await cut(), true);
  assert.equal(planArea(terrain()), 0);
  move(50, 0);
  assert.equal(await cut(), true);
  near(planArea(terrain()), 16);
});

test('a second cut keeps the look and the place the terrain got after the first one (#14742)', async () => {
  const { cut, move, terrain } = modelOnTerrain([terrainGrid()]);
  assert.equal(await cut(), true);
  // As draping an image and aligning the terrain again do: new colour, UVs and position buffer.
  const mesh = terrain()[0]!;
  const model = useViewerStore.getState().models.get('terrain')!;
  const uvs = Float32Array.from({ length: (mesh.positions.length / 3) * 2 }, (_, i) => mesh.positions[Math.floor(i / 2) * 3 + (i % 2) * 2]! / 100);
  const draped: MeshData = {
    ...mesh, uvs, color: [1, 1, 1, 1], positions: mesh.positions.map((value, i) => (i % 3 === 1 ? value + 5 : value)),
    textureRef: { textureId: -3, url: 'ortho.png', repeatS: false, repeatT: false },
  };
  useViewerStore.getState().updateModel('terrain', { geometryResult: { ...model.geometryResult!, meshes: [draped] } });

  move(40.3, -30.7);
  assert.equal(await cut(), true);
  const after = terrain()[0]!;
  near(planArea(terrain()), SURFACE - PAD);
  assert.equal(hasGround(terrain(), 0.3, 0.1), true);
  assert.equal(after.textureRef?.textureId, -3);
  assert.deepEqual(after.color, [1, 1, 1, 1]);
  for (let i = 0; i < after.positions.length / 3; i += 1) {
    assert.ok(after.positions[i * 3 + 1]! > 32.9, 'the new height is kept');
    assert.ok(Math.abs(after.uvs![i * 2]! - after.positions[i * 3]! / 100) < 1e-5, 'the image stays in place');
  }
});
