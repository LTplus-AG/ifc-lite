/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14598: a file can finish loading before the renderer has started. Its scene
// must still be kept for the next open, exactly as when the renderer was first.
// Driven through the mounted hook, a real renderer Scene on a stub GPU device,
// and the real cold capture and snapshot write.
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef, useState } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { armColdSceneCapture } from '@/hooks/coldSceneCapture.js';
import { clearCache } from '@/services/ifc-cache.js';
import * as rendererRef from '@/lib/renderer-ref';
import { isSceneSettled } from '@/lib/scene-settled';
import { useViewerStore } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, render } from '@/test/render.js';
import { movableClock } from '@/test/hung-renderer.js';
import { entryOf, immediateIdle, putSnapshots, restoreIdle, snapshotTrace, storedSnapshot, until } from '@/test/scene-snapshot-fixture.js';
import { DEFAULT_STREAMING_BOUNDS } from './sceneSnapshotOwnership.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';

const RED: [number, number, number, number] = [1, 0, 0, 1];
const BLUE: [number, number, number, number] = [0, 0, 1, 1];

function triangle(expressId: number, x: number, color: [number, number, number, number]): MeshData {
  return { expressId, modelIndex: 0, color, positions: Float32Array.of(x, 0, 0, x + 1, 0, 0, x, 1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2) };
}
/** One model in its arrival order: two batches, interleaved. */
const model = () => [triangle(1, 0, RED), triangle(2, 2, BLUE), triangle(3, 4, RED), triangle(4, 6, BLUE)];

/** `rendererReady`: the viewport has initialized. `device`: the renderer has its GPU device, which comes first. */
interface Phase { geometry: MeshData[] | null; streaming: boolean; rendererReady: boolean; device?: boolean }

function mountViewport(initial: Phase) {
  const { scene, device, pipeline } = appearanceInstanceScene([]);
  scene.setQuantizedBatches(true);
  const camera = new Camera();
  let hasDevice = initial.device ?? true;
  const renderer = {
    getScene: () => scene, getGPUDevice: () => (hasDevice ? device : null), getPipeline: () => (hasDevice ? pipeline : null), getCamera: () => camera,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {},
  } as unknown as Renderer;
  const geometryBoundsRef = { current: { ...DEFAULT_STREAMING_BOUNDS } };
  let setPhase!: (next: Phase) => void;

  function Harness() {
    const [phase, set] = useState(initial);
    setPhase = set;
    const rendererRef = useRef<Renderer | null>(renderer);
    const clearColorRef = useRef<[number, number, number, number]>([0, 0, 0, 1]);
    useGeometryStreaming({
      rendererRef, geometryKernel: 'exact', geometry: phase.geometry, geometryVersion: 0, appearanceSourceGeometry: phase.geometry ?? undefined,
      coordinateInfo: undefined, isInitialized: phase.rendererReady, isStreaming: phase.streaming, geometryBoundsRef, clearColorRef,
      pendingMeshColorUpdates: null, pendingColorUpdates: null, pendingMeshRemovals: null, pendingMeshTranslations: null, pendingMeshRotations: null,
      clearPendingMeshColorUpdates() {}, clearPendingColorUpdates() {}, clearPendingMeshRemovals() {}, pruneGeometryMeshes() {},
      clearPendingMeshTranslations() {}, clearPendingMeshRotations() {},
    });
    return null;
  }

  render(<Harness />);
  return {
    scene, renderer,
    to: (next: Phase) => { hasDevice = next.device ?? true; act(() => { setPhase(next); }); },
    /** What the animation loop does each frame: upload what is queued. */
    frame: () => { if (scene.hasQueuedMeshes()) scene.flushPending(device, pipeline, 1000); },
  };
}

/** Load `model()` through the given phases, store its entry, and wait for the capture's one outcome. */
async function loadThrough(key: string, phases: readonly Omit<Phase, 'geometry'>[]) {
  const geometry = model();
  const { trace, outcomes } = snapshotTrace();
  const capture = armColdSceneCapture(() => false, trace, key);
  const viewport = mountViewport({ geometry, ...phases[0] });
  for (const phase of phases.slice(1)) {
    viewport.frame();
    viewport.to({ geometry, ...phase });
  }
  // The stream-end finalize waits for the queue to drain, then runs in a later task.
  await until(() => { viewport.frame(); return viewport.scene.getBatchedMeshes().length === 2 && !viewport.scene.hasStreamingFragments(); }, 'the finalized scene');
  await new Promise((resolve) => setTimeout(resolve, 50));
  capture.entryWritten(await entryOf(key));
  useViewerStore.setState({ loading: false });
  await until(() => outcomes().length > 0, 'the capture to end');
  return { outcomes: outcomes(), stored: await storedSnapshot(key), scene: viewport.scene };
}

