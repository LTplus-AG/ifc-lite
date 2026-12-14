/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneCpuGeometryHost } from './cpu-geometry-visit.js';
import type { WebGPUDevice } from './device.js';
import type { RendererRecoveryHost } from './device-recovery.js';
import type { RenderPipeline } from './pipeline.js';
import { recoverReleasedScene, type ReleasedSceneRebuildContext } from './released-scene-recovery.js';
import type { Renderer } from './renderer.js';
import { Scene } from './scene.js';
import type { ColdResidencyHost } from './scene-cold-residency.js';
import type { SceneCompactHost } from './scene-compact-host.js';
import type { SceneRecoveryHost } from './scene-device-recovery.js';
import type { PoolEngageHost } from './scene-gpu-instancing.js';
import type { InstanceUploadHost } from './scene-instance-upload.js';
import type { SceneSnapshotHost } from './scene-snapshot-lifecycle.js';
import type { SceneSubsetResidencyHost } from './scene-subset-residency.js';
import type { TexturedMesh } from './textured-drawable.js';

function _verifySceneHostContracts(scene: Scene): {
  recovery: SceneRecoveryHost;
  snapshot: SceneSnapshotHost;
  compact: SceneCompactHost;
  instanceUpload: InstanceUploadHost;
  cpuVisit: SceneCpuGeometryHost<TexturedMesh>;
  coldResidency: ColdResidencyHost;
  poolEngage: PoolEngageHost;
  subsetResidency: SceneSubsetResidencyHost;
  requantizeBuckets: Scene['buckets'];
  pendingBatchKeys: Set<string>;
  bumpPickGeometryRevision: () => void;
  clearEpoch: number;
  replayEpoch: number;
  releasedMembership: Scene['releasedMembership'];
} {
  return {
    recovery: scene,
    snapshot: scene,
    compact: scene,
    instanceUpload: scene,
    cpuVisit: scene,
    coldResidency: scene,
    poolEngage: scene,
    subsetResidency: scene,
    requantizeBuckets: scene.buckets,
    pendingBatchKeys: scene.pendingBatchKeys,
    bumpPickGeometryRevision: () => scene.bumpPickGeometryRevision(),
    clearEpoch: scene.clearEpoch,
    replayEpoch: scene.replayEpoch,
    releasedMembership: scene.releasedMembership,
  };
}
void _verifySceneHostContracts;

function _verifyRebuildContextHidesInternals(ctx: ReleasedSceneRebuildContext): void {
  const asPublicScene: ReturnType<Renderer['getScene']> = ctx.scene;
  void asPublicScene;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.buckets;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.meshDataMap;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.meshes;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.geometryReleased;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.clearEpoch;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.replayEpoch;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.releasedMembership;
  // @ts-expect-error internal Scene host fields must remain hidden on ReleasedSceneRebuildContext.scene
  void ctx.scene.pendingBatchKeys;
}
void _verifyRebuildContextHidesInternals;

function makeTriangleMesh(expressId = 101): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.25, 0.5, 0.75, 1],
  };
}

function makeRecoveryHost(
  scene: Scene,
  overrides: Partial<RendererRecoveryHost> = {},
): RendererRecoveryHost {
  const host: RendererRecoveryHost = {
    device: { getDevice: () => ({} as unknown as GPUDevice) } as unknown as WebGPUDevice,
    pipeline: null,
    scene,
    overlays: { recoveryOmissions: () => [] },
    pointCloudRenderer: null,
    getExternalTileLayer: () => null,
    recovery: {
      inFlight: null,
      lostReferenceImages: false,
      quantizedBatchesRequested: false,
      omissions: new Set(),
      pointCloudOptions: null,
      replacementLostInfo: null,
      releasedRebuild: null,
      initStartedGeneration: 1,
    },
    deviceLost: true,
    destroyed: false,
    ready: false,
    initGeneration: 1,
    deviceLostGeneration: 1,
    initChain: Promise.resolve(),
    deviceLossSequence: 1,
    deviceLostInfo: { message: 'lost', reason: 'unknown' },
    rejectReadyWaiters: () => {},
    teardown: () => {},
    initOnce: async () => {
      host.device = { getDevice: () => ({} as unknown as GPUDevice) } as unknown as WebGPUDevice;
      host.pipeline = {} as unknown as RenderPipeline;
    },
    markReady: () => {
      host.ready = true;
    },
    refreshPlacementBounds: () => {},
    requestRender: () => {},
    ...overrides,
  };
  return host;
}

