/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for `replayReleasedGeometry` typed host contracts (#13378).
 * Imports only public/pre-existing `origin/main` modules for revert-oracle validity.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { MESH_UNIFORM_BYTES } from './mesh-rte-uniforms.js';
import type { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUMapMode ??= { READ: 1, WRITE: 2 };
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};
(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

function makeReplayHarness() {
  const queue = {
    writeBuffer() { /* no-op */ },
    writeTexture() { /* no-op */ },
    copyExternalImageToTexture() { /* no-op */ },
    submit() { /* no-op */ },
    onSubmittedWorkDone: () => Promise.resolve(),
  };
  const lost = new Promise<void>(() => { /* never lost */ });
  const device = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      switch (prop) {
        case 'lost': return lost;
        case 'limits': return { maxTextureDimension2D: 8192, maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 };
        case 'queue': return queue;
        case 'popErrorScope': return () => Promise.resolve(null);
        case 'createCommandEncoder': return () => new Proxy({} as Record<string | symbol, unknown>, {
          get(_et, eprop) {
            if (eprop === 'beginRenderPass' || eprop === 'beginComputePass') {
              return () => new Proxy({}, { get: () => () => undefined });
            }
            return () => ({});
          },
        });
        case 'createBuffer': return (desc: { size: number; usage?: number }) => ({
          size: desc.size,
          usage: desc.usage ?? 0,
          destroy() { /* no-op */ },
          getMappedRange: () => new ArrayBuffer(desc.size),
          unmap() { /* no-op */ },
        });
        case 'createBindGroup': return () => ({});
        case 'createTexture': return (desc: { size: { width: number; height: number } }) => ({
          width: desc.size.width,
          height: desc.size.height,
          createView: () => ({}),
          destroy() { /* no-op */ },
        });
        case 'createSampler': return () => ({});
        case 'createShaderModule': return () => ({});
        case 'createRenderPipelineAsync': return () => Promise.resolve({ getBindGroupLayout: () => ({}) });
        case 'createComputePipeline':
        case 'createRenderPipeline': return () => ({ getBindGroupLayout: () => ({}) });
        default: return () => undefined;
      }
    },
  });

  const canvas = {
    width: 256,
    height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }),
  } as unknown as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  const wrapper = renderer['device'] as unknown as Record<string, unknown>;
  wrapper['device'] = device;
  wrapper['context'] = { configure() { /* no-op */ }, getCurrentTexture: () => ({ createView: () => ({}) }) };
  wrapper['canvas'] = canvas;
  wrapper['contextConfigured'] = true;
  wrapper['lastWidth'] = 256;
  wrapper['lastHeight'] = 256;

  const visibility = new OpaqueVisibilityPass(device as unknown as GPUDevice, 1);
  const pipelineMock = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      switch (prop) {
        case 'visibility': return visibility;
        case 'needsResize': return () => false;
        case 'getSampleCount': return () => 1;
        case 'getMultisampleTextureView': return () => null;
        case 'getUniformBufferSize': return () => MESH_UNIFORM_BYTES;
        case 'getPipeline': return () => ({ label: 'default', getBindGroupLayout: () => ({}) });
        case 'opaquePipeline': return () => ({ label: 'opaque' });
        case 'getTransparentPipeline': return () => ({ label: 'transparent' });
        case 'getQuantizedPipelineVariant':
        case 'getGhostPipeline':
        case 'getSelectionPipeline':
        case 'getTexturedSelectionPipeline':
        case 'getBatchSelectionPipeline': return () => null;
        default: return () => ({});
      }
    },
  });
  Reflect.set(renderer, 'pipeline', pipelineMock);

  return {
    renderer,
    scene: renderer['scene'] as Scene,
    device: device as unknown as GPUDevice,
    pipeline: renderer.getPipeline()!,
  };
}

function triangleMesh(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.5, 0.5, 0.5, 1],
  };
}

describe('Renderer zero escape hatches replay contract (#13378)', () => {
  it('replays released geometry through the lazy entry and commits batches and entity bounds', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(10)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    assert.equal(h.scene.isGeometryDataReleased(), true);
    h.scene.resetReleasedForRebuild();
    assert.equal(h.scene.getBatchedMeshes().length, 0);

    async function* replayBatches(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(21)];
    }

    const result = await replayReleasedGeometry(
      {
        getScene: () => h.renderer.getScene(),
        getGPUDevice: () => h.device,
        getPipeline: () => h.pipeline,
        requestRender: () => h.renderer.requestRender(),
      },
      replayBatches(),
    );

    assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
    assert.equal(h.scene.isGeometryDataReleased(), true);
    assert.equal(h.scene.getBatchedMeshes().length, 1);
    assert.ok(h.scene.getEntityBoundingBox(21) !== null);
  });

  it('fences replay on the call-time replayEpoch when the scene clears during the lazy import', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(11)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();

    async function* replayBatches(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(22)];
    }

    const pending = replayReleasedGeometry(
      {
        getScene: () => h.renderer.getScene(),
        getGPUDevice: () => h.device,
        getPipeline: () => h.pipeline,
        requestRender: () => h.renderer.requestRender(),
      },
      replayBatches(),
    );
    // Cleared after the call but before the lazily imported body runs: only an epoch captured at
    // call time (and forwarded) sees this clear.
    h.scene.clear();
    const result = await pending;

    assert.deepEqual(result, { status: 'superseded', batches: 0, meshes: 0 });
    assert.equal(h.scene.getBatchedMeshes().length, 0);
    assert.equal(h.scene.getEntityBoundingBox(22), null);
  });

  it('reports unavailable when device or pipeline is absent', async () => {
    const h = makeReplayHarness();
    async function* emptyBatches(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(23)];
    }

    const noDevice = await replayReleasedGeometry(
      {
        getScene: () => h.renderer.getScene(),
        getGPUDevice: () => null,
        getPipeline: () => h.pipeline,
        requestRender: () => h.renderer.requestRender(),
      },
      emptyBatches(),
    );
    assert.deepEqual(noDevice, { status: 'unavailable', reason: 'no-device' });

    const noPipeline = await replayReleasedGeometry(
      {
        getScene: () => h.renderer.getScene(),
        getGPUDevice: () => h.device,
        getPipeline: () => null,
        requestRender: () => h.renderer.requestRender(),
      },
      emptyBatches(),
    );
    assert.deepEqual(noPipeline, { status: 'unavailable', reason: 'no-pipeline' });
  });

  it('keeps reporting unavailable for a custom SceneContents adapter without a device or pipeline', async () => {
    const h = makeReplayHarness();
    // A host-supplied adapter scene: not built by `new Scene()`, so it carries no replay epoch.
    const adapterScene = {} as ReturnType<Renderer['getScene']>;
    async function* replayBatches(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(24)];
    }

    const noDevice = await replayReleasedGeometry(
      {
        getScene: () => adapterScene,
        getGPUDevice: () => null,
        getPipeline: () => h.pipeline,
        requestRender: () => { /* no-op */ },
      },
      replayBatches(),
    );
    assert.deepEqual(noDevice, { status: 'unavailable', reason: 'no-device' });

    const noPipeline = await replayReleasedGeometry(
      {
        getScene: () => adapterScene,
        getGPUDevice: () => h.device,
        getPipeline: () => null,
        requestRender: () => { /* no-op */ },
      },
      replayBatches(),
    );
    assert.deepEqual(noPipeline, { status: 'unavailable', reason: 'no-pipeline' });
  });
});
