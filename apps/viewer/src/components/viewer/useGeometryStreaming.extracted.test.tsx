/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef, useState } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, render } from '@/test/render.js';
import { DEFAULT_STREAMING_BOUNDS } from './sceneSnapshotOwnership.js';
import { reshapeSceneKeepingPresentInstanced } from './geometry-rebuild.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';
import { contextBudgetLedger, reserveContextSnapshot } from '@/lib/site-context/context-budget-session.js';
import type { SiteContextLayer } from '@ifc-lite/site-context';

interface TestInput {
  geometry: MeshData[] | null;
  version: number;
  streaming: boolean;
  coordinateInfo?: CoordinateInfo;
}

const zeroVec = { x: 0, y: 0, z: 0 };
const zeroPlaceholderCoords: CoordinateInfo = {
  originalBounds: { min: zeroVec, max: zeroVec },
  shiftedBounds: { min: zeroVec, max: zeroVec },
  originShift: zeroVec,
  hasLargeCoordinates: false,
};

const meshAtX50: MeshData = {
  expressId: 77,
  positions: Float32Array.of(50, 10, 0, 52, 10, 0, 50, 12, 2),
  normals: new Float32Array(9),
  indices: Uint32Array.of(0, 1, 2),
  color: [0.5, 0.5, 0.5, 1],
};

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

function mountStreaming(initial: TestInput, pipelineReady: { current: boolean }, modelIdToIndex?: ReadonlyMap<string, number>) {
  const native = appearanceInstanceScene([]);
  const camera = new Camera();
  let uploadedMeshes: MeshData[] = [];
  let appendCalls = 0;

  mock.method(native.scene, 'appendToBatches', (meshes: MeshData[]) => {
    appendCalls += 1;
    uploadedMeshes = meshes;
  });

  const renderer = {
    getScene: () => native.scene,
    getGPUDevice: () => native.device,
    getPipeline: () => (pipelineReady.current ? native.pipeline : null),
    getCamera: () => camera,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    clearCaches() {},
    requestRender() {},
  } as unknown as Renderer;

  const geometryBoundsRef = { current: { ...DEFAULT_STREAMING_BOUNDS } };
  let setInput!: (next: TestInput) => void;

  function Harness() {
    const [input, set] = useState<TestInput>(initial);
    setInput = set;
    const rendererRef = useRef<Renderer | null>(renderer);
    const clearColorRef = useRef<[number, number, number, number]>([0, 0, 0, 1]);
    useGeometryStreaming({
      rendererRef,
      geometryKernel: 'exact',
      geometry: input.geometry,
      geometryVersion: input.version,
      appearanceSourceGeometry: input.geometry ?? [],
      coordinateInfo: input.coordinateInfo ?? zeroPlaceholderCoords,
      isInitialized: true,
      isStreaming: input.streaming,
      geometryBoundsRef,
      clearColorRef,
      modelIdToIndex,
      pendingMeshColorUpdates: null,
      pendingColorUpdates: null,
      pendingMeshRemovals: null,
      pendingMeshTranslations: null,
      pendingMeshRotations: null,
      clearPendingMeshColorUpdates() {},
      clearPendingColorUpdates() {},
      clearPendingMeshRemovals() {},
      pruneGeometryMeshes() {},
      clearPendingMeshTranslations() {},
      clearPendingMeshRotations() {},
    });
    return null;
  }

  render(<Harness />);
  return {
    scene: native.scene,
    camera,
    geometryBoundsRef,
    getAppendCalls: () => appendCalls,
    getUploadedMeshes: () => uploadedMeshes,
    update: (next: TestInput) => { act(() => { setInput(next); }); },
  };
}

describe('useGeometryStreaming extracted upload, camera fit, and clear transitions', () => {
  it('retries non-streaming mesh upload when pipeline was initially unavailable', () => {
    const pipelineReady = { current: false };
    const meshes = [meshAtX50];
    const h = mountStreaming({ geometry: meshes, version: 0, streaming: false }, pipelineReady);

    // First pass had no pipeline, so appendToBatches could not run and length must not advance.
    assert.strictEqual(h.getAppendCalls(), 0);

    // Once pipeline becomes available, bumping geometryVersion retries and uploads the mesh.
    pipelineReady.current = true;
    h.update({ geometry: meshes, version: 1, streaming: false });
    assert.strictEqual(h.getAppendCalls(), 1);
    assert.strictEqual(h.getUploadedMeshes().length, 1);
    assert.strictEqual(h.getUploadedMeshes()[0]?.expressId, 77);
  });

  it('ignores zero-size shiftedBounds placeholder, fits real mesh bounds, and resets bounds on clear', () => {
    const pipelineReady = { current: true };
    const h = mountStreaming(
      { geometry: [meshAtX50], version: 0, streaming: false, coordinateInfo: zeroPlaceholderCoords },
      pipelineReady,
    );

    assert.strictEqual(h.geometryBoundsRef.current.min.x, 50);
    assert.strictEqual(h.geometryBoundsRef.current.max.x, 52);
    assert.ok(Math.abs(h.camera.getTarget().x - 51) < 0.01);

    h.update({ geometry: null, version: 1, streaming: false });
    assert.deepStrictEqual(h.geometryBoundsRef.current, DEFAULT_STREAMING_BOUNDS);
  });

  it('marks site-context GPU ownership during extracted mesh upload until real scene cleanup', () => {
    const pipelineReady = { current: true };
    const ctxMesh: MeshData = { ...meshAtX50, expressId: 88, modelIndex: 2 };
    const layers: SiteContextLayer[] = [{
      kind: 'buildings',
      features: [{ id: 'src:ctx', ifcType: 'IfcBuilding', name: 'Ctx', origin: [0, 0, 0], mesh: ctxMesh, attributes: {}, provenance: {} }],
      attribution: [],
      issues: [],
      complete: true,
    }];
    const lease = reserveContextSnapshot('ctx-stream-owner', { layers }, 128);
    lease.adopt({ meshes: [ctxMesh], totalVertices: 3, totalTriangles: 1, coordinateInfo: zeroPlaceholderCoords });

    const h = mountStreaming(
      { geometry: [ctxMesh], version: 0, streaming: false },
      pipelineReady,
      new Map([['ctx-stream-owner', 2]]),
    );
    assert.strictEqual(h.getAppendCalls(), 1);
    const gpuBeforeRelease = contextBudgetLedger.snapshot().used.gpuBytes;
    assert.ok(gpuBeforeRelease > 0);
    // Requesting lease release must keep GPU bytes charged until actual scene cleanup runs.
    lease.release();
    assert.strictEqual(contextBudgetLedger.snapshot().used.gpuBytes, gpuBeforeRelease);
    reshapeSceneKeepingPresentInstanced(h.scene, new Set(), []);
    assert.strictEqual(contextBudgetLedger.snapshot().used.gpuBytes, 0);
  });
});
