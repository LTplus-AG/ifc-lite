/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral witness tests for ShadowPass WebGPU resource creation, pipeline
 * management, uniform packing, ring buffer growth, and lifecycle teardown,
 * exercised exclusively through `shadow-pass.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MathUtils } from './math.js';
import { ShadowPass } from './shadow-pass.js';
import type { ShadowOccluderDraw } from './shadow-types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { STORAGE: 128, COPY_DST: 8, VERTEX: 32, UNIFORM: 64 };
(globalThis as Record<string, unknown>).GPUTextureUsage = { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };

interface BufferWriteRecord {
  label: string;
  floats: Float32Array;
  words: Uint32Array;
}

interface PipelineRecord {
  label: string;
  hasFragment: boolean;
  fragmentEntry?: string;
}

function createShadowTestHarness(minUniformAlign = 256) {
  const createdBuffers: Array<{ label: string; size: number; destroyCount: number }> = [];
  const createdTextures: Array<{ label: string; size: readonly number[]; destroyCount: number }> = [];
  const createdBindGroups: Array<{ label: string; entries: GPUBindGroupEntry[] }> = [];
  const createdPipelines: PipelineRecord[] = [];
  const writes: BufferWriteRecord[] = [];
  const renderBindGroups: Array<{ group: number; offsets?: number[] }> = [];

  const device = {
    limits: { minUniformBufferOffsetAlignment: minUniformAlign },
    queue: {
      writeBuffer(buffer: GPUBuffer & { label?: string }, _offset: number, data: ArrayBuffer | ArrayBufferView, byteOffset = 0, size?: number) {
        const raw = ArrayBuffer.isView(data) ? data.buffer : data;
        const start = ArrayBuffer.isView(data) ? data.byteOffset + byteOffset : byteOffset;
        const length = size ?? (ArrayBuffer.isView(data) ? data.byteLength : raw.byteLength);
        const copy = raw.slice(start, start + length);
        writes.push({
          label: buffer.label ?? '',
          floats: new Float32Array(copy),
          words: new Uint32Array(copy),
        });
      },
    },
    createBuffer(desc: GPUBufferDescriptor) {
      const rec = { label: desc.label ?? '', size: desc.size, destroyCount: 0 };
      createdBuffers.push(rec);
      return {
        label: rec.label,
        size: rec.size,
        destroy() {
          rec.destroyCount += 1;
        },
      };
    },
    createTexture(desc: GPUTextureDescriptor) {
      const size = Array.isArray(desc.size) ? desc.size : [0, 0, 1];
      const rec = { label: desc.label ?? '', size, destroyCount: 0 };
      createdTextures.push(rec);
      return {
        label: rec.label,
        createView: () => ({ label: `${rec.label}-view` }),
        destroy() {
          rec.destroyCount += 1;
        },
      };
    },
    createBindGroupLayout: ({ label }: GPUBindGroupLayoutDescriptor) => ({ label }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => {
      const entries = [...desc.entries];
      createdBindGroups.push({ label: desc.label ?? '', entries });
      return { label: desc.label ?? '' };
    },
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline(desc: GPURenderPipelineDescriptor) {
      createdPipelines.push({
        label: desc.label ?? '',
        hasFragment: Boolean(desc.fragment),
        fragmentEntry: desc.fragment?.entryPoint,
      });
      return { label: desc.label ?? '' };
    },
  } as unknown as GPUDevice;

  const pass = {
    setPipeline() {},
    setBindGroup(group: number, _bg: unknown, offsets?: number[]) {
      renderBindGroups.push({ group, offsets });
    },
    setVertexBuffer() {},
    setIndexBuffer() {},
    drawIndexed() {},
    end() {},
  };
  const encoder = { beginRenderPass: () => pass } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    createdBuffers,
    createdTextures,
    createdBindGroups,
    createdPipelines,
    writes,
    renderBindGroups,
  };
}

describe('ShadowPass resources, pipelines, uniform packing, and lifecycle', () => {
  it('writes clip uniforms on activation, clears once on deactivation, and creates clip pipelines lazily', () => {
    const h = createShadowTestHarness();
    const shadow = new ShadowPass(h.device, 512);

    assert.equal(h.createdPipelines.length, 4);
    assert.equal(h.createdPipelines.every((p) => !p.hasFragment), true);

    shadow.render(h.encoder, MathUtils.identity(), []);
    assert.equal(h.writes.filter((w) => w.label === 'shadow-clip-uniform').length, 0);
    assert.equal(h.createdPipelines.length, 4);

    shadow.render(
      h.encoder,
      MathUtils.identity(),
      [],
      {
        section: { normal: [0, 1, 0], distance: 12, flipped: true },
        box: { min: [98, -1, 18], max: [104, 5, 22] },
      },
      { cameraWorld: [100, 10, 20] },
    );

    assert.equal(h.createdPipelines.length, 8);
    assert.equal(h.createdPipelines.slice(4).every((p) => p.hasFragment && p.fragmentEntry === 'fs_shadow_clip'), true);

    const clipWrites = h.writes.filter((w) => w.label === 'shadow-clip-uniform');
    assert.equal(clipWrites.length, 1);
    assert.deepEqual(Array.from(clipWrites[0]!.floats.subarray(0, 4)), [0, 1, 0, 2]);
    assert.deepEqual(Array.from(clipWrites[0]!.floats.subarray(4, 12)), [-2, -11, -2, 0, 4, -5, 2, 0]);
    assert.equal(clipWrites[0]!.words[12], 7);

    // Clearing the clip writes zeroed flags once, then skips a repeat unclipped frame.
    shadow.render(h.encoder, MathUtils.identity(), [], null);
    assert.equal(h.writes.filter((w) => w.label === 'shadow-clip-uniform').length, 2);
    assert.equal(h.writes.filter((w) => w.label === 'shadow-clip-uniform')[1]!.words[12], 0);

    shadow.render(h.encoder, MathUtils.identity(), [], null);
    assert.equal(h.writes.filter((w) => w.label === 'shadow-clip-uniform').length, 2);

    shadow.destroy();
  });

  it('clears f32 model translation in per-draw uniforms and appends an identity instancePool slot', () => {
    const h = createShadowTestHarness(256);
    const shadow = new ShadowPass(h.device, 512);

    const model = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      5_000_000, 1_000_000, 20, 1,
    ]);
    let poolDrawn = 0;
    const draw: ShadowOccluderDraw = {
      kind: 'quantized',
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      indexCount: 6,
      model,
      origin: [5_000_000, 1_000_000, 20],
      quantParams: [0.25, -1, 2, 0.5],
      entityIdAnchor: 42,
      visibilityFiltered: true,
    };

    shadow.render(h.encoder, MathUtils.identity(), [draw], null, {
      cameraWorld: [5_000_000, 1_000_000, 20],
      instancePool: {
        draw: () => {
          poolDrawn += 1;
          return 1;
        },
      },
    });

    const perDrawWrite = h.writes.find((w) => w.label === 'shadow-per-draw-uniform');
    assert.ok(perDrawWrite);
    assert.deepEqual(Array.from(perDrawWrite.floats.subarray(12, 16)), [0, 0, 0, 1]);
    assert.deepEqual(Array.from(perDrawWrite.floats.subarray(16, 20)), [0.25, -1, 2, 0.5]);
    assert.equal(perDrawWrite.words[28], 42);
    assert.equal(perDrawWrite.words[29], 1);

    const poolFloatBase = 256 / 4;
    assert.equal(perDrawWrite.floats[poolFloatBase + 0], 1);
    assert.equal(perDrawWrite.floats[poolFloatBase + 5], 1);
    assert.equal(perDrawWrite.floats[poolFloatBase + 10], 1);
    assert.equal(perDrawWrite.floats[poolFloatBase + 15], 1);
    assert.equal(poolDrawn, 1);
    assert.deepEqual(
      h.renderBindGroups.filter((b) => b.group === 0).map((b) => b.offsets),
      [[0], [256]],
    );

    shadow.destroy();
  });

  it('doubles the per-draw uniform ring buffer and rebinds shadow-bg past 256 draws', () => {
    const h = createShadowTestHarness(256);
    const shadow = new ShadowPass(h.device, 512);

    const drawTemplate: ShadowOccluderDraw = {
      kind: 'flat',
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      indexCount: 3,
      origin: [0, 0, 0],
    };
    const draws = Array.from({ length: 260 }, () => drawTemplate);
    shadow.render(h.encoder, MathUtils.identity(), draws);

    const perDrawBuffers = h.createdBuffers.filter((b) => b.label === 'shadow-per-draw-uniform');
    assert.equal(perDrawBuffers.length, 2);
    assert.equal(perDrawBuffers[0]!.size, 256 * 256);
    assert.equal(perDrawBuffers[0]!.destroyCount, 1);
    assert.equal(perDrawBuffers[1]!.size, 512 * 256);
    assert.equal(h.createdBindGroups.filter((bg) => bg.label === 'shadow-bg').length, 2);

    shadow.destroy();
  });

  it('recreates depth texture only when resolution changes and makes destroy idempotent', () => {
    const h = createShadowTestHarness();
    const shadow = new ShadowPass(h.device, 512);

    shadow.setResolution(512);
    assert.equal(h.createdTextures.length, 1);

    shadow.setResolution(1024);
    assert.equal(h.createdTextures.length, 2);
    assert.equal(h.createdTextures[0]!.destroyCount, 1);
    assert.deepEqual(h.createdTextures[1]!.size, [1024, 1024, 1]);
    assert.equal(shadow.getResolution(), 1024);

    shadow.destroy();
    shadow.destroy();
    shadow.setResolution(2048);
    shadow.render(h.encoder, MathUtils.identity(), []);

    assert.equal(h.createdTextures.length, 2);
    assert.equal(h.createdTextures[1]!.destroyCount, 1);
    for (const label of ['shadow-light-uniform', 'shadow-per-draw-uniform', 'shadow-clip-uniform']) {
      assert.equal(h.createdBuffers.find((b) => b.label === label)!.destroyCount, 1);
    }
  });
});
