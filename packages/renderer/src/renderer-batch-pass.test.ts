/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for batched mesh classification, uniform template setup,
 * pipeline selection, draw issuance, and partial sub-batch retirement (#13378).
 * Imports only public/pre-existing `origin/main` modules for revert-oracle validity.
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import {
  MESH_FLAGS_BYTE_OFFSET,
  MESH_FLAG_RTE_DRAWABLE,
  MESH_UNIFORM_BYTES,
} from './mesh-rte-uniforms.js';
import { MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import type { Scene } from './scene.js';
import type { BatchedMesh, RenderOptions } from './types.js';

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

interface DrawRecord {
  pipeline: unknown;
  indexBuffer: unknown;
  indexCount: number;
}

function makeBatchPassHarness() {
  const pipelines = {
    default: { label: 'default', getBindGroupLayout: () => ({}) },
    opaqueDiscardFree: { label: 'opaque-discard-free' },
    opaqueFiltered: { label: 'opaque-filtered' },
    transparent: { label: 'transparent' },
    instancedOpaque: { label: 'instanced-opaque' },
  };
  const bufferMirrors = new WeakMap<object, Uint8Array>();
  const draws: DrawRecord[] = [];
  let activePipeline: unknown = null;
  let activeIndexBuffer: unknown = null;

  const pass = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (prop === 'setPipeline') return (p: unknown) => { activePipeline = p; };
      if (prop === 'setIndexBuffer') return (buf: unknown) => { activeIndexBuffer = buf; };
      if (prop === 'drawIndexed') {
        return (indexCount: number) => {
          draws.push({ pipeline: activePipeline, indexBuffer: activeIndexBuffer, indexCount });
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
    writeBuffer(buffer: object, offset: number, data: ArrayBuffer | ArrayBufferView) {
      const mirror = bufferMirrors.get(buffer);
      if (!mirror) return;
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      mirror.set(bytes, offset);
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
        case 'createBuffer': return (desc: { label?: string; size: number; usage?: number }) => {
          const buf = {
            label: desc.label,
            size: desc.size,
            usage: desc.usage ?? 0,
            destroy() { /* no-op */ },
            getMappedRange: () => new ArrayBuffer(desc.size),
            unmap() { /* no-op */ },
          };
          bufferMirrors.set(buf, new Uint8Array(desc.size));
          return buf;
        };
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
        case 'opaquePipeline': return (kind: string, mode?: { discardFree?: boolean }) =>
          kind === 'instanced'
            ? pipelines.instancedOpaque
            : (mode?.discardFree ? pipelines.opaqueDiscardFree : pipelines.opaqueFiltered);
        case 'getTexturedPipeline': return () => pipelines.default;
        case 'getTransparentPipeline': return () => pipelines.transparent;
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
    readUniform(batch: BatchedMesh): { f32: Float32Array; u32: Uint32Array } {
      const slot = batch.uniformSlot!;
      const mirror = bufferMirrors.get(slot.buffer)!;
      const slice = mirror.subarray(slot.offset, slot.offset + slot.size);
      return {
        f32: new Float32Array(slice.buffer, slice.byteOffset, slice.byteLength / 4),
        u32: new Uint32Array(slice.buffer, slice.byteOffset, slice.byteLength / 4),
      };
    },
    render(options: RenderOptions = {}) {
      draws.length = 0;
      renderer.render({ visualEnhancement: { enabled: false }, ...options });
      return draws.slice();
    },
  };
}

function triangleAt(
  expressId: number,
  color: [number, number, number, number],
  origin: [number, number, number] = [0, 0, 0],
  size = 1,
): MeshData {
  const [ox, oy, oz] = origin;
  return {
    expressId,
    positions: new Float32Array([ox, oy, oz, ox + size, oy, oz, ox, oy + size, oz]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
  };
}

const GREY: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
const RED: [number, number, number, number] = [0.8, 0.1, 0.1, 1];
const BLUE: [number, number, number, number] = [0.1, 0.2, 0.9, 1];

describe('Renderer batched mesh pass (#13378)', () => {
  it('applies frustum culling, contribution culling, and LOD1 index selection with exact stats', () => {
    const h = makeBatchPassHarness();
    h.scene.appendToBatches(
      [
        triangleAt(1, GREY, [1000, 1000, 0], 1),
        triangleAt(2, BLUE, [0, 0, 0], 0.0001),
        triangleAt(3, RED, [0, 0, 0], 0.2),
      ],
      h.device,
      h.pipeline as never,
      false,
    );
    const visibleBatch = h.scene.getBatchedMeshes().find((b) => b.expressIds.includes(3))!;
    const lod1Buffer = h.device.createBuffer({ size: 12, usage: GPUBufferUsage.INDEX });
    visibleBatch.lod1IndexBuffer = lod1Buffer;
    visibleBatch.lod1IndexCount = 3;

    const draws = h.render({
      contributionCull: { pixelRadius: 1 },
      lod: { screenPx: 100 },
    });
    assert.equal(draws.length, 1);
    assert.equal(draws[0]?.indexBuffer, lod1Buffer);

    const stats = h.renderer.getFrameStats()!;
    assert.equal(stats.batchesFrustumCulled, 1);
    assert.equal(stats.batchesContributionCulled, 1);
    assert.equal(stats.batchesAtLod1, 1);
    assert.equal(stats.batchesDrawn, 1);
    assert.equal(stats.drawCalls, 1);
  });

  it('sets MESH_FLAG_ENTITY_VISIBILITY and non-discardFree pipeline on filtered batches and clears the bit on unfiltered batches', () => {
    const h = makeBatchPassHarness();
    h.scene.appendToBatches(
      [triangleAt(1, GREY), triangleAt(2, GREY), triangleAt(3, RED)],
      h.device,
      h.pipeline as never,
      false,
    );
    for (const batch of h.scene.getBatchedMeshes()) batch.bounds = undefined;
    const greyBatch = h.scene.getBatchedMeshes().find((b) => b.expressIds.includes(1))!;
    const redBatch = h.scene.getBatchedMeshes().find((b) => b.expressIds.includes(3))!;

    const draws = h.render({ hiddenIds: new Set([1]) });
    const filteredDraws = draws.filter((d) => d.pipeline === h.pipelines.opaqueFiltered);
    const discardFreeDraws = draws.filter((d) => d.pipeline === h.pipelines.opaqueDiscardFree);
    assert.equal(filteredDraws.length, 1);
    assert.equal(discardFreeDraws.length, 1);

    const greyUniform = h.readUniform(greyBatch);
    const greyFlagsX = greyUniform.u32[MESH_FLAGS_BYTE_OFFSET / 4]!;
    assert.notEqual(greyFlagsX & MESH_FLAG_RTE_DRAWABLE, 0);
    assert.notEqual(greyFlagsX & MESH_FLAG_ENTITY_VISIBILITY, 0);

    const redUniform = h.readUniform(redBatch);
    const redFlagsX = redUniform.u32[MESH_FLAGS_BYTE_OFFSET / 4]!;
    assert.notEqual(redFlagsX & MESH_FLAG_RTE_DRAWABLE, 0);
    assert.equal(redFlagsX & MESH_FLAG_ENTITY_VISIBILITY, 0);
  });

  it('packs section/clip flags and quantized params while skipping batches outside RTE envelope', () => {
    const h = makeBatchPassHarness();
    h.scene.appendToBatches(
      [triangleAt(1, GREY), triangleAt(2, RED)],
      h.device,
      h.pipeline as never,
      false,
    );
    for (const batch of h.scene.getBatchedMeshes()) batch.bounds = undefined;
    const okBatch = h.scene.getBatchedMeshes().find((b) => b.expressIds.includes(1))!;
    const badBatch = h.scene.getBatchedMeshes().find((b) => b.expressIds.includes(2))!;
    okBatch.quantized = { min: [1, 2, 3], step: 0.25 };
    badBatch.origin = [5_000_000, 0, 0];

    h.renderer.setModelBounds({ min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } });
    const draws = h.render({
      sectionPlane: { axis: 'side', position: 50, enabled: true, flipped: true },
      clipBox: { enabled: true, min: [-5, -5, -5], max: [5, 5, 5] },
    });
    assert.equal(draws.length, 1);

    const { f32, u32 } = h.readUniform(okBatch);
    assert.equal(u32[MESH_FLAGS_BYTE_OFFSET / 4 + 1], 0x1 | 0x2 | 0x4);
    assert.deepEqual([f32[56], f32[57], f32[58], f32[59]], [1, 2, 3, 0.25]);
  });

  it('draws see-through colour groups in the same order however they arrived, and leaves the opaque order alone (#14934)', () => {
    const glass = (id: number, c: number): MeshData => ({ ...triangleAt(id, [c, 0.4, 0.6, 0.3]), indices: new Uint32Array(Array.from({ length: id * 3 }, (_, i) => i % 3)) });
    const solid = (id: number, c: number): MeshData => ({ ...glass(id, c), color: [c, 0.4, 0.6, 1] });
    // An element's triangle count is its id, so a draw's index count names its group.
    const drawnIn = (order: number[], make: typeof glass, options: RenderOptions = {}) => {
      const h = makeBatchPassHarness();
      for (const id of order) h.scene.appendToBatches([make(id, id / 10)], h.device, h.pipeline as never, false);
      for (const batch of h.scene.getBatchedMeshes()) batch.bounds = undefined;
      return h.render(options).map((d) => [d.pipeline === h.pipelines.transparent, d.indexCount / 3]);
    };
    const first = drawnIn([1, 2, 3, 4, 5], glass);
    assert.equal(first.length, 5);
    assert.ok(first.every(([transparent]) => transparent));
    assert.deepEqual(drawnIn([4, 2, 5, 1, 3], glass), first);
    assert.deepEqual(drawnIn([5, 4, 3, 2, 1], glass), first);
    // X-Ray subsets: faded elements of opaque groups.
    const fade = { transparencyOverrides: new Map([1, 2, 3, 4, 5].map((id) => [id, 0.2])) };
    assert.deepEqual(drawnIn([4, 2, 5, 1, 3], solid, fade), drawnIn([1, 2, 3, 4, 5], solid, fade));
    // Without bounds the opaque groups keep the order of the scene's list.
    assert.deepEqual(drawnIn([4, 2, 5, 1, 3], solid), [4, 2, 5, 1, 3].map((id) => [false, id]));
  });

  it('draws opaque partial sub-batches before transparent ones and retires unused slots on epoch changes', () => {
    const h = makeBatchPassHarness();
    h.scene.appendToBatches(
      [triangleAt(1, GREY), triangleAt(2, GREY)],
      h.device,
      h.pipeline as never,
      false,
    );
    for (const batch of h.scene.getBatchedMeshes()) batch.bounds = undefined;

    const splitDraws = h.render({ transparencyOverrides: new Map([[1, 0.4]]) });
    assert.equal(splitDraws.length, 2);
    assert.equal(splitDraws[0]?.pipeline, h.pipelines.opaqueDiscardFree);
    assert.equal(splitDraws[1]?.pipeline, h.pipelines.transparent);
    assert.equal(h.scene['partialBatchCache'].size, 2);

    // Keep hasPartialSources active with an unrelated hidden id so retireUnusedAlphaSlots cleans up the split slots.
    const wholeDraws = h.render({ transparencyOverrides: new Map(), hiddenIds: new Set([999]) });
    assert.equal(wholeDraws.length, 1);
    assert.equal(wholeDraws[0]?.pipeline, h.pipelines.opaqueDiscardFree);
    assert.equal(h.scene['partialBatchCache'].size, 0);
  });
});
