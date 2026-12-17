/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MathUtils } from './math.js';
import {
  MAX_RTE_EYE_RELATIVE_METRES,
  MAX_RTE_LOCAL_METRES,
  RelativeToEyeFrame,
  rteRelativePositionF32,
} from './relative-to-eye.js';
import { Section2DOverlayRenderer } from './section-2d-overlay.js';
import { WorldLineBuffer, type AnchoredLineVertices } from './section-2d-line-buffer.js';
import {
  SECTION_2D_MAX_LINE_PARTITIONS,
  SECTION_2D_UNIFORM_BYTES,
  SECTION_2D_UNIFORM_SLOTS,
} from './shaders/section-2d-overlay.wgsl.js';

(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64,
};

interface MockBuffer {
  id: number;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy(): void;
}

interface MockBindGroup {
  id: number;
  layout: GPUBindGroupLayout;
  buffer: MockBuffer;
  offset: number;
  size: number;
}

interface BufferWrite {
  buffer: MockBuffer;
  offset: number;
  data: Float32Array;
}

interface DrawRecord {
  bindGroup0: MockBindGroup;
  dynamicOffset0: number;
  vertexBuffer: MockBuffer;
  vertexCount: number;
  hasClipBindGroup: boolean;
}

function makeMockGpu() {
  let nextBufferId = 1;
  let nextBindGroupId = 1;
  const buffers: MockBuffer[] = [];
  const live = new Set<MockBuffer>();
  const writes: BufferWrite[] = [];
  const bindGroups: MockBindGroup[] = [];

  const device = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxBufferSize: 256 * 1024 * 1024,
    },
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: (desc: { code: string }) => ({ code: desc.code }) as unknown as GPUShaderModule,
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ desc }) as unknown as GPURenderPipeline,
    createBindGroup: (desc: GPUBindGroupDescriptor) => {
      const entry = (desc.entries as GPUBindGroupEntry[])[0];
      const resource = entry.resource as GPUBufferBinding;
      const bg: MockBindGroup = {
        id: nextBindGroupId++,
        layout: desc.layout,
        buffer: resource.buffer as unknown as MockBuffer,
        offset: resource.offset ?? 0,
        size: resource.size ?? 0,
      };
      bindGroups.push(bg);
      return bg as unknown as GPUBindGroup;
    },
    createBuffer: (desc: GPUBufferDescriptor) => {
      const buf: MockBuffer = {
        id: nextBufferId++,
        size: desc.size,
        usage: desc.usage,
        destroyed: false,
        destroy() {
          this.destroyed = true;
          live.delete(this);
        },
      };
      buffers.push(buf);
      live.add(buf);
      return buf as unknown as GPUBuffer;
    },
    queue: {
      writeBuffer: (buffer: GPUBuffer, offset: number, data: ArrayBufferView) => {
        const mockBuf = buffer as unknown as MockBuffer;
        assert.ok(!mockBuf.destroyed, 'must not write into a destroyed GPUBuffer');
        assert.ok(offset + data.byteLength <= mockBuf.size,
          `write [${offset}, ${offset + data.byteLength}) exceeds buffer size ${mockBuf.size}`);
        writes.push({
          buffer: mockBuf,
          offset,
          data: new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        });
      },
    },
  } as unknown as GPUDevice;

  return { device, buffers, live, writes, bindGroups };
}

function makeMockPass() {
  const draws: DrawRecord[] = [];
  let currentBindGroup0: MockBindGroup | null = null;
  let currentDynamicOffset0 = -1;
  let currentHasClip = false;
  let currentVertexBuffer: MockBuffer | null = null;

  const pass = {
    setPipeline() {},
    setBindGroup(index: number, bindGroup: GPUBindGroup, offsets?: number[]) {
      if (index === 0) {
        currentBindGroup0 = bindGroup as unknown as MockBindGroup;
        currentDynamicOffset0 = offsets?.[0] ?? 0;
      } else if (index === 1) {
        currentHasClip = true;
      }
    },
    setVertexBuffer(_slot: number, buffer: GPUBuffer) {
      currentVertexBuffer = buffer as unknown as MockBuffer;
    },
    draw(vertexCount: number) {
      assert.ok(currentBindGroup0, 'bind group 0 must be bound before draw');
      assert.ok(currentVertexBuffer, 'vertex buffer must be bound before draw');
      assert.ok(!currentBindGroup0.buffer.destroyed, 'bound uniform buffer must not be destroyed');
      assert.ok(!currentVertexBuffer.destroyed, 'bound vertex buffer must not be destroyed');
      draws.push({
        bindGroup0: currentBindGroup0,
        dynamicOffset0: currentDynamicOffset0,
        vertexBuffer: currentVertexBuffer,
        vertexCount,
        hasClipBindGroup: currentHasClip,
      });
      currentHasClip = false;
    },
  } as unknown as GPURenderPassEncoder;

  return { pass, draws };
}