const recoveryDeps = {
  WebGPUDevice: class FakeWebGPUDevice {} as unknown as typeof WebGPUDevice,
  ownsLifecycle: () => true,
};

describe('Scene recovery and host contracts', () => {
  it('preserves released state on empty rebuild and clears it when CPU geometry is retained', async () => {
    const emptyReleased = new Scene();
    emptyReleased.releaseGeometryData();
    assert.equal(emptyReleased.isGeometryDataReleased(), true);

    const emptyHost = makeRecoveryHost(emptyReleased);
    const emptyResult = await recoverReleasedScene(emptyHost, 1, async () => true, recoveryDeps);
    assert.deepEqual(emptyResult, { ok: true, omissions: [] });
    assert.equal(emptyReleased.isGeometryDataReleased(), true);
    assert.deepEqual(await emptyReleased.prepareDeviceRecovery(), {
      ok: false,
      reason: 'cpu-geometry-released',
    });

    const populatedReleased = new Scene();
    populatedReleased.releaseGeometryData();
    const populatedHost = makeRecoveryHost(populatedReleased);
    const populatedResult = await recoverReleasedScene(
      populatedHost,
      1,
      async (ctx) => {
        ctx.scene.addMeshData(makeTriangleMesh(202));
        return true;
      },
      recoveryDeps,
    );
    assert.deepEqual(populatedResult, { ok: true, omissions: [] });
    assert.equal(populatedReleased.isGeometryDataReleased(), false);
    assert.deepEqual(await populatedReleased.prepareDeviceRecovery(), { ok: true });
  });

  it('invalidates an in-flight released-scene recovery when scene.clear() advances clearEpoch', async () => {
    const scene = new Scene();
    scene.releaseGeometryData();
    let rebuildCalls = 0;

    const host = makeRecoveryHost(scene, {
      initOnce: async () => {
        host.device = { getDevice: () => ({} as unknown as GPUDevice) } as unknown as WebGPUDevice;
        host.pipeline = {} as unknown as RenderPipeline;
        scene.clear();
      },
    });

    const result = await recoverReleasedScene(
      host,
      1,
      async () => {
        rebuildCalls++;
        return true;
      },
      recoveryDeps,
    );
    assert.equal(rebuildCalls, 0);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'scene-restore-failed');
    }
  });

  it('operates visitCpuGeometry and prepareDeviceRecovery through typed Scene host contracts', async () => {
    const scene = new Scene();
    const mesh = makeTriangleMesh(303);
    scene.addMeshData(mesh);

    const visited: Array<{ owner: string; kind: string; array: ArrayBufferView }> = [];
    scene.visitCpuGeometry((owner, array, kind) => {
      visited.push({ owner, kind, array });
    });

    const fromMeshDataMap = visited.filter((entry) => entry.owner === 'scene.meshDataMap');
    const positions = fromMeshDataMap.find((entry) => entry.kind === 'positions')?.array;
    const normals = fromMeshDataMap.find((entry) => entry.kind === 'normals')?.array;
    const indices = fromMeshDataMap.find((entry) => entry.kind === 'indices')?.array;

    assert.ok(positions instanceof Float32Array);
    assert.deepEqual(Array.from(positions), Array.from(mesh.positions));
    assert.ok(normals instanceof Float32Array);
    assert.deepEqual(Array.from(normals), Array.from(mesh.normals));
    assert.ok(indices instanceof Uint32Array);
    assert.deepEqual(Array.from(indices), Array.from(mesh.indices));

    assert.deepEqual(await scene.prepareDeviceRecovery(), { ok: true });
  });
});
