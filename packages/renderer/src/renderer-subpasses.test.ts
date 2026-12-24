/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for `Renderer` frame sub-passes (#13378):
 *   - textured mesh visibility filtering, X-Ray alpha skip (`<= 0.01`), colour override tint, RTE origin
 *   - transparent individual mesh RTE uniform packing and non-finite origin guard
 *   - instanced opaque frustum culling & draw issuance
 *   - instanced transparent override pass issuance
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import {
  MESH_FLAGS_BYTE_OFFSET,
  MESH_FLAG_RTE_DRAWABLE,
  MESH_UNIFORM_BYTES,
  MESH_UNIFORM_OFFSET,
} from './mesh-rte-uniforms.js';
import type { Scene } from './scene.js';
import type { Mesh, RenderOptions } from './types.js';

// The stub pipeline cannot build the draw stream, which starts once a scene held for `settleMs`: stop the clock,
// so that a slow machine draws the same frames as a fast one.
mock.method(performance, 'now', () => 0);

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

interface FakeBuffer {
  size: number;
  usage: number;
  lastWrite: Uint8Array | null;
  destroy(): void;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
}

interface DrawRecord {
  pipeline: unknown;
  indexCount: number;
  instanceCount: number;
}

function makeSubpassHarness() {
  const pipelines = {
    default: { label: 'default', getBindGroupLayout: () => ({}) },
    opaque: { label: 'opaque' },
    transparent: { label: 'transparent' },
    textured: { label: 'textured' },
    instancedOpaque: { label: 'instancedOpaque' },
    instancedTransparent: { label: 'instancedTransparent' },
  };
  const draws: DrawRecord[] = [];
  let activePipeline: unknown = null;
  let lastUniformWrite: Uint8Array | null = null;
  const writesByBuffer = new Map<FakeBuffer, Uint8Array>();

  const pass = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (prop === 'setPipeline') return (p: unknown) => { activePipeline = p; };
      if (prop === 'drawIndexed') {
        return (indexCount: number, instanceCount = 1) => {
          draws.push({ pipeline: activePipeline, indexCount, instanceCount });
        };
      }
      return () => undefined;
    },
  });
  const encoder = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (prop === 'beginRenderPass' || prop === 'beginComputePass') return () => pass;
      if (prop === 'finish') return () => ({});
      return () => undefined;
    },
  });
  const queue = {
    writeBuffer(buffer: FakeBuffer, _offset: number, data: ArrayBuffer | ArrayBufferView) {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
        : new Uint8Array(data).slice();
      buffer.lastWrite = bytes;
      writesByBuffer.set(buffer, bytes);
      if (buffer.size === MESH_UNIFORM_BYTES) lastUniformWrite = bytes;
    },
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
        case 'createCommandEncoder': return () => encoder;
        case 'createBuffer': return (desc: { size: number; usage?: number }): FakeBuffer => ({
          size: desc.size,
          usage: desc.usage ?? 0,
          lastWrite: null,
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
        case 'getPipeline': return () => pipelines.default;
        case 'opaquePipeline': return (kind: string) => kind === 'instanced' ? pipelines.instancedOpaque : pipelines.opaque;
        case 'getTexturedPipeline': return () => pipelines.textured;
        case 'getTransparentPipeline': return () => pipelines.transparent;
        case 'getInstancedTransparentPipeline': return () => pipelines.instancedTransparent;
        case 'getQuantizedPipelineVariant':
        case 'getGhostPipeline':
        case 'getSelectionPipeline':
        case 'getTexturedSelectionPipeline':
        case 'getBatchSelectionPipeline': return () => null;
        default: return () => ({});
      }
    },
  });
  (renderer as unknown as Record<string, unknown>)['pipeline'] = pipelineMock;

  const camera = renderer.getCamera();
  camera.setAspect(1);
  camera.setPosition(0, 0, 10);
  camera.setTarget(0, 0, 0);

  return {
    renderer,
    scene: renderer['scene'] as Scene,
    device: device as unknown as GPUDevice,
    pipeline: pipelineMock,
    pipelines,
    draws,
    writesByBuffer,
    lastUniformWrite: () => lastUniformWrite,
    render(options: RenderOptions = {}) {
      draws.length = 0;
      lastUniformWrite = null;
      renderer.render({ visualEnhancement: { enabled: false }, ...options });
      return draws.slice();
    },
  };
}

