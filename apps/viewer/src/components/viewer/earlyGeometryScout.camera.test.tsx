/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useRef } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { encodeSceneSnapshot, type Renderer } from '@ifc-lite/renderer';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { adoptCachedSceneSnapshot, abandonAdoptedSceneSnapshot } from '@/hooks/sceneSnapshotLoad';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { clearScoutSlotsForOwner, notifyPrimaryLoadReset, setAuthoritativeScoutReplacement, setDirectUploadedScout } from '@/hooks/ingest/earlyScoutSlot';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, renderCommits } from '@/test/render.js';
import { createCoordinateInfo } from '@/utils/localParsingUtils';
import { sceneSnapshotKey } from './sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from './snapshot-type-index.js';
import { TypeHiddenIndex } from './type-hidden-index.js';
import { captureCameraFit } from './streamingBounds.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';

const scoutBounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
const batchBounds = { min: { x: 100, y: 0, z: 0 }, max: { x: 110, y: 10, z: 0 } };
const coordinateInfo = createCoordinateInfo(batchBounds);
const noop = () => {};

function mesh(expressId: number, start: number, size: number): MeshData {
  return {
    expressId, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
    positions: new Float32Array([start, 0, 0, start + size, 0, 0, start, size, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
  };
}

function Viewport({ renderer, geometry }: { renderer: Renderer; geometry: MeshData[] | null }) {
  useGeometryStreaming({
    rendererRef: useRef(renderer), geometry, coordinateInfo, isInitialized: true, isStreaming: true,
    geometryBoundsRef: useRef(scoutBounds), clearColorRef: useRef<[number, number, number, number]>([0, 0, 0, 1]),
    pendingMeshColorUpdates: null, pendingColorUpdates: null, pendingMeshRemovals: null,
    pendingMeshTranslations: null, pendingMeshRotations: null,
    clearPendingMeshColorUpdates: noop, clearPendingColorUpdates: noop, clearPendingMeshRemovals: noop,
    clearPendingMeshTranslations: noop, clearPendingMeshRotations: noop, pruneGeometryMeshes: noop,
  });
  return null;
}

afterEach(() => { cleanup(); notifyPrimaryLoadReset(); });

for (const [navigation, outcome] of [
  ['pan', 'preserves a pan'], ['zoom', 'preserves centered orthographic zoom'],
  ['projection', 'preserves a projection change'], ['none', 'refits an untouched orthographic camera'],
] as const) {
  it(`Batch #1 before the scout mirror ${outcome} (#12962)`, () => {
    const { scene, device, pipeline } = appearanceInstanceScene([]);
    const camera = new Camera();
    const renderer = {
      getScene: () => scene, getGPUDevice: () => device, getPipeline: () => pipeline,
      getCamera: () => camera, getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
      clearCaches: noop, requestRender: noop,
    } as unknown as Renderer;
    const viewport = renderCommits(<Viewport renderer={renderer} geometry={null} />, () => null);
    const owner = {};
    const preview = [mesh(1, 0, 1)];
    scene.appendToBatches(preview, device, pipeline, false);
    if (navigation === 'zoom' || navigation === 'none') camera.setProjectionMode('orthographic');
    camera.fitBoundsAdaptive(scoutBounds);
    setDirectUploadedScout(owner, preview, { bounds: scoutBounds, cameraSnapshot: captureCameraFit(camera) });

    if (navigation === 'pan') {
      const p = camera.getPosition(), t = camera.getTarget();
      camera.setPosition(p.x + 5, p.y, p.z);
      camera.setTarget(t.x + 5, t.y, t.z);
    } else if (navigation === 'zoom') {
      const position = camera.getPosition(), target = camera.getTarget(), size = camera.getOrthoSize();
      camera.zoom(-120, false, 400, 300, 800, 600);
      assert.notEqual(camera.getOrthoSize(), size);
      assert.deepEqual(camera.getPosition(), position);
      assert.deepEqual(camera.getTarget(), target);
    } else if (navigation === 'projection') {
      camera.toggleProjectionMode();
    }
    const beforeBatch = captureCameraFit(camera);
    // Batch #1 supersedes the preview before its meshes ever reach the hook.
    clearScoutSlotsForOwner(owner);
    setAuthoritativeScoutReplacement(true, owner);
    viewport.rerender(<Viewport renderer={renderer} geometry={[mesh(2, 100, 10)]} />);

    if (navigation !== 'none') assert.deepEqual(captureCameraFit(camera), beforeBatch);
    else assert.ok(camera.getTarget().x > 100, 'the untouched camera frames the authoritative bounds');
  });
}

for (const navigates of [true, false]) {
  it(`cached snapshot adoption ${navigates ? 'preserves zoom during the read' : 'refits an untouched scout camera'} (#12962)`, async (t) => {
    const { scene, device, pipeline } = appearanceInstanceScene([]);
    const camera = new Camera();
    camera.setProjectionMode('orthographic');
    camera.fitBoundsAdaptive(scoutBounds);
    camera.setSceneBounds(scoutBounds);
    const owner = {};
    const preview = [mesh(1, 0, 1)];
    scene.appendToBatches(preview, device, pipeline, false);
    setDirectUploadedScout(owner, preview, { bounds: scoutBounds, cameraSnapshot: captureCameraFit(camera) });
    clearScoutSlotsForOwner(owner);
    setAuthoritativeScoutReplacement(true, owner);

    const renderer = {
      getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene,
      getCamera: () => camera, getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
      clearCaches: noop, requestRender: noop,
    } as unknown as Renderer;
    setGlobalRendererRef({ current: renderer });
    const navigatorWithGpu = globalThis.navigator as Navigator & { gpu?: unknown };
    const previousGpu = Object.getOwnPropertyDescriptor(navigatorWithGpu, 'gpu');
    Object.defineProperty(navigatorWithGpu, 'gpu', { configurable: true, value: {} });
    const stopViewport = subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex()));
    t.after(() => {
      stopViewport();
      setGlobalRendererRef({ current: null });
      if (previousGpu) Object.defineProperty(navigatorWithGpu, 'gpu', previousGpu);
      else Reflect.deleteProperty(navigatorWithGpu, 'gpu');
    });

    const policy = scene.sceneSnapshotPolicy();
    const snapshot = encodeSceneSnapshot({ policy, pieceCount: 0, paged: new Uint32Array(0), nextSplitId: 0,
      sharedFrameOrigins: [], activeBuckets: [], batches: [], hostData: { fitBounds: batchBounds, sceneBounds: batchBounds,
        orbitAnchorBounds: batchBounds, shards: null, typeIndex: TypeHiddenIndex.metadataOf([]) } });
    let viewDuringRead = captureCameraFit(camera);
    const cacheResult = {
      buffer: new Blob(), sceneSnapshotKey: sceneSnapshotKey(policy),
      sceneSnapshot: { async arrayBuffer() {
        if (navigates) camera.zoom(-120, false, 400, 300, 800, 600);
        viewDuringRead = captureCameraFit(camera);
        return snapshot.arrayBuffer();
      } },
    } as Parameters<typeof adoptCachedSceneSnapshot>[0];
    const adopted = await adoptCachedSceneSnapshot(cacheResult, 'scout-snapshot', undefined, NOOP_LOAD_TRACE);
    assert.ok(adopted);
    try {
      assert.deepEqual(camera.getSceneBounds(), batchBounds);
      assert.deepEqual(camera.getOrbitAnchorBounds(), batchBounds);
      if (navigates) assert.deepEqual(captureCameraFit(camera), viewDuringRead);
      else assert.equal(camera.getTarget().x, 105);
    } finally {
      abandonAdoptedSceneSnapshot(adopted);
    }
  });
}
