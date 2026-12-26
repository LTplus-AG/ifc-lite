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
import { modelPlacementBounds } from '../../../../../packages/renderer/src/model-placement-bounds.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_WALL_A, FIXTURE_WALL_B, parseFixtureModel } from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { usePlacementCoordinateInfo } from '@/hooks/usePlacementCoordinateInfo';
import { useSceneLevelY } from '@/hooks/useSceneLevelY';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { releaseVerifiedGeometry, runningGeometryBacking, startGeometryBacking, stopGeometryBacking, type ReleaseState } from '@/lib/geometry-backing/active-backing';
import { readbackFeeder } from '@/lib/geometry-backing/readback-measure';
import { releasedGeometryMetadata } from '@/lib/geometry-backing/released-geometry-metadata';
import { releasedReplaysIdle } from '@/lib/geometry-backing/released-scene-replay';
import { subscribePlacementBounds } from '@/lib/model-placement/bounds-revision';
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
const triangle = (expressId: number, x = 0): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });
const state = () => useViewerStore.getState();

afterEach(async () => {
  cleanup();
  const tap = await runningGeometryBacking();
  if (tap) await stopGeometryBacking(tap);
  setGlobalRendererRef({ current: null });
  state().clearAllModels();
});

/** `released`: the wall of the model that is released first. Wall A stands on the lowest storey, which is never lifted. */
async function mount(released = WALL) {
  const native = appearanceInstanceScene([]), camera = new Camera();
  let fed: readonly MeshData[] | null = null;
  const renderer = { getScene: () => native.scene, getGPUDevice: () => native.device, getPipeline: () => native.pipeline, getCamera: () => camera,
    getModelPlacementBounds: (modelIndex: number, handle?: { id: number }, translation?: readonly [number, number, number]) =>
      modelPlacementBounds(native.scene, null, modelIndex, handle, translation),
    pick: async () => ({ expressId: released, modelIndex: 0, worldXYZ: { x: 0, y: native.scene.getEntityBoundingBox(released)?.min.y ?? 0, z: 0 } }),
    setReadbackRaycastMeshes: (meshes: readonly MeshData[] | null) => { fed = meshes; }, getPickGeometryRevision: () => native.scene.getPickGeometryRevision(),
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} } as unknown as Renderer;
  const loaded = async (id: string, idOffset: number, wall = WALL) => ({ ...fixtureModel(id, { idOffset }), ifcDataStore: await parseFixtureModel(), maxExpressId: 88,
    geometryResult: { meshes: [triangle(idOffset + wall)], totalTriangles: 1, totalVertices: 3, coordinateInfo } });
  const model = await loaded('m', 0, released), other = await loaded('other', 1000);
  useViewerStore.setState({ ...fixtureModels(model), geometryResult: null, mutationViews: new Map(), mutationVersion: 0, levelDisplayMode: 'stacked', explodedGap: 5,
    appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingMeshRotations: null, pendingMeshEdits: null, pendingMeshRemovals: null });
  setGlobalRendererRef({ current: renderer });
  const store = useViewerStore as unknown as StoreApi<ReleaseState>;
  const tap = await startGeometryBacking(store, { database: { name: `storey-switch-${process.pid}-${Math.random()}`, locks: null } } as never);
  let placed: CoordinateInfo | undefined;
  function Viewport() {
    const s = useViewerStore();
    const indices = useMemo(() => new Map(modelIndices(s.models)), [s.models]);
    const merged = useFederatedGeometry(s.models, s.geometryResult, indices, s.geometryContentVersion);
    placed = usePlacementCoordinateInfo(merged?.coordinateInfo);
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
  /** Add the second model (whose shapes stay in memory) without releasing `m` again. */
  const addOther = async () => {
    act(() => useViewerStore.setState((s) => ({ models: new Map([...s.models, ['other', other]]) })));
    await idle();
    assert.ok(other.geometryResult.meshes[0].positions.length > 0, 'setup: in memory');
  };
  /** Release the first model, then load the second, whose shapes stay in memory. */
  const releaseFirst = async () => {
    await act(async () => { await releaseVerifiedGeometry(tap, store, renderer); });
    assert.equal(model.geometryResult.meshes[0].positions.length, 0, 'setup: released');
    await addOther();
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
  /** Add a mesh of the released wall that stays in memory, further along X: a new geometry object around the same list, as when loading. */
  const addPiece = async (x: number) => {
    const now = state().models.get('m')!;
    now.geometryResult!.meshes.push(triangle(released, x));
    act(() => useViewerStore.setState((s) => ({ models: new Map([...s.models, ['m', { ...now, geometryResult: { ...now.geometryResult! } }]]) })));
    await idle();
  };
  const redrawAll = async () => { act(() => useViewerStore.setState((s) => ({ geometryContentVersion: s.geometryContentVersion + 1 }))); await idle(); };
  /** Hover the released wall as the measuring tool does. */
  const hover = () => readbackFeeder(renderer).prepare(0, 0);
  /** The heights at which the pointer meets the wall's pieces, by where they start along X. Null: nothing was fed. */
  const pointer = () => fed && Object.fromEntries(fed.filter((mesh) => mesh.expressId === released)
    .map((mesh) => [mesh.positions[0] + (mesh.origin?.[0] ?? 0), mesh.positions[1] + (mesh.origin?.[1] ?? 0)]));
  const drawnBox = (wall: number) => { const box = native.scene.getEntityBoundingBox(wall); return box && { x: [box.min.x, box.max.x], y: [box.min.y, box.max.y] }; };
  const placedY = () => placed && [placed.shiftedBounds.min.y, placed.shiftedBounds.max.y];
  return { show, idle, addOther, releaseFirst, heights, tap, store, renderer, addPiece, redrawAll, hover, pointer, drawnBox, placedY };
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

it('#14942 what the pointer was given before a switch, or while the shapes are drawn again, is dropped when they stand', async () => {
  const h = await mount();
  await act(async () => { await releaseVerifiedGeometry(h.tap, h.store, h.renderer); });
  assert.equal(await h.hover(), 'fed');
  assert.deepEqual(h.pointer(), { 0: 0 }, 'setup: Stacked');
  act(() => useViewerStore.setState({ levelDisplayMode: 'exploded' }));
  assert.equal(h.pointer(), null, 'the old height is gone at once');
  const early = h.hover();
  await h.idle();
  await early;
  assert.ok([null, LIFT].includes(h.pointer()?.[0] ?? null), 'a hover during the redraw leaves nothing at the old height');
  assert.equal(await h.hover(), 'fed');
  assert.deepEqual(h.pointer(), { 0: LIFT });
});

it('#14942 a released and a resident piece of one element stand at one height after the redraw, on screen and for the pointer', async () => {
  const h = await mount();
  await act(async () => { await releaseVerifiedGeometry(h.tap, h.store, h.renderer); });
  await h.addPiece(5);
  await h.tap.seal();
  await h.show('exploded');
  assert.deepEqual(h.drawnBox(WALL), { x: [0, 6], y: [LIFT, LIFT + 1] });
  assert.equal(await h.hover(), 'fed');
  assert.deepEqual(h.pointer(), { 0: LIFT, 5: LIFT });
});

it('#14942 a wall in memory follows a switch that lifts no released wall, after released ones were drawn again', async () => {
  const h = await mount(FIXTURE_WALL_A);
  await h.releaseFirst();
  await h.redrawAll();
  await h.show('exploded');
  assert.deepEqual(h.drawnBox(FIXTURE_WALL_A)?.y, [0, 1]);
  assert.deepEqual(h.drawnBox(OTHER)?.y, [LIFT, LIFT + 1]);
});

it('#14952 a wall in memory is drawn where it was moved by hand, after released ones were drawn again', async () => {
  const h = await mount();
  await h.releaseFirst();
  await h.redrawAll();
  act(() => state().setPendingMeshTranslations(new Map([[OTHER, [3, 0, 0]]]), undefined, 'own'));
  act(() => state().setPendingMeshTranslations(new Map([[OTHER, [2, 0, 0]]]), undefined, 'own')); // the next step of a drag
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await h.idle();
  assert.deepEqual(h.drawnBox(OTHER)?.x, [5, 6]);
  assert.deepEqual(h.drawnBox(WALL)?.x, [0, 1]);
  assert.equal(state().models.get('other')!.geometryResult!.meshes[0].positions[0], 5);
});

it('#15013 Exploded and hiding a second model refresh placed section bounds after released replay without looping', async () => {
  const h = await mount();
  await act(async () => { await releaseVerifiedGeometry(h.tap, h.store, h.renderer); });
  assert.deepEqual(h.placedY(), [0, 1], 'setup: Stacked placed bounds');
  let publishes = 0;
  const off = subscribePlacementBounds(() => { publishes += 1; });
  try {
    await h.show('exploded');
    assert.deepEqual(h.placedY(), [LIFT, LIFT + 1], 'Exploded replay refreshes placed bounds for section/drawing cut height');
    assert.equal(publishes, 1, 'exactly one placement bounds publish on completed Exploded replay');
    await h.idle();
    assert.equal(publishes, 1, 'no feedback loop after placement bounds refresh');

    await h.show('stacked');
    assert.deepEqual(h.placedY(), [0, 1], 'Stacked replay refreshes placed bounds back down');
    assert.equal(publishes, 2, 'exactly one publish on Stacked replay');

    // Add a resident second model in Exploded (so model 1's live bounds [LIFT, LIFT + 1] differ from the fallback [0, 1]),
    // then hide the second model: the scene clears synchronously and replays model 1 asynchronously, refreshing placed bounds.
    await h.show('exploded');
    await h.addOther();
    await h.redrawAll();
    const beforeHide = publishes;
    act(() => state().setModelVisibility('other', false));
    await h.idle();
    assert.deepEqual(h.placedY(), [LIFT, LIFT + 1], 'hiding second model refreshes placed bounds once released replay restores model 1');
    assert.equal(publishes, beforeHide + 1, 'exactly one publish when released replay restores model 1 after hiding model 2');
    await h.idle();
    assert.equal(publishes, beforeHide + 1, 'no feedback loop after hiding model 2');
  } finally {
    off();
  }
});