beforeEach(async () => {
  putSnapshots.clear();
  await clearCache();
  useViewerStore.setState({ loading: true, geometryStreamingActive: false, appliedEntityLevelOffsets: new Map() });
  immediateIdle();
});
afterEach(() => {
  cleanup();
  rendererRef.setGlobalRendererRef(null);
  restoreIdle();
  useViewerStore.setState({ loading: false, geometryStreamingActive: false, appliedEntityLevelOffsets: new Map() });
});

describe('a load that streams around the renderer start (#14598)', () => {
  const rendererFirst = [{ streaming: true, rendererReady: true }, { streaming: false, rendererReady: true }];
  const rendererDuringStream = [{ streaming: true, rendererReady: false }, ...rendererFirst];
  const rendererAfterStream = [{ streaming: true, rendererReady: false }, { streaming: false, rendererReady: false }, { streaming: false, rendererReady: true }];

  it('keeps the scene when the renderer was ready first', async () => {
    assert.deepEqual((await loadThrough('first', rendererFirst)).outcomes, ['written']);
  });

  it('keeps the scene when the renderer started during the stream', async () => {
    assert.deepEqual((await loadThrough('during', rendererDuringStream)).outcomes, ['written']);
  });

  it('keeps the same scene when the renderer started only after the stream had ended', async () => {
    const usual = await loadThrough('usual', rendererFirst);
    cleanup();
    useViewerStore.setState({ loading: true });
    const late = await loadThrough('late', rendererAfterStream);

    assert.deepEqual(late.outcomes, ['written']);
    const batches = (load: typeof late) => load.stored?.batches.map((batch) => [batch.key, [...batch.expressIds], [...batch.ordinals]]);
    assert.deepEqual(batches(late), batches(usual), 'the next open gets the batches a renderer-first load stores');
    for (const id of [1, 2, 3, 4]) assert.equal(late.scene.getMeshDataPieces(id)?.length, 1, `element ${id} is in the scene once`);
  });

  /** The stream has ended and the load is over, but the renderer has not started: usually it has no GPU `device` yet. */
  function endedBeforeDevice(device = false) {
    const geometry = model();
    const { trace, outcomes } = snapshotTrace();
    const capture = armColdSceneCapture(() => false, trace, 'no-device');
    const viewport = mountViewport({ geometry, streaming: true, rendererReady: false, device });
    rendererRef.setGlobalRendererRef({ current: viewport.renderer }, { awaitingConfiguration: true });
    viewport.to({ geometry, streaming: false, rendererReady: false, device });
    useViewerStore.setState({ loading: false });
    return { geometry, outcomes, capture, viewport };
  }

  it('holds the save until a renderer without a GPU device has started and drawn', async () => {
    const { geometry, outcomes, capture, viewport } = endedBeforeDevice();
    assert.equal(isSceneSettled(), false, 'a save now would store the file without its scene');
    assert.equal(viewport.scene.hasQueuedMeshes(), false, 'the scene holds no copy meanwhile');

    rendererRef.markGlobalRendererConfigured(viewport.renderer);
    viewport.to({ geometry, streaming: false, rendererReady: true });
    await until(() => { viewport.frame(); return isSceneSettled(); }, 'the scene to settle');
    capture.entryWritten(await entryOf('no-device'));
    await until(() => outcomes().length > 0, 'the capture to end');
    assert.deepEqual(outcomes(), ['written']);
  });

  it('releases the save when the start fails, when the limit passes, and when the load is cancelled', (t) => {
    const clock = movableClock(t);
    for (const device of [false, true]) {
      const failed = endedBeforeDevice(device);
      assert.equal(isSceneSettled(), false, 'starting');
      rendererRef.markGlobalRendererFailed(failed.viewport.renderer, 'no device');
      assert.equal(isSceneSettled(), true, `failed ${device ? 'after' : 'before'} it got its GPU device`);
      cleanup();
    }

    for (const device of [false, true]) {
      endedBeforeDevice(device);
      clock.advance(29_000);
      assert.equal(isSceneSettled(), false, 'still within the limit');
      clock.advance(2_000);
      assert.equal(isSceneSettled(), true, `hung ${device ? 'after' : 'before'} it got its GPU device`);
      cleanup();
    }

    const { viewport } = endedBeforeDevice();
    assert.equal(isSceneSettled(), false);
    viewport.to({ geometry: null, streaming: false, rendererReady: false, device: false });
    assert.equal(isSceneSettled(), true, 'cancelled');
  });
});
