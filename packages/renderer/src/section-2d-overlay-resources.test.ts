/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CAP_CLIP_BYTES, CAP_CLIP_FLOATS } from './extra-clip-planes.js';
import { Section2DOverlayRenderer } from './section-2d-overlay.js';
import {
  SECTION_2D_MAX_EXTRA_CAPS,
  SECTION_2D_UNIFORM_BYTES,
  SECTION_2D_UNIFORM_SLOT_COUNT,
} from './shaders/section-2d-overlay.wgsl.js';

(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64,
};

interface MockBuffer {
  id: number;
  size: number;
  usage: number;
  destroyCount: number;
  destroy(): void;
}

interface MockBindGroup {
  id: number;
  buffer: MockBuffer;
  offset: number;
  size: number;
}

interface MockWrite {
  buffer: MockBuffer;
  offset: number;
  data: Float32Array;
}

interface MockDrawPass {
  pipelines: Array<{ index: number; descriptor: GPURenderPipelineDescriptor }>;
  groupOneOffsets: number[];
}

const TWO_SEGMENTS = new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
const WORLD_CLIP_SLOT = 1 + SECTION_2D_MAX_EXTRA_CAPS;
const EYE_CLIP_SLOT = WORLD_CLIP_SLOT + 1;

function makeMockGpu(minUniformAlign = 256) {
  let nextBufferId = 1;
  let nextBindGroupId = 1;
  const buffers: MockBuffer[] = [];
  const live = new Set<MockBuffer>();
  const bindGroups: MockBindGroup[] = [];
  const pipelineDescriptors: GPURenderPipelineDescriptor[] = [];
  const pipelines: Array<{ index: number; descriptor: GPURenderPipelineDescriptor }> = [];
  const writes: MockWrite[] = [];

  const device = {
    limits: {
      minUniformBufferOffsetAlignment: minUniformAlign,
      maxBufferSize: 256 * 1024 * 1024,
    },
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: (desc: { code: string }) => ({ code: desc.code }) as unknown as GPUShaderModule,
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
      const entry = { index: pipelines.length, descriptor: desc };
      pipelineDescriptors.push(desc);
      pipelines.push(entry);
      return entry as unknown as GPURenderPipeline;
    },
    createBindGroup: (desc: GPUBindGroupDescriptor) => {
      const resource = (desc.entries as GPUBindGroupEntry[])[0].resource as GPUBufferBinding;
      const bg: MockBindGroup = {
        id: nextBindGroupId++,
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
        destroyCount: 0,
        destroy() {
          this.destroyCount++;
          live.delete(this);
        },
      };
      buffers.push(buf);
      live.add(buf);
      return buf as unknown as GPUBuffer;
    },
    queue: {
      writeBuffer: (buffer: GPUBuffer, offset: number, data: ArrayBufferView) => {
        writes.push({
          buffer: buffer as unknown as MockBuffer,
          offset,
          data: new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        });
      },
    },
  } as unknown as GPUDevice;

  function makePass(): { pass: GPURenderPassEncoder; record: MockDrawPass } {
    const record: MockDrawPass = { pipelines: [], groupOneOffsets: [] };
    const pass = {
      setPipeline: (p: GPURenderPipeline) => {
        record.pipelines.push(p as unknown as { index: number; descriptor: GPURenderPipelineDescriptor });
      },
      setBindGroup: (index: number, _bg: GPUBindGroup, offsets?: number[]) => {
        if (index === 1 && offsets && offsets.length > 0) record.groupOneOffsets.push(offsets[0]);
      },
      setVertexBuffer: () => {},
      draw: () => {},
    } as unknown as GPURenderPassEncoder;
    return { pass, record };
  }

  return { device, buffers, live, bindGroups, pipelineDescriptors, pipelines, writes, makePass };
}

