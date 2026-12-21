/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { useViewerStore } from '@/store';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { reconcileTerrainReplacement } from './terrain-replacement';
import { releaseContextBudgetsAfterSceneCleanup, releaseContextBudgetsAfterRendererDestroyed, contextBudgetLedger } from './context-budget-session';
import { siteContextSpatialReference } from './site-context-model';
import { modelIndices } from '@/lib/model-placement/model-indices';

const initial = useViewerStore.getState();
afterEach(() => { setGlobalRendererRef(null); useViewerStore.setState(initial, true); mock.restoreAll(); });
function geometry(id: number, regional = false): GeometryResult {
  const mesh: MeshData = { expressId: id, positions: new Float32Array(regional ? [0, 1, 0, 2, 1, 0, 0, 1, 2] : [0, 0, 0, 2, 0, 0, 2, 0, 2, 0, 0, 2]),
    normals: new Float32Array(regional ? [0, 1, 0, 0, 1, 0, 0, 1, 0] : [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array(regional ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]), color: [1, 1, 1, 1] };
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 1, z: 2 } };
  return { meshes: [mesh], totalVertices: mesh.positions.length / 3, totalTriangles: mesh.indices.length / 3,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } };
}
function info(key: string, status: 'complete' | 'partial' = 'complete'): SiteContextModelInfo {
  return { kind: 'terrain', origin: [0, 0, 0], attribution: [], issues: [], complete: true,
    terrainReplacement: { compatibilityKey: key, sourceId: key }, snapshot: { sources: [],
      frame: { crs: 'EPSG:32632', verticalCrs: 'EPSG:3855', origin: [0, 0, 0], axes: 'east-north-up', unit: 'metre' },
      coverage: { status, requestedExtent: null, receivedExtent: null, reasons: [] } } };
}
// P3 actual lifecycle: shared Rust clipping changes real Scene geometry; hiding
// or removing a compatible regional source restores exact baseline buffers.
test('compatible complete regional terrain clips, then hide/removal restores baseline', async () => {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  let refusedUploads = 0;
  mock.method(renderer, 'addMeshes', (meshes: MeshData[]) => {
    if (refusedUploads > 0) { refusedUploads--; return { ok: false as const, reason: 'device-lost' as const }; }
    native.scene.appendToBatches(meshes, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });
  const base = geometry(1), regional = geometry(2, true);
  // Canonical primary loads have no federated status; the second same-frame
  // model resolves to identity. Exercise the statuses observed in Chrome.
  const spatialReference = siteContextSpatialReference({ origin: [0, 0, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' }, 'terrain', true);
  const baselineModel = { ...fixtureModel('base'), geometryResult: base, spatialReference };
  const regionalModel = { ...fixtureModel('regional'), geometryResult: regional, spatialReference, federationAlignmentStatus: 'identity' as const };
  useViewerStore.setState({ models: new Map([['base', baselineModel], ['regional', regionalModel]]), siteContextModels: new Map([['base', info('DSM/EGM2008')], ['regional', info('different')]]) });
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base, 'incompatible source retains exact baseline');
  useViewerStore.getState().registerSiteContextModel('regional', info('DSM/EGM2008', 'partial'));
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base, 'partial received query retains exact baseline');
  useViewerStore.getState().registerSiteContextModel('regional', info('DSM/EGM2008'));
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base, 'decoded store geometry without GPU admission cannot remove baseline');
  native.scene.appendToBatches(regional.meshes.map(mesh => ({ ...mesh, modelIndex: modelIndices(useViewerStore.getState().models).get('regional') })), native.device, native.pipeline, false);
  await reconcileTerrainReplacement();
  assert.notEqual(useViewerStore.getState().models.get('base')!.geometryResult, base);
  assert.ok(native.scene.getResidentGpuBytes().total > 0);
  assert.ok(contextBudgetLedger.snapshot().used.decodedBytes < 1024 * 1024, 'retained buffers release the temporary 64 MiB working allowance');
  useViewerStore.setState({ hiddenEntities: new Set([2]) });
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base, 'hidden received geometry no longer masks baseline');
  useViewerStore.setState({ hiddenEntities: new Set() });
  await reconcileTerrainReplacement();
  assert.notEqual(useViewerStore.getState().models.get('base')!.geometryResult, base);
  refusedUploads = 2; // Restore and rollback both refuse: CPU recovery must retain the baseline.
  useViewerStore.getState().updateModel('regional', { visible: false });
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base);
  assert.ok(native.scene.hasQueuedMeshes());
  assert.ok(useViewerStore.getState().siteContextModels.get('base')!.issues.some(issue => issue.code === 'terrain-replacement-upload-refused'));
  native.scene.flushPending(native.device, native.pipeline);
  native.scene.finalizeStreaming(native.device, native.pipeline);
  assert.ok(native.scene.getMeshData(1));
  useViewerStore.getState().updateModel('regional', { visible: true });
  await reconcileTerrainReplacement();
  assert.notEqual(useViewerStore.getState().models.get('base')!.geometryResult, base);
  useViewerStore.setState({ models: new Map([['base', useViewerStore.getState().models.get('base')!]]) });
  await reconcileTerrainReplacement();
  assert.equal(useViewerStore.getState().models.get('base')!.geometryResult, base);
  native.scene.clearFlatGeometryForRebuild([], new Set());
  releaseContextBudgetsAfterSceneCleanup(native.scene, new Set());
});