describe('WorldLineBuffer & Section2DOverlayRenderer RTE partition scaling (#13050)', () => {
  it('coalesces 1,266 same-site anchored partitions into one GPU vertex buffer and preserves survey precision', () => {
    const gpu = makeMockGpu();
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    // 1,266 individual anchors spread across a 633 m site at 5,000 km survey coordinates.
    const siteBaseX = 5_000_000.125;
    const inputs: AnchoredLineVertices[] = Array.from({ length: 1_266 }, (_, index) => ({
      origin: [siteBaseX + index * 0.5, 10, -20] as const,
      localVertices: new Float32Array([0, 0, 0, 0.25, 1.5, 0]),
    }));

    renderer.setLineOverlay('annotation', inputs);

    const vertexBuffers = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.VERTEX) !== 0);
    assert.equal(vertexBuffers.length, 1, '1,266 same-site anchors must coalesce into a single vertex buffer');
    assert.equal(vertexBuffers[0].size, 1_266 * 6 * Float32Array.BYTES_PER_ELEMENT);

    const eye: [number, number, number] = [siteBaseX, 10, -20];
    const frame = new RelativeToEyeFrame();
    frame.update({ x: eye[0], y: eye[1], z: eye[2] }, MathUtils.identity(), MathUtils.identity());

    const { pass, draws } = makeMockPass();
    renderer.drawLineOverlay(pass, new Float32Array(16), 'annotation', frame.getViewProjection().m, eye);

    assert.equal(draws.length, 1, 'coalesced same-site anchors issue one draw call');
    assert.equal(draws[0].vertexCount, 1_266 * 2);

    // Verify the last segment's reconstructed eye-relative world coordinate kept sub-mm precision.
    const vertexWrite = gpu.writes.find((w) => w.buffer === vertexBuffers[0]);
    assert.ok(vertexWrite);
    const lastSegOffset = 1_265 * 6;
    const uniformWrite = gpu.writes.filter((w) => w.buffer === draws[0].bindGroup0.buffer && w.offset === draws[0].dynamicOffset0).at(-1);
    assert.ok(uniformWrite);
    const endRel = rteRelativePositionF32(
      [vertexWrite.data[lastSegOffset + 3], vertexWrite.data[lastSegOffset + 4], vertexWrite.data[lastSegOffset + 5]],
      uniformWrite.data.subarray(SECTION_2D_UNIFORM_SLOTS.originDeltaHigh),
    );
    assert.ok(Math.abs(endRel[0] - (1_265 * 0.5 + 0.25)) < 1e-4, `expected 632.75, got ${endRel[0]}`);
    assert.ok(Math.abs(endRel[1] - 1.5) < 1e-4, `expected 1.5, got ${endRel[1]}`);

    renderer.dispose();
    assert.equal(gpu.live.size, 0, 'dispose destroys every GPU buffer');
  });

  it('coalesces nearby anchors that straddle an 8,192 m spatial cell boundary', () => {
    const gpu = makeMockGpu();
    const buffer = new WorldLineBuffer(1);

    buffer.upload(gpu.device, [
      { origin: [MAX_RTE_LOCAL_METRES - 1, 0, 0], localVertices: new Float32Array([0, 0, 0, 5, 0, 0]) },
      { origin: [MAX_RTE_LOCAL_METRES + 1, 0, 0], localVertices: new Float32Array([0, 0, 0, 5, 0, 0]) },
    ]);

    const vertexBuffers = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.VERTEX) !== 0);
    assert.equal(vertexBuffers.length, 1, 'anchors 2 m apart across the 8,192 m cell boundary must coalesce');
    assert.equal(buffer.vertexCount, 4);
    const write = gpu.writes.find((w) => w.buffer === vertexBuffers[0])!;
    // Second segment starts at +2 m relative to first origin (8191) and ends at +7 m.
    assert.equal(write.data[6], 2);
    assert.equal(write.data[9], 7);

    buffer.clear();
    assert.equal(gpu.live.size, 0);
  });

  it('releases a failed overflow allocation and reuses the successful retry across frames (#13378)', (t) => {
    const gpu = makeMockGpu();
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm', 4);
    const count = SECTION_2D_MAX_LINE_PARTITIONS + 1;
    const step = MAX_RTE_LOCAL_METRES * 3;
    const lines: AnchoredLineVertices[] = Array.from({ length: count }, (_, i) => ({
      origin: [(i % 17) * step, 0, Math.floor(i / 17) * step],
      localVertices: new Float32Array([0, 0, 0, 1, 0, 0]),
    }));
    renderer.setLineOverlay('dxf', lines);
    const before = new Set(gpu.live);
    const draw = () => {
      const { pass, draws } = makeMockPass();
      renderer.drawLineOverlay(pass, new Float32Array(16), 'dxf', new Float32Array(16), [0, 0, 0]);
      return draws;
    };
    t.mock.method(gpu.device, 'createBindGroup', () => {
      throw new Error('overflow binding failed');
    }, { times: 1 });
    assert.throws(draw, /overflow binding failed/);
    assert.deepStrictEqual(gpu.live, before, 'no leaked uniform or lost vertex buffers');

    const retry = draw();
    assert.equal(retry.length, count);
    const overflow = retry[count - 1].bindGroup0;
    assert.notEqual(overflow.buffer, retry[0].bindGroup0.buffer);
    assert.equal(draw()[count - 1].bindGroup0, overflow, 'reuse the overflow binding on the next frame');
    renderer.dispose();
    assert.equal(gpu.live.size, 0);
  });

  it('uploads and draws > 256 genuinely far-apart partitions without RangeError using overflow uniforms', () => {
    const gpu = makeMockGpu();
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    // 320 partitions spaced 20,000 m apart in an 18x18 grid — each > 2 * MAX_RTE_LOCAL_METRES
    // apart so none can coalesce, yet all within ±MAX_RTE_EYE_RELATIVE_METRES (1,000 km) of the eye.
    const partitionCount = SECTION_2D_MAX_LINE_PARTITIONS + 64; // 320
    const step = MAX_RTE_LOCAL_METRES * 3; // 24,576 m
    const inputs: AnchoredLineVertices[] = Array.from({ length: partitionCount }, (_, index) => {
      const gx = index % 18;
      const gz = Math.floor(index / 18);
      return {
        origin: [gx * step, 0, gz * step] as const,
        localVertices: new Float32Array([0, 0, 0, 1, 0, 0]),
      };
    });

    renderer.setLineOverlay('dxf', inputs);

    const eye: [number, number, number] = [9 * step, 10, 9 * step];
    const frame = new RelativeToEyeFrame();
    frame.update({ x: eye[0], y: eye[1], z: eye[2] }, MathUtils.identity(), MathUtils.identity());

    const { pass, draws } = makeMockPass();
    renderer.drawLineOverlay(pass, new Float32Array(16), 'dxf', frame.getViewProjection().m, eye);

    assert.equal(draws.length, partitionCount, 'every in-envelope far-apart partition must draw');

    // Every draw in one render pass must use a distinct (uniformBuffer, byteOffset) slot so no uniform aliases.
    const slotKeys = new Set<string>();
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i];
      const key = `${d.bindGroup0.buffer.id}:${d.dynamicOffset0}`;
      assert.ok(!slotKeys.has(key), `duplicate uniform slot ${key} at draw ${i}`);
      slotKeys.add(key);
      assert.equal(d.bindGroup0.size, SECTION_2D_UNIFORM_BYTES);

      const uniformWrite = gpu.writes.filter((w) => w.buffer === d.bindGroup0.buffer && w.offset === d.dynamicOffset0).at(-1);
      assert.ok(uniformWrite, `uniform write missing for draw ${i}`);
      const rel = rteRelativePositionF32(
        [0, 0, 0],
        uniformWrite.data.subarray(SECTION_2D_UNIFORM_SLOTS.originDeltaHigh),
      );
      assert.ok(Math.abs(rel[0] - (inputs[i].origin[0] - eye[0])) < 1e-3, `draw ${i} X delta mismatch`);
      assert.ok(Math.abs(rel[2] - (inputs[i].origin[2] - eye[2])) < 1e-3, `draw ${i} Z delta mismatch`);
    }

    // Overflow draws also support section clipping cleanly.
    const { pass: clippedPass, draws: clippedDraws } = makeMockPass();
    renderer.drawLineOverlay(
      clippedPass,
      new Float32Array(16),
      'dxf',
      frame.getViewProjection().m,
      eye,
      [{ normal: [0, 1, 0], distance: 5, flipped: false }],
    );
    assert.equal(clippedDraws.length, partitionCount);
    assert.ok(clippedDraws.every((d) => d.hasClipBindGroup), 'overflow partitions must also bind the clip block');

    // Replacing with a small overlay must destroy the overflow uniform buffer immediately.
    const uniformBuffersBeforeClear = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.UNIFORM) !== 0 && !b.destroyed);
    assert.ok(uniformBuffersBeforeClear.length >= 3, 'main uniform + clip + overflow uniform buffers exist');
    renderer.setLineOverlay('dxf', { origin: [0, 0, 0], localVertices: new Float32Array([0, 0, 0, 1, 0, 0]) });
    const overflowDestroyed = uniformBuffersBeforeClear.some((b) => b.destroyed);
    assert.ok(overflowDestroyed, 'replacing a >256 overlay destroys its overflow uniform buffer');

    renderer.dispose();
    assert.equal(gpu.live.size, 0, 'dispose destroys every remaining vertex and uniform buffer');
  });

  it('handles 1,266 genuinely far-apart partitions without RangeError and skips out-of-envelope ones without overflow allocation', () => {
    const gpu = makeMockGpu();
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    // 1,266 partitions spaced 25 km apart along X (spanning > 31,000 km).
    const step = 25_000;
    const inputs: AnchoredLineVertices[] = Array.from({ length: 1_266 }, (_, index) => ({
      origin: [index * step, 0, 0] as const,
      localVertices: new Float32Array([0, 0, 0, 1, 0, 0]),
    }));

    renderer.setLineOverlay('alignment', inputs);

    // Standing at x = 0, only partitions with x <= MAX_RTE_EYE_RELATIVE_METRES (1,000,000 m) are drawable:
    // indices 0..40 -> 41 draws, well under 256 -> zero overflow uniform buffer needed!
    const uniformCountBeforeDraw = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.UNIFORM) !== 0).length;
    const eye: [number, number, number] = [0, 0, 0];
    const frame = new RelativeToEyeFrame();
    frame.update({ x: 0, y: 0, z: 0 }, MathUtils.identity(), MathUtils.identity());

    const { pass, draws } = makeMockPass();
    renderer.drawLineOverlay(pass, new Float32Array(16), 'alignment', frame.getViewProjection().m, eye);

    const expectedDrawable = Math.floor(MAX_RTE_EYE_RELATIVE_METRES / step) + 1;
    assert.equal(draws.length, expectedDrawable);
    const uniformCountAfterDraw = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.UNIFORM) !== 0).length;
    assert.equal(uniformCountAfterDraw, uniformCountBeforeDraw,
      'skipping out-of-envelope partitions avoids allocating an overflow uniform buffer');

    renderer.dispose();
    assert.equal(gpu.live.size, 0);
  });

  it('still rejects coordinates outside ±MAX_RTE_LOCAL_METRES and non-finite values without leaking GPU buffers', () => {
    const gpu = makeMockGpu();
    const buffer = new WorldLineBuffer(1);

    const badEnvelope: AnchoredLineVertices[] = [
      { origin: [0, 0, 0], localVertices: new Float32Array([0, 0, 0, 1, 0, 0]) },
      { origin: [50_000, 0, 0], localVertices: new Float32Array([0, 0, 0, MAX_RTE_LOCAL_METRES + 1, 0, 0]) },
    ];
    assert.throws(() => buffer.upload(gpu.device, badEnvelope), /precision envelope/);
    assert.equal(gpu.live.size, 0, 'failed validation must not leak earlier buffers');

    const badAnchor: AnchoredLineVertices[] = [
      { origin: [0, 0, 0], localVertices: new Float32Array([0, 0, 0, 1, 0, 0]) },
      { origin: [Number.NaN, 0, 0], localVertices: new Float32Array([0, 0, 0, 1, 0, 0]) },
    ];
    assert.throws(() => buffer.upload(gpu.device, badAnchor), RangeError);
    assert.equal(gpu.live.size, 0);
  });

  it('respects device.limits.maxBufferSize when coalescing same-site partitions', () => {
    const gpu = makeMockGpu();
    // Each segment is 6 floats = 24 bytes; cap at 48 bytes so at most 2 segments fit per vertex buffer.
    (gpu.device.limits as unknown as { maxBufferSize: number }).maxBufferSize = 48;
    const buffer = new WorldLineBuffer(1);
    const inputs: AnchoredLineVertices[] = Array.from({ length: 5 }, (_, index) => ({
      origin: [index, 0, 0] as const,
      localVertices: new Float32Array([0, 0, 0, 1, 0, 0]),
    }));

    buffer.upload(gpu.device, inputs);
    const vertexBuffers = gpu.buffers.filter((b) => (b.usage & GPUBufferUsage.VERTEX) !== 0);
    assert.equal(vertexBuffers.length, 3, '5 x 24 B segments with a 48 B cap split into 3 vertex buffers (2 + 2 + 1)');
    assert.ok(vertexBuffers.every((b) => b.size <= 48));
    assert.equal(buffer.vertexCount, 10);

    buffer.clear();
    assert.equal(gpu.live.size, 0);
  });
});
