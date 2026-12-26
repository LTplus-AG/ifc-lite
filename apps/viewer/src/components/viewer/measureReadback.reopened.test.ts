/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: measuring and snapping on a model reopened from the browser's stored
 * copy reads stored ordinary (flat) shapes via the canonical stored-shape path,
 * snaps identically to first opening, refuses unreadable/displaced copies
 * without falling back to partial instanced hits, coalesces reads, and drops
 * cached meshes on leaving Measure mode.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { Camera, RaycastEngine, type Renderer } from '@ifc-lite/renderer';
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { feedReadbackAt } from '@/lib/geometry-backing/readback-measure';
import { storedMeasureFeeder } from '@/lib/geometry-backing/stored-measure-readback';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { getDefaultEdgeLockState } from '@/store/slices/measurementSlice';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture';
import { projectToCssScreen } from '@/utils/projectScreen';
import { syncMeasureScreenCoords } from './measureHandlers.js';
import { handlePointClick, hoverMeasurePointAt } from './measurePointMode.js';
import { cancelMeasureReadbacks, setMeasureReadbackGateLoaderForTest } from './measureReadback.js';
import { measureReadbacksIdle } from './measureReadbackGate.js';
import { measureSnapToggle } from './measureSnapToggle.js';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { snapshotTypeIndex } from './snapshot-type-index.js';
import { TypeHiddenIndex } from './type-hidden-index.js';

function makeCanvas(width = 800, height = 600): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: height });
  canvas.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}),
  });
  return canvas;
}

function wireRaycastRenderer(
  pos: [number, number, number],
  target: [number, number, number],
): { renderer: Renderer; camera: Camera; canvas: HTMLCanvasElement; engine: RaycastEngine } {
  const base = getGlobalRenderer();
  assert.ok(base, 'fixture installed a global renderer');
  const canvas = makeCanvas(800, 600);
  const camera = new Camera();
  camera.setAspect(800 / 600);
  camera.setPosition(pos[0], pos[1], pos[2]);
  camera.setTarget(target[0], target[1], target[2]);
  camera.setUp(0, 1, 0);
  const scene = base.getScene();
  const engine = new RaycastEngine(camera, scene, canvas);
  const renderer: Renderer = Object.assign(base, {
    getCamera: () => camera,
    getCanvas: () => canvas,
    getPickGeometryRevision: () => ('getPickGeometryRevision' in scene && typeof scene.getPickGeometryRevision === 'function' ? scene.getPickGeometryRevision() : 0),
    getPickClipRevision: () => 0,
    raycastScene: (...args: Parameters<RaycastEngine['raycastScene']>) => engine.raycastScene(...args),
    raycastSceneMagnetic: (...args: Parameters<RaycastEngine['raycastSceneMagnetic']>) => engine.raycastSceneMagnetic(...args),
    setReadbackRaycastMeshes: (...args: Parameters<RaycastEngine['setReadbackMeshes']>) => engine.setReadbackMeshes(...args),
  });
  return { renderer, camera, canvas, engine };
}

function makeMeasureContext(
  renderer: Renderer,
  camera: Camera,
  canvas: HTMLCanvasElement,
  snapEnabled = true,
  hiddenIds: Set<number> = new Set<number>(),
): { ctx: MouseHandlerContext; snapped: Array<unknown> } {
  const snapped: Array<unknown> = [];
  const ctx = {
    canvas,
    renderer,
    camera,
    activeToolRef: { current: 'measure' },
    snapEnabledRef: { current: snapEnabled },
    edgeLockStateRef: { current: getDefaultEdgeLockState() },
    hiddenEntitiesRef: { current: hiddenIds },
    isolatedEntitiesRef: { current: null },
    lastHoverSnapTimeRef: { current: 0 },
    lastCameraStateRef: { current: null },
    measureRaycastFrameRef: { current: null },
    measureRaycastPendingRef: { current: false },
    HOVER_SNAP_THROTTLE_MS: 0,
    setSnapTarget: (target: unknown) => { snapped.push(target); },
    setSnapVisualization: () => {},
    setEdgeLock: () => {},
    clearEdgeLock: () => {},
    updateMeasurementScreenCoords: () => {},
    mouseState: { isDragging: false, didDrag: false, startX: 0, startY: 0 },
  } as unknown as MouseHandlerContext;
  return { ctx, snapped };
}