test('#13091 removing retained terrain after viewport destruction refunds derived ownership without a remount', async () => {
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
  const base = geometry(1), regional = geometry(2, true);
  useViewerStore.setState({ models: new Map([
    ['base', { ...fixtureModel('base'), geometryResult: base, federationAlignmentStatus: 'same-crs' as const }],
    ['regional', { ...fixtureModel('regional'), geometryResult: regional, federationAlignmentStatus: 'same-crs' as const }],
  ]), siteContextModels: new Map([['base', info('same')], ['regional', info('same')]]) });
  native.scene.appendToBatches(regional.meshes.map(mesh => ({ ...mesh, modelIndex: modelIndices(useViewerStore.getState().models).get('regional') })), native.device, native.pipeline, false);
  await reconcileTerrainReplacement();
  assert.ok(contextBudgetLedger.snapshot().used.decodedBytes > 0);
  native.scene.clear();
  releaseContextBudgetsAfterRendererDestroyed(native.scene, new Set(['base', 'regional']));
  setGlobalRendererRef(null);
  useViewerStore.setState({ models: new Map() });
  await reconcileTerrainReplacement();
  assert.equal(contextBudgetLedger.snapshot().used.decodedBytes, 0);
  assert.equal(contextBudgetLedger.snapshot().used.gpuBytes, 0);
});

test('failed baseline restore with rollback remains retryable on recovery and preserves preAlignment vertex alignment', async () => {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  let refusedUploads = 0;
  mock.method(renderer, 'addMeshes', (meshes: MeshData[]) => {
    if (refusedUploads > 0) { refusedUploads--; return { ok: false as const, reason: 'device-lost' as const }; }
    native.scene.appendToBatches(meshes, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });

  const base = geometry(1), regional = geometry(2, true);
  const originalPreAlignment = {
    positions: [new Float32Array(base.meshes[0]!.positions)],
    normals: [new Float32Array(base.meshes[0]!.normals)],
    origins: [[10, 0, -20] as [number, number, number]],
    coordinateInfo: base.coordinateInfo,
    geometryAabbs: [{ min: [0, 0, 0] as [number, number, number], max: [2, 1, 2] as [number, number, number] }],
    instancedGeometryAabbs: undefined,
  };
  useViewerStore.setState({
    models: new Map([
      ['base', { ...fixtureModel('base'), geometryResult: base, preAlignment: originalPreAlignment, federationAlignmentStatus: 'same-crs' as const }],
      ['regional', { ...fixtureModel('regional'), geometryResult: regional, federationAlignmentStatus: 'same-crs' as const }],
    ]),
    siteContextModels: new Map([['base', info('same')], ['regional', info('same')]]),
  });
  native.scene.appendToBatches(
    regional.meshes.map(mesh => ({ ...mesh, modelIndex: modelIndices(useViewerStore.getState().models).get('regional') })),
    native.device,
    native.pipeline,
    false,
  );

  // Clip baseline and verify preAlignment stays vertex-count aligned with the clipped geometry.
  await reconcileTerrainReplacement();
  const clippedModel = useViewerStore.getState().models.get('base')!;
  assert.notEqual(clippedModel.geometryResult, base);
  assert.ok(clippedModel.preAlignment, 'rigid translation keeps aligned preAlignment');
  assert.equal(
    clippedModel.preAlignment.positions[0]!.length,
    clippedModel.geometryResult!.meshes[0]!.positions.length,
    'preAlignment vertex count matches clipped mesh vertex count',
  );

  // Hide regional overlay while GPU refuses only the restore upload (rollback succeeds!).
  refusedUploads = 1;
  useViewerStore.getState().updateModel('regional', { visible: false });
  await reconcileTerrainReplacement();
  assert.notEqual(useViewerStore.getState().models.get('base')!.geometryResult, base, 'rollback retains clipped surface temporarily');
  assert.ok(useViewerStore.getState().siteContextModels.get('base')!.issues.some(i => i.code === 'terrain-replacement-upload-refused'));

  // Now GPU recovers (refusedUploads = 0): reconciling again MUST retry and restore baseline + original preAlignment!
  await reconcileTerrainReplacement();
  const restoredModel = useViewerStore.getState().models.get('base')!;
  assert.equal(restoredModel.geometryResult, base, 'baseline restored after recovery without being stuck in refused');
  assert.equal(restoredModel.preAlignment, originalPreAlignment, 'original preAlignment restored verbatim');

  native.scene.clearFlatGeometryForRebuild([], new Set());
  releaseContextBudgetsAfterSceneCleanup(native.scene, new Set());
});
