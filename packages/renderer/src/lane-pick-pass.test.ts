/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LanePickPass, type LanePickDraw } from './lane-pick-pass.js';
import { MathUtils } from './math.js';
import type { PickClipState } from './pick-types.js';
import { packPickClip } from './pick-uniforms.js';
import { MAX_RTE_EYE_RELATIVE_METRES, RelativeToEyeSnapshot, splitFloat64ForRte } from './relative-to-eye.js';
import { packRteClipBox, rtePlaneDistance } from './rte-clip-space.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= { COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };

function draw(anchor: number, origin: LanePickDraw['origin'], layout: LanePickDraw['layout'] = 'flat'): LanePickDraw {
  return {
    anchor, origin, layout,
    vertexBuffer: {} as GPUBuffer,
    indexBuffer: {} as GPUBuffer,
    indexFormat: layout === 'quantized' ? 'uint16' : undefined,
    indexCount: layout === 'flat' ? 3 : 6,
    quantized: layout === 'quantized' ? { min: [-2.125, 0.25, 7.5], step: 0.00031 } : undefined,
  };
}

// Reconstruct the old one-write-per-draw payload independently of the staging
// path. Use scalar f64 splits so a change to the shared bulk packer is visible.
function referenceSlot(batch: LanePickDraw, snapshot: RelativeToEyeSnapshot, clip: PickClipState | null): Uint8Array {
  const scratch = new Float32Array(64);
  const flags = new Uint32Array(scratch.buffer, 44 * 4, 4);
  const camera = snapshot.getCameraWorld();
  for (let axis = 0; axis < 3; axis++) {
    const [hi, lo] = splitFloat64ForRte(batch.origin[axis] - camera[axis]);
    scratch[48 + axis] = hi;
    scratch[52 + axis] = lo;
  }
  scratch.set(snapshot.getViewProjection().m);
  scratch.set(MathUtils.identity().m, 16);
  packPickClip(clip, scratch, flags, 32);
  packRteClipBox(clip?.clipBox, camera, scratch, 32);
  if (clip?.sectionPlane) scratch[43] = rtePlaneDistance(clip.sectionPlane.distance, clip.sectionPlane.normal, camera);
  flags[1] = batch.anchor;
  if (batch.quantized) {
    scratch.set(batch.quantized.min, 56);
    scratch[59] = batch.quantized.step;
  }
  return new Uint8Array(scratch.buffer);
}

