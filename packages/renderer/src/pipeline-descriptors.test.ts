/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RenderPipeline } from './pipeline.js';
import type { WebGPUDevice } from './device.js';
import { loadRasterRuntime } from './raster-runtime.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};

/**
 * A mock device that remembers the descriptor behind every pipeline it
 * creates, so each public getter can be traced back to the state it was
 * built from.
 */
function descriptorHarness(colorFormat: GPUTextureFormat, maxSampleCount: number) {
  const built = new Map<object, GPURenderPipelineDescriptor>();
  const shaderCode = new Map<object, string>();
  const stub = (descriptor: GPURenderPipelineDescriptor) => {
    const pipeline = { getBindGroupLayout: () => ({}) };
    built.set(pipeline, descriptor);
    return pipeline;
  };
  const gpu = {
    limits: { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728, maxSampleCount },
    queue: { writeBuffer() {} },
    pushErrorScope() {},
    popErrorScope: () => Promise.resolve(null),
    createShaderModule: (desc: GPUShaderModuleDescriptor) => {
      const module = { code: desc.code };
      shaderCode.set(module, desc.code);
      return module;
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({ size: desc.size, destroy() {} }),
    createTexture: (desc: GPUTextureDescriptor) => ({ format: desc.format, createView: () => ({}), destroy() {} }),
    createRenderPipeline: stub,
    createRenderPipelineAsync: (descriptor: GPURenderPipelineDescriptor) => Promise.resolve(stub(descriptor)),
  };
  const device: Pick<WebGPUDevice, 'getDevice' | 'getFormat'> = {
    getDevice: () => gpu as unknown as GPUDevice,
    getFormat: () => colorFormat,
  };
  const codeOf = (module: GPUShaderModule | undefined) => (module ? shaderCode.get(module) : undefined);
  const descriptorOf = (pipeline: GPURenderPipeline | null): GPURenderPipelineDescriptor => {
    assert.ok(pipeline, 'pipeline was built');
    const descriptor = built.get(pipeline);
    assert.ok(descriptor, 'pipeline came from createRenderPipeline');
    return descriptor;
  };
  return { device: device as WebGPUDevice, descriptorOf, codeOf };
}

const targetFormats = (d: GPURenderPipelineDescriptor) => Array.from(d.fragment?.targets ?? []).map((t) => t?.format);
const vertexStrides = (d: GPURenderPipelineDescriptor) => Array.from(d.vertex.buffers ?? []).map((b) => b?.arrayStride);

const SCENARIOS = [
  { colorFormat: 'bgra8unorm', sampleCount: 4 },
  { colorFormat: 'rgba16float', sampleCount: 1 },
] as const;

describe('RenderPipeline scene raster descriptors', () => {
  for (const { colorFormat, sampleCount } of SCENARIOS) {
    it(`builds each getter's pipeline against the ${colorFormat} / ${sampleCount}x targets`, async () => {
      await loadRasterRuntime(); // the HDR colour format needs its runtime first
      const h = descriptorHarness(colorFormat, sampleCount);
      const p = new RenderPipeline(h.device, 32, 32);
      const depthFormat = p.getStreamBase().depthFormat;

      const opaque = h.descriptorOf(p.getPipeline());
      const selection = h.descriptorOf(p.getSelectionPipeline());
      const transparent = h.descriptorOf(p.getTransparentPipeline());
      const overlay = h.descriptorOf(p.getOverlayPipeline());
      const instanced = h.descriptorOf(p.getInstancedPipeline());
      const instancedTransparent = h.descriptorOf(p.getInstancedTransparentPipeline());
      const textured = h.descriptorOf(p.getTexturedPipeline());
      const texturedSelection = h.descriptorOf(p.getTexturedSelectionPipeline());
      const all = { opaque, selection, transparent, overlay, instanced, instancedTransparent, textured, texturedSelection };

      for (const [name, d] of Object.entries(all)) {
        assert.equal(d.multisample?.count, sampleCount, `${name} MSAA count`);
        assert.equal(d.depthStencil?.format, depthFormat, `${name} depth format`);
        assert.equal(targetFormats(d)[0], colorFormat, `${name} colour target`);
        assert.equal(targetFormats(d)[1], 'rgba8unorm', `${name} object-id target`);
        assert.equal(d.primitive?.cullMode, 'none', `${name} cull mode`);
      }
      assert.equal(p.getStreamBase().descriptor, opaque);

      assert.deepEqual(
        Object.fromEntries(Object.entries(all).map(([name, d]) => [name, [d.depthStencil?.depthWriteEnabled, d.depthStencil?.depthCompare]])),
        {
          opaque: [true, 'greater'],
          selection: [false, 'greater-equal'],
          transparent: [false, 'greater'],
          overlay: [false, 'equal'],
          instanced: [true, 'greater'],
          instancedTransparent: [false, 'greater'],
          textured: [true, 'greater'],
          texturedSelection: [false, 'greater-equal'],
        },
      );
      assert.equal(selection.depthStencil?.depthBias, 0);
      assert.equal(selection.depthStencil?.depthBiasSlopeScale, 0);

      assert.deepEqual(
        Object.fromEntries(Object.entries(all).map(([name, d]) => [name, d.vertex.entryPoint])),
        {
          opaque: 'vs_main', selection: 'vs_main', transparent: 'vs_main', overlay: 'vs_main',
          instanced: 'vs_instanced', instancedTransparent: 'vs_instanced', textured: 'vs_main', texturedSelection: 'vs_main',
        },
      );
      assert.deepEqual(vertexStrides(opaque), [28]);
      assert.equal(instanced.vertex, instancedTransparent.vertex);
      assert.equal(vertexStrides(instanced)[0], 28);
      assert.ok(Array.from(instanced.vertex.buffers ?? []).some((b) => b?.stepMode === 'instance'), 'per-instance buffer');
      assert.deepEqual(vertexStrides(textured), [36]);
      const uv = Array.from(textured.vertex.buffers ?? [])[0]?.attributes.find((a) => a.shaderLocation === 12);
      assert.deepEqual(uv, { shaderLocation: 12, offset: 28, format: 'float32x2' });
      assert.equal(textured.label, 'textured-pipeline');

      // The transparent passes blend straight alpha; the opaque ones do not blend.
      const straightAlpha = {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      };
      for (const d of [transparent, instancedTransparent, overlay]) {
        assert.deepEqual(Array.from(d.fragment?.targets ?? [])[0]?.blend, straightAlpha);
      }
      for (const d of [opaque, selection, instanced, textured, texturedSelection]) {
        assert.equal(Array.from(d.fragment?.targets ?? [])[0]?.blend, undefined);
      }

      // The quantized variants swap only the vertex stage of their f32 base;
      // the X-Ray ghosts are the transparent pass with their own fragment shader.
      assert.equal(await p.ensureQuantizedPipelines(), true);
      const noop = () => {};
      p.getBatchSelectionPipeline(true, noop);
      p.getGhostPipeline(false, noop);
      p.getGhostPipeline(true, noop);
      await new Promise((resolve) => setImmediate(resolve));
      const quantized = {
        opaque: [h.descriptorOf(p.getQuantizedPipelineVariant('opaque')), opaque],
        transparent: [h.descriptorOf(p.getQuantizedPipelineVariant('transparent')), transparent],
        selection: [h.descriptorOf(p.getBatchSelectionPipeline(true)), selection],
      } as const;
      for (const [name, [variant, base]] of Object.entries(quantized)) {
        assert.equal(variant.vertex.entryPoint, 'vs_main_quantized', name);
        assert.deepEqual(vertexStrides(variant), [12], name);
        assert.deepEqual({ ...variant, vertex: base.vertex }, base, name);
      }
      for (const [ghost, vertex] of [
        [h.descriptorOf(p.getGhostPipeline(false, noop)), transparent.vertex],
        [h.descriptorOf(p.getGhostPipeline(true, noop)), quantized.transparent[0].vertex],
      ] as const) {
        assert.deepEqual({ ...ghost, fragment: { ...ghost.fragment, module: transparent.fragment?.module } }, { ...transparent, vertex });
        assert.notEqual(h.codeOf(ghost.fragment?.module), h.codeOf(transparent.fragment?.module));
      }
      p.destroy();
    });
  }
});