async function settleReadback(): Promise<void> {
  // Yield past `viaReadback`'s lazy gate import promise before awaiting the gate chain.
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  await measureReadbacksIdle();
}

function wallInFrontOf(expressId: number, x: number, zOffset: number): MeshData {
  const base = wall(expressId, x, [1, 0.5, 0, 1]);
  const positions = base.positions.slice();
  for (let i = 2; i < positions.length; i += 3) positions[i] += zOffset;
  return {
    ...base,
    positions,
    geometryAabb: { min: [x, 0, zOffset], max: [x + 1, 1, 1 + zOffset] },
  };
}

describe('Measuring and snapping on reopened models (#14770)', () => {
  before(installBrowser);
  after(restoreBrowser);
  beforeEach(() => {
    cancelMeasureReadbacks();
    discardInstancedShards();
    useViewerStore.setState({
      activeTool: 'measure',
      measureMode: 'point',
      measurePointLast: null,
      measurePointLive: null,
      mutationViews: new Map(),
      modelPlacement: emptyPlacementState(),
    });
  });

  it('hits and snaps to a reopened model\'s stored flat wall identically to first opening', async () => {
    // Wall 5 has a flat box at x=[20..21], y=[0..1], z=[0..1] (far from instanced walls at x=[-0.5..7]).
    await firstOpening(OCCURRENCES);
    const first = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const firstHarness = makeMeasureContext(first.renderer, first.camera, first.canvas, false);
    handlePointClick(firstHarness.ctx, 400, 300);
    await settleReadback();
    const firstPlaced = useViewerStore.getState().measurePointLast;
    assert.ok(firstPlaced, 'first opening places a point on flat Wall 5');
    assert.ok(
      Math.abs(firstPlaced.x - 20.5) < 0.05 && Math.abs(firstPlaced.y - 0.5) < 0.05 && Math.abs(firstPlaced.z - 1.0) < 0.05,
      `first opening hits front face center (20.5, 0.5, 1), got ${JSON.stringify(firstPlaced)}`,
    );

    await reopen();
    useViewerStore.setState({ activeTool: 'measure', measureMode: 'point', measurePointLast: null, measurePointLive: null });
    const reopened = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const reopenedHarness = makeMeasureContext(reopened.renderer, reopened.camera, reopened.canvas, false);
    handlePointClick(reopenedHarness.ctx, 400, 300);
    await settleReadback();
    const reopenedPlaced = useViewerStore.getState().measurePointLast;
    assert.ok(reopenedPlaced, 'reopened model places a point on flat Wall 5');
    assert.ok(Math.abs(reopenedPlaced.x - firstPlaced.x) < 1e-3 && Math.abs(reopenedPlaced.y - firstPlaced.y) < 1e-3 && Math.abs(reopenedPlaced.z - firstPlaced.z) < 1e-3,
      `reopened hit matches first opening (${JSON.stringify(reopenedPlaced)} vs ${JSON.stringify(firstPlaced)})`);

    // Magnetic vertex snap near flat Wall 5's top-left corner (20, 1, 1) through handlePointClick.
    const corner = projectToCssScreen(reopened.camera, reopened.canvas, { x: 20, y: 1, z: 1 });
    assert.ok(corner);
    const snapHarness = makeMeasureContext(reopened.renderer, reopened.camera, reopened.canvas, true);
    useViewerStore.setState({ measurePointLast: null, measurePointLive: null });
    handlePointClick(snapHarness.ctx, corner.x + 2, corner.y + 2);
    await settleReadback();
    const snappedPlaced = useViewerStore.getState().measurePointLast;
    assert.ok(snappedPlaced, 'magnetic snap click places a point on flat Wall 5 corner');
    assert.ok(
      Math.hypot(snappedPlaced.x - 20, snappedPlaced.y - 1, snappedPlaced.z - 1) < 0.05,
      `snaps to exact corner (20, 1, 1), got ${JSON.stringify(snappedPlaced)}`,
    );
  });

  it('places stored flat shapes at a translated model\'s current position', async () => {
    await firstOpening(OCCURRENCES);
    const scene = await reopen();
    scene.setModelTranslation(0, [50, 0, 0]);
    useViewerStore.setState({
      activeTool: 'measure',
      measureMode: 'point',
      measurePointLast: null,
      modelPlacement: importPlacements(
        emptyPlacementState(),
        new Map([[MODEL, { translation: [50, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]),
      ),
    });
    const rig = wireRaycastRenderer([70.5, 0.5, 5], [70.5, 0.5, 0.5]);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, false);
    handlePointClick(harness.ctx, 400, 300);
    await settleReadback();
    const placed = useViewerStore.getState().measurePointLast;
    assert.ok(placed, 'hits translated flat Wall 5');
    assert.ok(
      Math.abs(placed.x - 70.5) < 0.05 && Math.abs(placed.y - 0.5) < 0.05 && Math.abs(placed.z - 1.0) < 0.05,
      `hits translated front face center (70.5, 0.5, 1), got ${JSON.stringify(placed)}`,
    );
  });

  it('refuses cleanly without partial instanced hits when the stored copy cannot be read', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    disk.files.delete('cpu.bin');
    // Aim at instanced Wall 4 (x=[6..7], y=[0..1], z=[0..1]) which IS in memory: must still refuse!
    const rig = wireRaycastRenderer([6.5, 0.5, 5], [6.5, 0.5, 0.5]);
    const outcome = await feedReadbackAt(rig.renderer, 400, 300, {});
    assert.equal(outcome, 'unavailable');
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas);
    handlePointClick(harness.ctx, 400, 300);
    await settleReadback();
    assert.equal(useViewerStore.getState().measurePointLast, null, 'never places a partial instanced hit on an unreadable model');
  });

  it('refuses a turned reopened model instead of measuring unrotated stored shapes', async () => {
    await firstOpening(OCCURRENCES);
    const scene = await reopen();
    scene.setModelRotation(0, Math.PI / 2, [0, 0, 0]);
    useViewerStore.setState({
      activeTool: 'measure',
      measureMode: 'point',
      measurePointLast: null,
      modelPlacement: importPlacements(
        emptyPlacementState(),
        new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }]]),
      ),
    });
    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const outcome = await feedReadbackAt(rig.renderer, 400, 300, {});
    assert.equal(outcome, 'unavailable');
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas);
    handlePointClick(harness.ctx, 400, 300);
    await settleReadback();
    assert.equal(useViewerStore.getState().measurePointLast, null);
  });

  it('ignores a hidden reopened model with an unreadable copy', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    addStoredModel('annex', null, false);
    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas);
    handlePointClick(harness.ctx, 400, 300);
    await settleReadback();
    assert.ok(useViewerStore.getState().measurePointLast, 'hidden unreadable annex does not block measuring house');
  });

  it('coalesces concurrent reads and re-reads when a second stored model is revealed mid-read', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    // Annex has a flat wall at x=[35..36], y=[0..1], z=[0..1], initially hidden.
    addStoredModel('annex', [wall(1, 35, [0, 1, 0, 1])], false);
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let inFlight = 0, maxInFlight = 0, readCalls = 0;
    let firstStarted = false;
    let releaseFirst = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readCalls++;
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try {
          if (readCalls === 1) {
            firstStarted = true;
            await new Promise<void>((done) => { releaseFirst = done; });
          }
          return await backing.readMeshes();
        } finally {
          inFlight--;
        }
      },
    });

    const rig = wireRaycastRenderer([35.5, 0.5, 5], [35.5, 0.5, 0.5]);
    try {
      const p1 = feedReadbackAt(rig.renderer, 400, 300, {});
      for (let i = 0; i < 40 && !firstStarted; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(firstStarted, 'expected feedReadbackAt to start stored-shape read');
      const p2 = feedReadbackAt(rig.renderer, 400, 300, {});
      assert.equal(maxInFlight, 1, 'concurrent callers coalesce onto one in-flight read');
      // Reveal annex while house's first read is still running.
      useViewerStore.setState(({ models }) => ({
        models: new Map(models).set('annex', { ...models.get('annex')!, visible: true }),
      }));
      releaseFirst();
      const [o1, o2] = await Promise.all([p1, p2]);
      assert.equal(maxInFlight, 1, 'never runs overlapping reads even during roster re-read');
      assert.equal(o1, 'fed');
      assert.equal(o2, 'fed');
      const hit = rig.renderer.raycastScene(400, 300);
      assert.ok(hit, 'newly revealed annex flat wall is hit after roster re-read');
      assert.ok(Math.abs(hit.intersection.point.x - 35.5) < 0.05);
    } finally {
      releaseFirst();
    }
  });

  it('drops cached readback meshes from the renderer when leaving Measure mode', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    assert.equal(await feedReadbackAt(rig.renderer, 400, 300, {}), 'fed');
    assert.ok(rig.renderer.raycastScene(400, 300), 'flat wall is hit while Measure is active');

    useViewerStore.setState({ activeTool: 'select' });
    assert.equal(rig.renderer.raycastScene(400, 300), null, 'leaving Measure drops stored flat meshes from raycast');
  });

  it('waits while a reopened model\'s drawn scene is still reading its data instead of missing flat walls (#14752)', async () => {
    await firstOpening(OCCURRENCES);
    await reopen({
      inGap: async () => {
        useViewerStore.setState({ activeTool: 'measure', measureMode: 'point', measurePointLast: null, measurePointLive: null });
        const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
        const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, false);
        handlePointClick(harness.ctx, 400, 300);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        assert.equal(useViewerStore.getState().measurePointLast, null, 'waits while drawn stored scene is still reading');
      },
    });
    await settleReadback();
    const placed = useViewerStore.getState().measurePointLast;
    assert.ok(placed, 'places point on flat Wall 5 once reopen publishes and stored shapes are read');
    assert.ok(
      Math.abs(placed.x - 20.5) < 0.05 && Math.abs(placed.y - 0.5) < 0.05 && Math.abs(placed.z - 1.0) < 0.05,
      `hits front face center (20.5, 0.5, 1), got ${JSON.stringify(placed)}`,
    );
  });

  it('refuses without hanging or placing a partial point when a drawn stored scene read is withdrawn (#14752)', async () => {
    await firstOpening(OCCURRENCES);
    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, false);
    const endRead = storedSceneDrawn({ id: MODEL, name: 'house.ifc' });
    try {
      handlePointClick(harness.ctx, 400, 300);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      assert.equal(useViewerStore.getState().measurePointLast, null, 'waits while drawn stored scene read is open');

      endRead(false);
      await settleReadback();
      assert.equal(useViewerStore.getState().measurePointLast, null, 'never places a point for a click on a withdrawn stored scene');
    } finally {
      endRead(false);
    }

    // Once the withdrawn read has ended, subsequent clicks measure normally against whatever is loaded.
    handlePointClick(harness.ctx, 400, 300);
    await settleReadback();
    const placed = useViewerStore.getState().measurePointLast;
    assert.ok(placed, 'measuring resumes normally after the withdrawn read ends');
    assert.ok(Math.abs(placed.x - 20.5) < 0.05 && Math.abs(placed.z - 1.0) < 0.05);
  });

  it('measures stored type-library shapes (geometryClass 2) in Types view and hides them in Model view', async () => {
    const typeWall: MeshData = { ...wall(8, 30, [0.8, 0.8, 0.2, 1]), ifcType: 'IfcWallType', geometryClass: 2 };
    await firstOpening(OCCURRENCES, [typeWall]);
    const firstMeshes = useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes ?? [];
    const { typeVisibility, structuralViewMode } = useViewerStore.getState();
    const baseSettings = { hasOccurrenceGeometry: true, typeVisibility, structuralViewMode };
    const firstIndex = new TypeHiddenIndex();
    const firstTypesHidden = firstIndex.update(firstMeshes, { ...baseSettings, viewMode: 'types' as const }).ids;
    const firstModelHidden = firstIndex.update(firstMeshes, { ...baseSettings, viewMode: 'model' as const }).ids;

    const firstRig = wireRaycastRenderer([30.5, 0.5, 5], [30.5, 0.5, 0.5]);
    const firstTypesHarness = makeMeasureContext(firstRig.renderer, firstRig.camera, firstRig.canvas, false, firstTypesHidden);
    handlePointClick(firstTypesHarness.ctx, 400, 300);
    await settleReadback();
    const firstPlaced = useViewerStore.getState().measurePointLast;
    assert.ok(firstPlaced, 'first opening measures geometryClass 2 shape in Types view');
    assert.ok(Math.abs(firstPlaced.x - 30.5) < 0.05 && Math.abs(firstPlaced.z - 1.0) < 0.05);

    useViewerStore.setState({ measurePointLast: null, measurePointLive: null });
    const firstModelHarness = makeMeasureContext(firstRig.renderer, firstRig.camera, firstRig.canvas, false, firstModelHidden);
    handlePointClick(firstModelHarness.ctx, 400, 300);
    await settleReadback();
    assert.equal(useViewerStore.getState().measurePointLast, null, 'first opening does not hit geometryClass 2 shape in Model view');

    await reopen();
    const reopenedIndex = snapshotTypeIndex();
    assert.ok(reopenedIndex, 'reopen installed snapshot type index');
    const reopenedTypesHidden = reopenedIndex.hiddenFor({ ...baseSettings, viewMode: 'types' }).ids;
    const reopenedModelHidden = reopenedIndex.hiddenFor({ ...baseSettings, viewMode: 'model' }).ids;

    useViewerStore.setState({ activeTool: 'measure', measureMode: 'point', measurePointLast: null, measurePointLive: null });
    const reopenedRig = wireRaycastRenderer([30.5, 0.5, 5], [30.5, 0.5, 0.5]);
    const reopenedTypesHarness = makeMeasureContext(reopenedRig.renderer, reopenedRig.camera, reopenedRig.canvas, false, reopenedTypesHidden);
    handlePointClick(reopenedTypesHarness.ctx, 400, 300);
    await settleReadback();
    const reopenedPlaced = useViewerStore.getState().measurePointLast;
    assert.ok(reopenedPlaced, 'reopened model measures geometryClass 2 shape in Types view');
    assert.ok(
      Math.abs(reopenedPlaced.x - firstPlaced.x) < 1e-3 && Math.abs(reopenedPlaced.y - firstPlaced.y) < 1e-3 && Math.abs(reopenedPlaced.z - firstPlaced.z) < 1e-3,
      `reopened Types view hit matches first opening (${JSON.stringify(reopenedPlaced)} vs ${JSON.stringify(firstPlaced)})`,
    );

    useViewerStore.setState({ measurePointLast: null, measurePointLive: null });
    const reopenedModelHarness = makeMeasureContext(reopenedRig.renderer, reopenedRig.camera, reopenedRig.canvas, false, reopenedModelHidden);
    handlePointClick(reopenedModelHarness.ctx, 400, 300);
    await settleReadback();
    assert.equal(useViewerStore.getState().measurePointLast, null, 'reopened model does not hit geometryClass 2 shape in Model view');
  });

  it('does not land a click on fallback geometry when storedSceneRead is withdrawn before the lazy gate loads (#14752)', async () => {
    await firstOpening(OCCURRENCES);
    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, false);
    const gateModule = await import('./measureReadbackGate.js');
    let releaseGate = () => {};
    let gateRequested = false;
    setMeasureReadbackGateLoaderForTest(async () => {
      gateRequested = true;
      await new Promise<void>((done) => { releaseGate = done; });
      return gateModule;
    });
    const endRead = storedSceneDrawn({ id: MODEL, name: 'house.ifc' });
    try {
      handlePointClick(harness.ctx, 400, 300);
      assert.ok(gateRequested, 'click during open storedSceneRead routes through lazy gate');
      // Withdraw the drawn stored scene BEFORE the lazy gate resolves.
      endRead(false);
      releaseGate();
      await settleReadback();
      assert.equal(useViewerStore.getState().measurePointLast, null,
        'withdrawn click must not fall through the resident shortcut onto fallback geometry');
    } finally {
      endRead(false);
      releaseGate();
      setMeasureReadbackGateLoaderForTest(null);
    }
  });

  it('does not start a second read or retain meshes when exiting Measure during a blocked read', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let readCalls = 0;
    let readStarted = false;
    let releaseRead = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readCalls++;
        if (readCalls === 1) {
          readStarted = true;
          await new Promise<void>((done) => { releaseRead = done; });
        }
        return backing.readMeshes();
      },
    });

    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    try {
      const pending = feedReadbackAt(rig.renderer, 400, 300, {});
      for (let i = 0; i < 40 && !readStarted; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(readStarted, 'expected blocked stored-shape read to start');
      // Exit Measure mode before the blocked read settles.
      useViewerStore.setState({ activeTool: 'select' });
      releaseRead();
      const outcome = await pending;
      assert.equal(outcome, 'cancelled', 'exiting Measure cancels the in-flight prepare without retrying');
      assert.equal(readCalls, 1, 'must not start a second OPFS read after leaving Measure');
      assert.equal(rig.renderer.raycastScene(400, 300), null, 'must not install or retain stored flat meshes after leaving Measure');
    } finally {
      releaseRead();
    }
  });

  it('refreshes live preview and snap marker across two Snap toggles with a frame between while readback is blocked', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let readStarted = false;
    let releaseFirst = () => {};
    let first = true;
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        if (first) {
          first = false;
          readStarted = true;
          await new Promise<void>((done) => { releaseFirst = done; });
        }
        return backing.readMeshes();
      },
    });

    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const corner = projectToCssScreen(rig.camera, rig.canvas, { x: 20, y: 1, z: 1 });
    assert.ok(corner);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, true);
    try {
      hoverMeasurePointAt(harness.ctx, corner.x + 2, corner.y + 2);
      for (let i = 0; i < 40 && !readStarted; i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(readStarted, 'expected hover readback to start and block');

      // Toggle Snap off while the read is still pending, render a frame under Snap off, then toggle Snap back on.
      measureSnapToggle(harness.ctx, false);
      harness.ctx.snapEnabledRef.current = false;
      syncMeasureScreenCoords(harness.ctx);
      measureSnapToggle(harness.ctx, true);
      harness.ctx.snapEnabledRef.current = true;

      releaseFirst();
      for (let i = 0; i < 40 && useViewerStore.getState().measurePointLive === null; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      const live = useViewerStore.getState().measurePointLive;
      assert.ok(live, 'second Snap toggle refreshes live Point reading once the blocked read settles');
      assert.ok(
        Math.hypot(live.x - 20, live.y - 1, live.z - 1) < 0.05,
        `snaps back to corner (20, 1, 1), got ${JSON.stringify(live)}`,
      );
      assert.ok(harness.snapped.at(-1), 'snap marker is refreshed after the second Snap toggle');
    } finally {
      releaseFirst();
    }
  });

  it('re-reads instead of returning fed with cleared meshes when a property edit lands before prepare resumes', async () => {
    await firstOpening(OCCURRENCES, [wallInFrontOf(8, 6, 2)]);
    await reopen();
    const rig = wireRaycastRenderer([6.5, 0.5, 8], [6.5, 0.5, 0.5]);
    const origSet = rig.renderer.setReadbackRaycastMeshes.bind(rig.renderer);
    let injected = false;
    rig.renderer.setReadbackRaycastMeshes = (...args: Parameters<Renderer['setReadbackRaycastMeshes']>) => {
      origSet(...args);
      const [meshes] = args;
      if (!injected && meshes && meshes.length > 0) {
        injected = true;
        // Runs after loadOnce installs meshes and before prepare()'s `await promise` resumes.
        queueMicrotask(() => {
          useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
        });
      }
    };

    const outcome = await feedReadbackAt(rig.renderer, 400, 300, {});
    assert.equal(injected, true, 'expected property edit to fire between loadOnce and prepare resuming');
    assert.equal(outcome, 'fed');
    const hit = rig.renderer.raycastScene(400, 300);
    assert.ok(hit, 'stored front flat wall is hit after re-read');
    assert.ok(
      Math.abs(hit.intersection.point.z - 3.0) < 0.05,
      `must hit front flat wall at z=3 rather than instanced wall behind at z=1, got ${JSON.stringify(hit.intersection.point)}`,
    );
  });

  it('re-reads in runWithReadback and hoverWithReadback when a property edit clears meshes after prepare resolves', async () => {
    await firstOpening(OCCURRENCES, [wallInFrontOf(8, 6, 2)]);
    await reopen();
    const rig = wireRaycastRenderer([6.5, 0.5, 8], [6.5, 0.5, 0.5]);
    const harness = makeMeasureContext(rig.renderer, rig.camera, rig.canvas, false);
    const feeder = storedMeasureFeeder(rig.renderer);
    const origPrepare = feeder.prepare.bind(feeder);
    let clearNext = true;
    let clearedCount = 0;
    feeder.prepare = () => {
      const p = origPrepare();
      if (clearNext) {
        clearNext = false;
        void p.then((outcome) => {
          if (outcome === 'fed') {
            clearedCount++;
            useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
          }
        });
      }
      return p;
    };

    try {
      // Placement click (runWithReadback): edit clears meshes right after prepare() resolves 'fed'.
      handlePointClick(harness.ctx, 400, 300);
      await settleReadback();
      assert.equal(clearedCount, 1, 'expected post-prepare property edit to run during click handoff');
      const placed = useViewerStore.getState().measurePointLast;
      assert.ok(placed, 'click places a point after re-reading cleared meshes');
      assert.ok(
        Math.abs(placed.z - 3.0) < 0.05,
        `click must hit front flat wall at z=3 rather than instanced wall behind at z=1, got ${JSON.stringify(placed)}`,
      );

      // Hover preview (hoverWithReadback): edit clears meshes right after prepare() resolves 'fed'.
      clearNext = true;
      useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1, measurePointLive: null }));
      hoverMeasurePointAt(harness.ctx, 400, 300);
      for (let i = 0; i < 40 && useViewerStore.getState().measurePointLive === null; i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(clearedCount, 2, 'expected post-prepare property edit to run during hover handoff');
      const live = useViewerStore.getState().measurePointLive;
      assert.ok(live, 'hover previews a point after re-reading cleared meshes');
      assert.ok(
        Math.abs(live.z - 3.0) < 0.05,
        `hover must hit front flat wall at z=3 rather than instanced wall behind at z=1, got ${JSON.stringify(live)}`,
      );
    } finally {
      feeder.prepare = origPrepare;
    }
  });

  it('does not start reading a second stored model when exiting Measure during the first model\'s read', async () => {
    await firstOpening(OCCURRENCES);
    await reopen();
    addStoredModel('annex', [wall(1, 35, [0, 1, 0, 1])], true);

    const houseStore = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    const annexStore = useViewerStore.getState().models.get('annex')?.ifcDataStore;
    assert.ok(houseStore && annexStore);
    const houseBacking = getOpfsAnalysisBacking(houseStore);
    const annexBacking = getOpfsAnalysisBacking(annexStore);
    assert.ok(houseBacking && annexBacking);

    let houseReads = 0;
    let annexReads = 0;
    let houseStarted = false;
    let releaseHouse = () => {};
    setOpfsAnalysisBacking(houseStore, {
      ...houseBacking,
      async readMeshes() {
        houseReads++;
        houseStarted = true;
        await new Promise<void>((done) => { releaseHouse = done; });
        return houseBacking.readMeshes();
      },
    });
    setOpfsAnalysisBacking(annexStore, {
      ...annexBacking,
      async readMeshes() {
        annexReads++;
        return annexBacking.readMeshes();
      },
    });

    const rig = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    try {
      const pending = feedReadbackAt(rig.renderer, 400, 300, {});
      for (let i = 0; i < 40 && !houseStarted; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(houseStarted, 'expected first model read to start and block');

      useViewerStore.setState({ activeTool: 'select' });
      releaseHouse();
      const outcome = await pending;
      assert.equal(outcome, 'cancelled', 'exiting Measure cancels the multi-model read');
      assert.equal(houseReads, 1, 'only the already-started first model read ran');
      assert.equal(annexReads, 0, 'second model read must never start after leaving Measure');
      assert.equal(rig.renderer.raycastScene(400, 300), null, 'no meshes retained after leaving Measure');
    } finally {
      releaseHouse();
    }
  });
});