function harness(alignment = 256, maxBufferSize = 268435456) {
  const buffers: GPUBuffer[] = [];
  const destroyed: GPUBuffer[] = [];
  const groups = new Map<GPUBindGroup, GPUBuffer>();
  const writes: { buffer: GPUBuffer; offset: number; bytes: Uint8Array; source: ArrayBufferLike }[] = [];
  const bindings: { buffer: GPUBuffer; offset: number; offsets: Uint32Array }[] = [];
  const indices: [GPUBuffer, GPUIndexFormat][] = [];
  const vertices: GPUBuffer[] = [];
  const counts: number[] = [];
  const extraClip = {} as GPUBuffer;
  const queue: Partial<GPUQueue> = {
    writeBuffer(buffer, offset, data, start = 0, size) {
      const source = ArrayBuffer.isView(data) ? data.buffer : data;
      const unit = data instanceof Float32Array ? 4 : 1;
      const byteStart = (ArrayBuffer.isView(data) ? data.byteOffset : 0) + start * unit;
      const length = size === undefined ? data.byteLength - start * unit : size * unit;
      assert.ok(offset + length <= buffer.size);
      writes.push({ buffer, offset, bytes: new Uint8Array(source, byteStart, length).slice(), source });
    },
  };
  const device: Partial<GPUDevice> = {
    limits: { minUniformBufferOffsetAlignment: alignment, maxBufferSize } as GPUSupportedLimits,
    queue: queue as GPUQueue,
    pushErrorScope() {},
    popErrorScope: async () => null,
    createShaderModule: () => ({} as GPUShaderModule),
    createBindGroupLayout: () => ({} as GPUBindGroupLayout),
    createPipelineLayout: () => ({} as GPUPipelineLayout),
    createRenderPipeline(desc) {
      assert.equal(desc.depthStencil?.depthCompare, 'greater');
      assert.equal(desc.depthStencil?.depthWriteEnabled, true);
      return {} as GPURenderPipeline;
    },
    createBuffer(desc) {
      const buffer = { size: desc.size, destroy() { destroyed.push(buffer); } } as GPUBuffer;
      if (desc.label === 'lane-pick-uniforms') buffers.push(buffer);
      return buffer;
    },
    createBindGroup(desc) {
      const group = {} as GPUBindGroup;
      if (desc.label === 'lane-pick-bind-group') {
        const entries = Array.from(desc.entries);
        const uniforms = entries.find(entry => entry.binding === 0)!.resource as GPUBufferBinding;
        const extra = entries.find(entry => entry.binding === 2)!.resource as GPUBufferBinding;
        assert.equal(uniforms.size, 256);
        assert.equal(extra.buffer, extraClip);
        groups.set(group, uniforms.buffer);
      }
      return group;
    },
  };
  const pass: Partial<GPURenderPassEncoder> = {
    setPipeline() {},
    setBindGroup(
      index: number, group: GPUBindGroup | null | undefined, offsets?: Iterable<number>, start: number = 0, length?: number,
    ): undefined {
      if (index !== 0) return;
      assert.ok(group);
      assert.ok(offsets instanceof Uint32Array);
      assert.equal(length, 1);
      const offset = offsets[start]!;
      const buffer = groups.get(group)!;
      assert.equal(offset % alignment, 0);
      assert.ok(offset + 256 <= buffer.size);
      assert.ok(!destroyed.includes(buffer));
      // WebGPU consumes the value during setBindGroup, before the next draw.
      bindings.push({ buffer, offset, offsets });
    },
    setVertexBuffer(_slot, buffer) { assert.ok(buffer); vertices.push(buffer); },
    setIndexBuffer(buffer: GPUBuffer, format: GPUIndexFormat) { indices.push([buffer, format]); },
    drawIndexed(count: number) { counts.push(count); },
  };
  const lane = new LanePickPass(device as GPUDevice, extraClip);
  const originSnapshot = new RelativeToEyeSnapshot(1, [0, 0, 0], MathUtils.identity());
  function encode(draws: LanePickDraw[], snapshot = originSnapshot, clip: PickClipState | null = null) {
    return lane.encode(pass as GPURenderPassEncoder, { draws }, snapshot, clip);
  }
  return { lane, encode, buffers, destroyed, groups, bindings, writes, vertices, indices, counts };
}

