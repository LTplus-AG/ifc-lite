/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RenderPipeline } from './pipeline.js';
import type { WebGPUDevice } from './device.js';
import { ENVIRONMENT_UNIFORM_SIZE } from './environment.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};

interface MockTexture {
  label?: string;
  width: number;
  height: number;
  format: GPUTextureFormat;
  sampleCount: number;
  destroyed: number;
  createView(desc?: GPUTextureViewDescriptor): { texture: MockTexture; aspect?: string };
  destroy(): void;
}

interface MockBuffer {
  label?: string;
  size: number;
  destroyed: number;
  destroy(): void;
}

function createPipelineHarness(limitsOverride: Record<string, number> = {}) {
  const textures: MockTexture[] = [];
  const buffers: MockBuffer[] = [];
  const bindGroups: { label?: string; entries: GPUBindGroupEntry[] }[] = [];
  const writes: { buffer: unknown; offset: number; byteLength: number }[] = [];

  const gpu = {
    limits: {
      maxTextureDimension2D: 8192,
      maxBufferSize: 268435456,
      maxStorageBufferBindingSize: 134217728,
      ...limitsOverride,
    },
    queue: {
      writeBuffer(buffer: unknown, offset: number, data: ArrayBuffer | ArrayBufferView) {
        writes.push({ buffer, offset, byteLength: data.byteLength });
      },
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: (desc: GPUSamplerDescriptor) => ({ label: desc.label }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: () => Promise.resolve({ getBindGroupLayout: () => ({}) }),
    createBindGroup(desc: GPUBindGroupDescriptor) {
      const entries = [...desc.entries];
      bindGroups.push({ label: desc.label, entries });
      return { label: desc.label, entries };
    },
    createBuffer(desc: GPUBufferDescriptor): MockBuffer {
      const buf: MockBuffer = {
        label: desc.label,
        size: desc.size,
        destroyed: 0,
        destroy() { this.destroyed++; },
      };
      buffers.push(buf);
      return buf;
    },
    createTexture(desc: GPUTextureDescriptor): MockTexture {
      const size = desc.size as { width: number; height: number };
      const tex: MockTexture = {
        label: desc.label,
        width: size.width,
        height: size.height,
        format: desc.format,
        sampleCount: desc.sampleCount ?? 1,
        destroyed: 0,
        createView(viewDesc?: GPUTextureViewDescriptor) {
          return { texture: tex, aspect: viewDesc?.aspect };
        },
        destroy() { this.destroyed++; },
      };
      textures.push(tex);
      return tex;
    },
  } as unknown as GPUDevice;

  const webgpuDevice = {
    getDevice: () => gpu,
    getFormat: () => 'bgra8unorm' as GPUTextureFormat,
  } as unknown as WebGPUDevice;

  return { webgpuDevice, textures, buffers, bindGroups, writes };
}

describe('RenderPipeline attachments and environment resources', () => {
  it('resolves maxSampleCount across absent, 1x, and >4x device limits', () => {
    const single = createPipelineHarness({ maxSampleCount: 1 });
    const p1 = new RenderPipeline(single.webgpuDevice, 32, 32);
    assert.equal(p1.getSampleCount(), 1);
    assert.equal(p1.getMultisampleTextureView(), null);
    p1.destroy();

    const capped = createPipelineHarness({ maxSampleCount: 8 });
    const p8 = new RenderPipeline(capped.webgpuDevice, 32, 32);
    assert.equal(p8.getSampleCount(), 4);
    assert.ok(p8.getMultisampleTextureView() !== null);
    p8.destroy();

    const fallback = createPipelineHarness();
    const pf = new RenderPipeline(fallback.webgpuDevice, 32, 32);
    assert.equal(pf.getSampleCount(), 4);
    assert.ok(pf.getMultisampleTextureView() !== null);
    pf.destroy();
  });

  it('tracks needsResize, clamps resize to maxTextureDimension2D, and destroys prior attachments cleanly', () => {
    const h = createPipelineHarness({ maxSampleCount: 4, maxTextureDimension2D: 2048 });
    const pipeline = new RenderPipeline(h.webgpuDevice, 64, 48);

    assert.equal(pipeline.needsResize(64, 48), false);
    assert.equal(pipeline.needsResize(128, 96), true);

    const initialTargets = pipeline.renderTargets().slice(0, 3) as unknown as MockTexture[];
    assert.equal(initialTargets.length, 3);
    for (const tex of initialTargets) assert.equal(tex.destroyed, 0);

    // Non-positive dimensions are ignored without recreating textures.
    const countBeforeInvalid = h.textures.length;
    pipeline.resize(0, 100);
    pipeline.resize(100, -5);
    assert.equal(h.textures.length, countBeforeInvalid);

    pipeline.resize(4096, 1024);
    for (const tex of initialTargets) {
      assert.equal(tex.destroyed, 1, 'prior attachment texture must be destroyed on resize');
    }
    const resizedTargets = pipeline.renderTargets().slice(0, 3) as unknown as MockTexture[];
    assert.equal(resizedTargets[0]!.width, 2048);
    assert.equal(resizedTargets[0]!.height, 1024);
    assert.equal(pipeline.needsResize(2048, 1024), false);

    // destroy() is idempotent and releases textures and environment buffers once.
    const envBuffer = h.buffers.find((b) => b.label === 'environment-uniforms')!;
    const shadowBuffer = h.buffers.find((b) => b.label === 'shadow-uniforms')!;
    const emptyColorTable = h.buffers.find((b) => b.label === 'entity-color-table-empty')!;
    const dummyShadow = h.textures.find((t) => t.label === 'shadow-dummy-depth')!;
    pipeline.destroy();
    pipeline.destroy();
    for (const tex of resizedTargets) assert.equal(tex.destroyed, 1);
    assert.equal(envBuffer.destroyed, 1);
    assert.equal(shadowBuffer.destroyed, 1);
    assert.equal(emptyColorTable.destroyed, 1);
    assert.equal(dummyShadow.destroyed, 1);
    assert.equal(pipeline.getMultisampleTextureView(), null);
  });

  it('rebuilds group(1) bind group only when shadow view or entity colour table changes and writes uniforms', () => {
    const h = createPipelineHarness({ maxSampleCount: 4 });
    const pipeline = new RenderPipeline(h.webgpuDevice, 16, 16);

    const envBgCount = () => h.bindGroups.filter((bg) => bg.label === 'environment-bg').length;
    assert.equal(envBgCount(), 1);
    const initialBg = pipeline.getEnvironmentBindGroup();

    const customShadowView = { custom: 'shadow' } as unknown as GPUTextureView;
    pipeline.setShadowDepthView(customShadowView);
    assert.equal(envBgCount(), 2);
    const afterShadowBg = pipeline.getEnvironmentBindGroup();
    assert.notStrictEqual(afterShadowBg, initialBg);
    assert.strictEqual(h.bindGroups.at(-1)!.entries[1]!.resource, customShadowView);

    // Repeating the same shadow view or clearing when already at dummy is a no-op.
    pipeline.setShadowDepthView(customShadowView);
    assert.equal(envBgCount(), 2);
    pipeline.setShadowDepthView(null);
    assert.equal(envBgCount(), 3);
    pipeline.setShadowDepthView(null);
    assert.equal(envBgCount(), 3);

    const colorTable = { custom: 'color-table' } as unknown as GPUBuffer;
    pipeline.setEntityColorTableBuffer(colorTable);
    assert.equal(envBgCount(), 4);
    assert.deepStrictEqual(h.bindGroups.at(-1)!.entries[5]!.resource, { buffer: colorTable });
    pipeline.setEntityColorTableBuffer(colorTable);
    assert.equal(envBgCount(), 4);
    pipeline.setEntityColorTableBuffer(null);
    assert.equal(envBgCount(), 5);

    const writesBefore = h.writes.length;
    pipeline.updateEnvironment({ sunIntensity: 1.5 });
    pipeline.updateShadowUniform(new Float32Array(24));
    assert.equal(h.writes[writesBefore]!.byteLength, ENVIRONMENT_UNIFORM_SIZE);
    assert.equal(h.writes[writesBefore + 1]!.byteLength, 96);

    pipeline.destroy();
  });
});