describe('Section2DOverlayRenderer GPU resource helpers (#13378)', () => {
  it('stays lazy until first upload and respects non-256 uniform alignment on buffers and clip dynamic offsets', () => {
    const gpu = makeMockGpu(512);
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    // Clearing a channel before first use must not initialize pipelines or uniform buffers.
    renderer.setLineOverlay('annotation', null);
    assert.equal(gpu.buffers.length, 0);
    assert.equal(gpu.pipelines.length, 0);
    assert.equal(gpu.bindGroups.length, 0);

    renderer.setLineOverlay('annotation', TWO_SEGMENTS);
    renderer.setLineOverlay('dxf', { origin: [5_000_000, 0, 0], localVertices: TWO_SEGMENTS });

    assert.equal(gpu.pipelines.length, 4, 'initial epoch builds fill, fillDepth, line, and capLine pipelines');
    assert.equal(gpu.bindGroups.length, 2, 'group 0 uniform and group 1 clip bind groups');

    const uniformBuf = gpu.bindGroups[0].buffer;
    const clipBuf = gpu.bindGroups[1].buffer;
    assert.equal(gpu.bindGroups[0].size, SECTION_2D_UNIFORM_BYTES);
    assert.equal(gpu.bindGroups[1].size, CAP_CLIP_BYTES);
    assert.equal(uniformBuf.size, 512 * SECTION_2D_UNIFORM_SLOT_COUNT);
    assert.equal(clipBuf.size, 512 * (EYE_CLIP_SLOT + 1));

    const clipPlanes = [{ normal: [0, 1, 0] as [number, number, number], distance: 3, flipped: false }];
    const { pass, record } = gpu.makePass();
    renderer.drawLineOverlay(pass, new Float32Array(16), 'annotation', undefined, undefined, clipPlanes);
    renderer.drawLineOverlay(pass, new Float32Array(16), 'dxf', new Float32Array(16), [5_000_000, 0, 0], clipPlanes);

    assert.deepEqual(record.groupOneOffsets, [
      WORLD_CLIP_SLOT * 512,
      EYE_CLIP_SLOT * 512,
    ]);
  });

  it('creates the depth-always centreline pipeline lazily and reuses it on later draws', () => {
    const gpu = makeMockGpu(256);
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    renderer.setLineOverlay('annotation', TWO_SEGMENTS);
    const firstPass = gpu.makePass();
    renderer.drawLineOverlay(firstPass.pass, new Float32Array(16), 'annotation');
    assert.equal(gpu.pipelines.length, 4);
    assert.equal(firstPass.record.pipelines[0].descriptor.depthStencil?.depthCompare, 'greater-equal');

    renderer.setLineOverlay('centreline', TWO_SEGMENTS);
    const secondPass = gpu.makePass();
    renderer.drawLineOverlay(secondPass.pass, new Float32Array(16), 'centreline');
    assert.equal(gpu.pipelines.length, 5, 'first centreline draw appends a fifth pipeline');
    assert.equal(secondPass.record.pipelines[0].index, 4);
    assert.equal(secondPass.record.pipelines[0].descriptor.depthStencil?.depthCompare, 'always');

    const thirdPass = gpu.makePass();
    renderer.drawLineOverlay(thirdPass.pass, new Float32Array(16), 'centreline');
    assert.equal(gpu.pipelines.length, 5, 'subsequent centreline draws reuse the cached pipeline');
    assert.equal(thirdPass.record.pipelines[0].index, 4);
  });

  it('writes only the world clip slot without camera and writes both world and eye slots with camera', () => {
    const gpu = makeMockGpu(256);
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);
    renderer.setLineOverlay('annotation', TWO_SEGMENTS);

    const clipBuf = gpu.bindGroups[1].buffer;
    const worldOffset = WORLD_CLIP_SLOT * 256;
    const eyeOffset = EYE_CLIP_SLOT * 256;
    const clipPlanes = [{ normal: [0, 1, 0] as [number, number, number], distance: 3, flipped: false }];

    gpu.writes.length = 0;
    const worldOnlyPass = gpu.makePass();
    renderer.drawLineOverlay(worldOnlyPass.pass, new Float32Array(16), 'annotation', undefined, undefined, clipPlanes);
    const worldOnlyWrites = gpu.writes.filter((w) => w.buffer === clipBuf);
    assert.equal(worldOnlyWrites.length, 1);
    assert.equal(worldOnlyWrites[0].offset, worldOffset);

    gpu.writes.length = 0;
    const dualPass = gpu.makePass();
    renderer.drawLineOverlay(dualPass.pass, new Float32Array(16), 'annotation', new Float32Array(16), [10, 20, 30], clipPlanes);
    const dualWrites = gpu.writes.filter((w) => w.buffer === clipBuf);
    assert.equal(dualWrites.length, 2);
    assert.equal(dualWrites[0].offset, worldOffset);
    assert.equal(dualWrites[1].offset, eyeOffset);
    assert.equal(dualWrites[0].data.length, CAP_CLIP_FLOATS);
    assert.equal(dualWrites[1].data.length, CAP_CLIP_FLOATS);
    assert.equal(dualWrites[0].data[7], 3);
    assert.equal(dualWrites[1].data[7], -17);
  });

  it('destroys GPU buffers once on repeated dispose() and rebuilds cleanly on the next upload/draw epoch', () => {
    const gpu = makeMockGpu(256);
    const renderer = new Section2DOverlayRenderer(gpu.device, 'bgra8unorm' as GPUTextureFormat, 4);

    renderer.setLineOverlay('annotation', TWO_SEGMENTS);
    renderer.setLineOverlay('centreline', TWO_SEGMENTS);
    renderer.uploadClashBoxLines3D(TWO_SEGMENTS);
    renderer.drawLineOverlay(gpu.makePass().pass, new Float32Array(16), 'annotation');
    renderer.drawLineOverlay(gpu.makePass().pass, new Float32Array(16), 'centreline');
    renderer.drawClashBoxLines3D(gpu.makePass().pass, new Float32Array(16));

    const firstEpochUniform = gpu.bindGroups[0].buffer;
    const firstEpochClip = gpu.bindGroups[1].buffer;
    assert.ok(gpu.live.size >= 4);

    renderer.dispose();
    assert.equal(gpu.live.size, 0);
    for (const buf of gpu.buffers) assert.equal(buf.destroyCount, 1);

    // Second dispose must be idempotent rather than double-destroying buffers.
    renderer.dispose();
    for (const buf of gpu.buffers) assert.equal(buf.destroyCount, 1);

    // Reusing the disposed renderer rebuilds fresh GPU buffers and pipelines.
    renderer.setLineOverlay('annotation', TWO_SEGMENTS);
    renderer.setLineOverlay('centreline', TWO_SEGMENTS);
    const passAfterRebuild = gpu.makePass();
    renderer.drawLineOverlay(passAfterRebuild.pass, new Float32Array(16), 'centreline');

    const secondEpochUniform = gpu.bindGroups[2].buffer;
    const secondEpochClip = gpu.bindGroups[3].buffer;
    assert.notEqual(secondEpochUniform, firstEpochUniform);
    assert.notEqual(secondEpochClip, firstEpochClip);
    assert.equal(gpu.pipelines.length, 10, 'fresh epoch recreates base pipelines and lazy centreline pipeline');

    renderer.dispose();
    assert.equal(gpu.live.size, 0);
  });
});