describe('lane pick uniform uploads (#10264)', () => {
  it('matches every byte of independent per-draw records across camera, clipping and layout changes', () => {
    const h = harness();
    const projection = MathUtils.identity();
    projection.m[0] = 1.412;
    projection.m[9] = -0.876;
    const cameras = [
      new RelativeToEyeSnapshot(1, [5_000_000.125, -12.003, 3.125], projection),
      new RelativeToEyeSnapshot(2, [4_998_765.00004, 25.125, -13.5], MathUtils.identity()),
    ];
    const clip: PickClipState = {
      sectionPlane: { normal: [0.6, 0, -0.8], distance: 3_000_000.00001, flipped: true },
      clipBox: { enabled: true, min: [4_999_999.999, -20, -5], max: [5_000_002.01, 30, 20] },
    };
    const batches = [
      draw(0x7fa01234, [5_000_123.00001, -0.0000001, 2.75], 'quantized'),
      draw(0xff000001, [5_500_000.11111, -2000.01, 17.75], 'textured'),
      draw(0x01000002, [4_999_999.875, 23.6, -18.001]),
    ];
    for (const [i, snapshot] of cameras.entries()) {
      const state = i === 0 ? clip : null;
      const draws = i === 0 ? batches : [...batches].reverse();
      assert.equal(h.encode(draws, snapshot, state), 3);
      assert.equal(h.writes.length, i + 1);
      const upload = h.writes[i]!;
      assert.equal(upload.offset, 0);
      assert.equal(upload.bytes.length, draws.length * 256);
      for (const [slot, batch] of draws.entries()) {
        const idx = i * 3 + slot;
        assert.equal(h.bindings[idx]!.offset, slot * 256);
        assert.equal(h.bindings[idx]!.buffer, upload.buffer);
        assert.deepEqual(upload.bytes.slice(slot * 256, (slot + 1) * 256), referenceSlot(batch, snapshot, state));
        assert.equal(h.vertices[idx], batch.vertexBuffer);
        assert.equal(h.indices[idx]![0], batch.indexBuffer);
        assert.equal(h.indices[idx]![1], batch.indexFormat ?? 'uint32');
        assert.equal(h.counts[idx], batch.indexCount);
      }
    }
    assert.equal(h.writes[0]!.source, h.writes[1]!.source);
    assert.equal(h.groups.size, 1);
    h.lane.destroy();
  });

  for (const [alignment, stride] of [[64, 256], [192, 384], [256, 256], [512, 512]] as const) {
    it(`preserves sparse offsets and uploads only the drawn span at alignment ${alignment}`, () => {
      const h = harness(alignment);
      const far = draw(1, [MAX_RTE_EYE_RELATIVE_METRES + 1, 0, 0]);
      const first = draw(2, [-MAX_RTE_EYE_RELATIVE_METRES, -0, 0]);
      const last = draw(3, [1.235, 2, 3], 'quantized');
      assert.equal(h.encode([far, first, far, last, far]), 2);
      assert.deepEqual(h.bindings.map(b => b.offset), [stride, 3 * stride]);
      assert.equal(h.writes.length, 1);
      const upload = h.writes[0]!;
      assert.equal(upload.offset, stride);
      assert.equal(upload.bytes.length, 2 * stride + 256);
      const snapshot = new RelativeToEyeSnapshot(1, [0, 0, 0], MathUtils.identity());
      assert.deepEqual(upload.bytes.slice(0, 256), referenceSlot(first, snapshot, null));
      assert.deepEqual(upload.bytes.slice(2 * stride), referenceSlot(last, snapshot, null));
      h.lane.destroy();
    });
  }

  it('leaves an empty pass unallocated, skips out-of-envelope batches and rejects invalid source data', () => {
    const h = harness();
    assert.equal(h.encode([]), 0);
    assert.equal(h.buffers.length, 0);
    assert.equal(h.encode([draw(1, [0, 0, 2_000_000])]), 0);
    assert.throws(() => h.encode([draw(2, [NaN, 0, 0])]), /finite/);
    assert.equal(h.writes.length, 0);
    assert.equal(h.bindings.length, 0);
    assert.equal(h.counts.length, 0);
    h.lane.destroy();
  });

  it('writes once for thousands of batches, reuses storage, rebinds on growth and destroys each buffer once', () => {
    const h = harness(512);
    class CountingSnapshot extends RelativeToEyeSnapshot {
      cameraCopies = 0;
      projectionCopies = 0;
      override getCameraWorld() { this.cameraCopies++; return super.getCameraWorld(); }
      override getViewProjection() { this.projectionCopies++; return super.getViewProjection(); }
    }
    const snapshot = new CountingSnapshot(1, [0, 0, 0], MathUtils.identity());
    const small = [draw(1, [1, 2, 3])];
    const large = Array.from({ length: 2048 }, (_, i) => draw(i + 1, [i, i / 7, -i]));
    for (const draws of [small, large, large, small]) {
      const before = h.writes.length;
      assert.equal(h.encode(draws, snapshot), draws.length);
      assert.equal(h.writes.length, before + 1);
      assert.equal(snapshot.cameraCopies, before + 1);
      assert.equal(snapshot.projectionCopies, before + 1);
      assert.equal(h.writes[before]!.bytes.length, (draws.length - 1) * 512 + 256);
      assert.equal(h.writes[before]!.buffer, h.buffers.at(-1));
      assert.equal(h.bindings.at(-1)!.buffer, h.buffers.at(-1));
    }
    assert.equal(h.groups.size, 2);
    assert.equal(h.buffers.length, 2);
    assert.equal(h.destroyed.length, 1);
    assert.equal(h.destroyed[0], h.buffers[0]);
    assert.notEqual(h.writes[0]!.source, h.writes[1]!.source);
    assert.equal(h.writes[1]!.source, h.writes[2]!.source);
    assert.equal(h.writes[2]!.source, h.writes[3]!.source);
    assert.ok(h.bindings.every(b => b.offsets === h.bindings[0]!.offsets));
    h.lane.destroy();
    h.lane.destroy();
    assert.equal(h.destroyed.length, 2);
    assert.equal(h.destroyed[1], h.buffers[1]);
  });

  it('caps growth slack at the device limit and keeps the last valid allocation on overflow', () => {
    const h = harness(512, 768);
    const batch = draw(1, [1, 2, 3]);
    assert.equal(h.encode([batch, batch]), 2);
    assert.equal(h.buffers[0]!.size, 768);
    assert.throws(() => h.encode([batch, batch, batch]), /buffer limit/);
    assert.equal(h.destroyed.length, 0);
    assert.equal(h.encode([batch]), 1);
    assert.equal(h.buffers.length, 1);
    h.lane.destroy();
  });
});
