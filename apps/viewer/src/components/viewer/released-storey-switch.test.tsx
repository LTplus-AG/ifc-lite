/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14942: Exploded switched after a model's ordinary shapes were released from memory. The screen, clash detection and
 * exports must find them at the new storey height, next to a model whose shapes stay in memory. The viewport hooks, the
 * scene, the stored copy and the release are the real ones.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useMemo, useRef } from 'react';
import type { StoreApi } from 'zustand';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_WALL_B, parseFixtureModel } from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { useSceneLevelY } from '@/hooks/useSceneLevelY';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { releaseVerifiedGeometry, runningGeometryBacking, startGeometryBacking, stopGeometryBacking, type ReleaseState } from '@/lib/geometry-backing/active-backing';
import { releasedGeometryMetadata } from '@/lib/geometry-backing/released-geometry-metadata';
import { releasedReplaysIdle } from '@/lib/geometry-backing/released-scene-replay';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore } from '@/store';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { useFederatedGeometry } from './useFederatedGeometry.js';
import { useFilteredGeometry } from './useFilteredGeometry.js';
import { DEFAULT_STREAMING_BOUNDS } from './sceneSnapshotOwnership.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';

const WALL = FIXTURE_WALL_B, OTHER = 1000 + WALL, LIFT = 2;
const zero = { x: 0, y: 0, z: 0 }, one = { x: 1, y: 1, z: 1 };
const coordinateInfo: CoordinateInfo = { originShift: zero, originalBounds: { min: zero, max: one }, shiftedBounds: { min: zero, max: one }, hasLargeCoordinates: false };
const triangle = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });
const state = () => useViewerStore.getState();

afterEach(async () => {
  cleanup();
  const tap = await runningGeometryBacking();
  if (tap) await stopGeometryBacking(tap);
  setGlobalRendererRef({ current: null });
  state().clearAllModels();
});

async function mount() {
  const native = appearanceInstanceScene([]), camera = new Camera();
  const renderer = { getScene: () => native.scene, getGPUDevice: () => native.device, getPipeline: () => native.pipeline, getCamera: () => camera,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} } as unknown as Renderer;
  const loaded = async (id: string, idOffset: number) => ({ ...fixtureModel(id, { idOffset }), ifcDataStore: await parseFixtureModel(), maxExpressId: 88,
    geometryResult: { meshes: [triangle(idOffset + WALL)], totalTriangles: 1, totalVertices: 3, coordinateInfo } });
  const model = await loaded('m', 0), other = await loaded('other', 1000);
  useViewerStore.setState({ ...fixtureModels(model), geometryResult: null, mutationViews: new Map(), mutationVersion: 0, levelDisplayMode: 'stacked', explodedGap: 5,
    appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingMeshRotations: null, pendingMeshEdits: null, pendingMeshRemovals: null });
  setGlobalRendererRef({ current: renderer });
  const store = useViewerStore as unknown as StoreApi<ReleaseState>;
  const tap = await startGeometryBacking(store, { database: { name: `storey-switch-${process.pid}-${Math.random()}`, locks: null } } as never);
  function Viewport() {
    const s = useViewerStore();
    const indices = useMemo(() => new Map(modelIndices(s.models)), [s.models]);
    const merged = useFederatedGeometry(s.models, s.geometryResult, indices, s.geometryContentVersion);
    const { sceneGeometry: geometry, geometryVersion, geometryReplacementVersion } = useFilteredGeometry(merged, s.geometryContentVersion, s.typeVisibility, 'model');
    useGeometryStreaming({
      rendererRef: useRef<Renderer | null>(renderer), geometryKernel: 'exact', geometry, geometryVersion, geometryReplacementVersion, modelIdToIndex: indices, geometryContentVersion: s.geometryContentVersion,
      appearanceSourceGeometry: geometry ?? [], coordinateInfo, isInitialized: true, isStreaming: false,
      geometryBoundsRef: useRef({ ...DEFAULT_STREAMING_BOUNDS }), clearColorRef: useRef<[number, number, number, number]>([0, 0, 0, 1]), currentLevelY: useSceneLevelY(),
      pendingMeshColorUpdates: null, pendingColorUpdates: null, pendingMeshRemovals: s.pendingMeshRemovals,
      pendingMeshTranslations: s.pendingMeshTranslations, pendingMeshRotations: s.pendingMeshRotations,
      clearPendingMeshColorUpdates() {}, clearPendingColorUpdates() {}, clearPendingMeshRemovals: s.clearPendingMeshRemovals, pruneGeometryMeshes: s.pruneGeometryMeshes,
      clearPendingMeshTranslations: s.clearPendingMeshTranslations, clearPendingMeshRotations: s.clearPendingMeshRotations,
    });
    return null;
  }
  function Container() { useLevelDisplayEffect(); return <Viewport />; }
  render(<Container />);
  await settle();
  const idle = async () => { await settle(); await act(releasedReplaysIdle); await settle(); };
  const show = async (mode: 'stacked' | 'exploded') => { act(() => useViewerStore.setState({ levelDisplayMode: mode })); await idle(); };
  /** Release the first model, then load the second, whose shapes stay in memory. */
  const releaseFirst = async () => {
    await act(async () => { await releaseVerifiedGeometry(tap, store, renderer); });
    assert.equal(model.geometryResult.meshes[0].positions.length, 0, 'setup: released');
    act(() => useViewerStore.setState((s) => ({ models: new Map([...s.models, ['other', other]]) })));
    await idle();
    assert.ok(other.geometryResult.meshes[0].positions.length > 0, 'setup: in memory');
  };
  /** Where each wall stands: on screen, in a clash run, in an export; for the released one also its box in the panels. */
  const heights = async () => {
    const { elements } = await gatherReleasedElements();
    const exported = async (id: string, wall: number) => (await withReleasedExportGeometry((context) => withInstancedMeshes(state().models.get(id)!.geometryResult!,
      { modelId: id, idOffset: state().models.get(id)!.idOffset ?? 0, maxExpressId: 88 }, context), [id])).meshes
      .filter((mesh) => mesh.expressId === wall).map((mesh) => mesh.positions[1] + (mesh.origin?.[1] ?? 0));
    const of = async (id: string, wall: number) => ({ drawn: native.scene.getEntityBoundingBox(wall)?.min.y,
      clash: elements.filter(({ model: owner }) => owner === id).map(({ bounds }) => bounds.min[1]), exported: await exported(id, wall) });
    return { released: await of('m', WALL), other: await of('other', OTHER), box: releasedGeometryMetadata()?.bounds('m', WALL)?.min[1] };
  };
  return { show, releaseFirst, heights };
}
const all = (y: number) => { const one = { drawn: y, clash: [y], exported: [y] }; return { released: one, other: one, box: y }; };

it('#14942 a model released in Stacked stands at its storey in Exploded, on screen and read, and goes back', async () => {
  const h = await mount();
  await h.releaseFirst();
  assert.deepEqual(await h.heights(), all(0), 'setup: Stacked');
  await h.show('exploded');
  assert.deepEqual(await h.heights(), all(LIFT));
  await h.show('stacked');
  assert.deepEqual(await h.heights(), all(0));
});

it('#14942 a model released in Exploded comes down in Stacked, on screen and read', async () => {
  const h = await mount();
  await h.show('exploded');
  await h.releaseFirst();
  assert.deepEqual(await h.heights(), all(LIFT), 'setup: Exploded');
  await h.show('stacked');
  assert.deepEqual(await h.heights(), all(0));
});
