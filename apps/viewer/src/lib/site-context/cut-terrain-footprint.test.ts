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