function opaqueMeshData(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.6, 0.6, 0.6, 1],
  };
}

function texturedMeshData(expressId: number, indexCount: 3 | 6, origin: [number, number, number]): MeshData {
  const positions = indexCount === 3
    ? new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    : new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const normals = indexCount === 3
    ? new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
    : new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = indexCount === 3
    ? new Float32Array([0, 0, 1, 0, 0, 1])
    : new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = indexCount === 3
    ? new Uint32Array([0, 1, 2])
    : new Uint32Array([0, 1, 2, 0, 2, 3]);
  return {
    expressId,
    positions,
    normals,
    uvs,
    indices,
    color: [1, 1, 1, 1],
    origin,
    texture: { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]), repeatS: false, repeatT: false },
  };
}

describe('Renderer frame sub-passes (#13378)', () => {
  it('filters textured sub-pass draws by visibility, alpha threshold <= 0.01, override tint, and origin', () => {
    const h = makeSubpassHarness();
    h.scene.appendToBatches(
      [
        opaqueMeshData(1),
        texturedMeshData(101, 3, [10, 20, 30]),
        texturedMeshData(102, 6, [10, 20, 30]),
      ],
      h.device,
      h.pipeline as never,
      false,
    );

    const allDraws = h.render().filter((d) => d.pipeline === h.pipelines.textured);
    assert.deepEqual(allDraws.map((d) => d.indexCount).sort((a, b) => a - b), [3, 6]);

    const tm102 = h.scene.getTexturedMeshes().find((m) => m.expressId === 102)!;
    const written102 = h.writesByBuffer.get(tm102.uniformBuffer as unknown as FakeBuffer)!;
    const f32 = new Float32Array(written102.buffer, written102.byteOffset, written102.byteLength / 4);
    const u32 = new Uint32Array(written102.buffer, written102.byteOffset, written102.byteLength / 4);
    assert.deepEqual([f32[28], f32[29], f32[30]], [10, 20, 30]);
    assert.equal(u32[MESH_UNIFORM_OFFSET.overrideParams], 102);

    const hiddenDraws = h.render({ hiddenIds: new Set([101]) }).filter((d) => d.pipeline === h.pipelines.textured);
    assert.deepEqual(hiddenDraws.map((d) => d.indexCount), [6]);

    const isolatedDraws = h.render({ isolatedIds: new Set([101]) }).filter((d) => d.pipeline === h.pipelines.textured);
    assert.deepEqual(isolatedDraws.map((d) => d.indexCount), [3]);

    const alphaSkippedDraws = h.render({
      transparencyOverrides: new Map([[101, 0.005]]),
    }).filter((d) => d.pipeline === h.pipelines.textured);
    assert.deepEqual(alphaSkippedDraws.map((d) => d.indexCount), [6]);

    h.scene.setColorOverrides(new Map([[102, [0.9, 0.1, 0.2, 1]]]), h.device, h.pipeline as never);
    h.render();
    const tintedBytes = h.writesByBuffer.get(tm102.uniformBuffer as unknown as FakeBuffer)!;
    const tintedF32 = new Float32Array(tintedBytes.buffer, tintedBytes.byteOffset, tintedBytes.byteLength / 4);
    assert.ok(Math.abs(tintedF32[32] - 0.9) < 1e-5);
    assert.ok(Math.abs(tintedF32[33] - 0.1) < 1e-5);
    assert.ok(Math.abs(tintedF32[34] - 0.2) < 1e-5);
  });

  it('draws transparent individual meshes in the batched branch and skips out-of-envelope rteOrigin', () => {
    const h = makeSubpassHarness();
    h.scene.appendToBatches([opaqueMeshData(1)], h.device, h.pipeline as never, false);

    const makeIndMesh = (expressId: number, indexCount: number, rteOrigin: [number, number, number]): Mesh => ({
      expressId,
      vertexBuffer: h.device.createBuffer({ size: 84, usage: GPUBufferUsage.VERTEX }),
      indexBuffer: h.device.createBuffer({ size: indexCount * 4, usage: GPUBufferUsage.INDEX }),
      indexCount,
      transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
      rteOrigin,
      color: [0.2, 0.4, 0.6, 0.5],
    });
    const m201 = makeIndMesh(201, 9, [1, 2, 3]);
    const m202 = makeIndMesh(202, 12, [5_000_000, 0, 0]);
    h.renderer.addMesh(m201);
    h.renderer.addMesh(m202);

    const transparentDraws = h.render().filter((d) => d.pipeline === h.pipelines.transparent);
    assert.deepEqual(transparentDraws.map((d) => d.indexCount), [9]);

    const buf201 = h.writesByBuffer.get(m201.uniformBuffer as unknown as FakeBuffer)!;
    const f32 = new Float32Array(buf201.buffer, buf201.byteOffset, buf201.byteLength / 4);
    const u32 = new Uint32Array(buf201.buffer, buf201.byteOffset, buf201.byteLength / 4);
    assert.ok(Math.abs(f32[35] - 0.5) < 1e-6);
    assert.notEqual(u32[MESH_FLAGS_BYTE_OFFSET / 4] & MESH_FLAG_RTE_DRAWABLE, 0);
    assert.equal(u32[MESH_UNIFORM_OFFSET.overrideParams], 201);
  });

  it('draws visible instanced opaque templates and frustum-culls offscreen templates', () => {
    const h = makeSubpassHarness();
    const shard: DecodedInstancedShard = {
      carriesItemIds: false,
      templates: [
        {
          positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
          origin: [0, 0, 0],
        },
        {
          positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 0, 1, 2]),
          origin: [0, 0, 500],
        },
      ],
      instances: [
        {
          templateIndex: 0,
          entityId: 301,
          color: [0.4, 0.5, 0.6, 1],
          transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        },
        {
          templateIndex: 1,
          entityId: 302,
          color: [0.4, 0.5, 0.6, 1],
          transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 500, 1]),
        },
      ],
    };
    h.scene.addInstancedShard(h.device, shard, 0);

    const instancedDraws = h.render().filter((d) => d.pipeline === h.pipelines.instancedOpaque);
    assert.deepEqual(instancedDraws.map((d) => d.indexCount), [3]);
    const stats = h.renderer.getFrameStats();
    assert.ok(stats && stats.instancedFrustumCulled >= 1);
  });

  it('issues instanced transparent sub-pass draws when an occurrence has a translucent override', () => {
    const h = makeSubpassHarness();
    const shard: DecodedInstancedShard = {
      carriesItemIds: false,
      templates: [
        {
          positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
          origin: [0, 0, 0],
        },
      ],
      instances: [
        {
          templateIndex: 0,
          entityId: 401,
          color: [0.3, 0.7, 0.9, 1],
          transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        },
      ],
    };
    h.scene.addInstancedShard(h.device, shard, 0);

    const draws = h.render({ transparencyOverrides: new Map([[401, 0.4]]) });
    assert.equal(draws.filter((d) => d.pipeline === h.pipelines.instancedOpaque).length, 1);
    assert.equal(draws.filter((d) => d.pipeline === h.pipelines.instancedTransparent).length, 1);
  });

  it('draws translucent repeated shapes in the same order however their shards arrived, and the opaque ones as before (#14934)', () => {
    const PLACE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // A shape's index count names it: 3 for entity 401, 6 for 402, 9 for 403.
    const shard = (n: number): DecodedInstancedShard => ({ carriesItemIds: false,
      templates: [{ positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array(Array.from({ length: n * 3 }, (_, i) => i % 3)), origin: [0, 0, 0] }],
      instances: [{ templateIndex: 0, entityId: 400 + n, color: [0.3, 0.7, 0.9, 1], transform: new Float32Array(PLACE) }] });
    const drawn = (arrival: number[]) => {
      const h = makeSubpassHarness();
      for (const n of arrival) h.scene.addInstancedShard(h.device, shard(n), 0);
      const draws = h.render({ transparencyOverrides: new Map([[401, 0.4], [402, 0.4], [403, 0.4]]) });
      const of = (pipeline: unknown) => draws.filter((d) => d.pipeline === pipeline).map((d) => d.indexCount / 3);
      return { seeThrough: of(h.pipelines.instancedTransparent), opaque: of(h.pipelines.instancedOpaque) };
    };
    assert.deepEqual(drawn([1, 2, 3]).seeThrough, [1, 2, 3]);
    assert.deepEqual(drawn([3, 1, 2]), { seeThrough: [1, 2, 3], opaque: [3, 1, 2] });
  });
});
