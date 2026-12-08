/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useRef } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { clearScoutSlotsForOwner, notifyPrimaryLoadReset, setAuthoritativeScoutReplacement, setDirectUploadedScout } from '@/hooks/ingest/earlyScoutSlot';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, renderCommits } from '@/test/render.js';
import { createCoordinateInfo } from '@/utils/localParsingUtils';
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

for (const navigated of [true, false]) {
  it(`Batch #1 before the scout mirror ${navigated ? 'preserves a pan' : 'refits an untouched camera'} (#12962)`, () => {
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
    camera.fitBoundsAdaptive(scoutBounds);
    setDirectUploadedScout(owner, preview, { bounds: scoutBounds, cameraSnapshot: captureCameraFit(camera) });

    if (navigated) {
      const p = camera.getPosition(), t = camera.getTarget();
      camera.setPosition(p.x + 5, p.y, p.z);
      camera.setTarget(t.x + 5, t.y, t.z);
    }
    const beforeBatch = captureCameraFit(camera);
    // Batch #1 supersedes the preview before its meshes ever reach the hook.
    clearScoutSlotsForOwner(owner);
    setAuthoritativeScoutReplacement(true, owner);
    viewport.rerender(<Viewport renderer={renderer} geometry={[mesh(2, 100, 10)]} />);

    if (navigated) assert.deepEqual(captureCameraFit(camera), beforeBatch);
    else assert.ok(camera.getTarget().x > 100, 'the untouched camera frames the authoritative bounds');
  });
}
