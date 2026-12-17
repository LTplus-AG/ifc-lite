/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Renderer } from './renderer.js';
import { MESH_UNIFORM_BYTES, MESH_UNIFORM_OFFSET } from './mesh-rte-uniforms.js';
import type { Mesh, RenderOptions } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};
(globalThis as Record<string, unknown>).GPUShaderStage ??= {
  VERTEX: 1, FRAGMENT: 2, COMPUTE: 4,
};

interface TestHarness {
  renderer: Renderer;
  passes: string[];
  commands: Array<{ op: string; index?: number; group?: unknown; pipeline?: unknown }>;
  destroyedTextures: string[];
  shadowViews: Array<GPUTextureView | null>;
  shadowUniformWrites: number[];
  writes: Array<{ buffer: unknown; u32: Uint32Array }>;
  draws: Array<{ indexCount: number; bindGroups: Map<number, unknown> }>;
  envBindGroup: GPUBindGroup;
  setThrowOnShadowPass(shouldThrow: boolean): void;
  setEnsureQuantizedPipelines(fn: () => Promise<boolean>): void;
  render(options?: RenderOptions): boolean;
}

function createHarness(): TestHarness {
  const passes: string[] = [];
  const commands: Array<{ op: string; index?: number; group?: unknown; pipeline?: unknown }> = [];
  const destroyedTextures: string[] = [];
  const shadowViews: Array<GPUTextureView | null> = [];
  const shadowUniformWrites: number[] = [];
  const writes: Array<{ buffer: unknown; u32: Uint32Array }> = [];
  const draws: Array<{ indexCount: number; bindGroups: Map<number, unknown> }> = [];
  let throwOnShadowPass = false;
  let ensureQuantizedPipelinesFn = () => Promise.resolve(false);

  const envBindGroup = { label: 'env-bg' } as unknown as GPUBindGroup;
  const mainPipelineObj = { label: 'main-pipeline' } as unknown as GPURenderPipeline;
  const skyPipelineObj = { label: 'sky-pipeline' } as unknown as GPURenderPipeline;

  let activeGroups = new Map<number, unknown>();
  const passProxy = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      if (prop === 'setPipeline') {
        return (pipeline: unknown) => {
          commands.push({ op: 'setPipeline', pipeline });
        };
      }
      if (prop === 'setBindGroup') {
        return (index: number, group: unknown) => {
          activeGroups.set(index, group);
          commands.push({ op: 'setBindGroup', index, group });
        };
      }
      if (prop === 'draw') {
        return () => {
          commands.push({ op: 'draw' });
        };
      }
      if (prop === 'drawIndexed') {
        return (indexCount: number) => {
          draws.push({ indexCount, bindGroups: new Map(activeGroups) });
          commands.push({ op: 'drawIndexed' });
        };
      }
      if (prop === 'end') {
        return () => {
          commands.push({ op: 'end' });
        };
      }
      return () => undefined;
    },
  });

  const encoderProxy = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      if (prop === 'beginRenderPass') {
        return (descriptor: GPURenderPassDescriptor) => {
          if (throwOnShadowPass && descriptor.label === 'shadow-depth-pass') {
            throw new Error('synthetic shadow pass encode failure');
          }
          passes.push(descriptor.label ?? '');
          activeGroups = new Map();
          return passProxy;
        };
      }
      if (prop === 'finish') return () => ({});
      return () => undefined;
    },
  });

  const queue = {
    writeBuffer(buffer: unknown, _offset: number, data: ArrayBufferView | ArrayBuffer) {
      const copy = ArrayBuffer.isView(data)
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : data.slice(0);
      writes.push({ buffer, u32: new Uint32Array(copy) });
    },
    writeTexture() {},
    copyExternalImageToTexture() {},
    submit() {},
    onSubmittedWorkDone() { return Promise.resolve(); },
  };

  const gpuDevice = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      switch (prop) {
        case 'lost': return new Promise(() => undefined);
        case 'limits': return { maxSampleCount: 4, maxTextureDimension2D: 4096, maxBufferSize: 64 * 1024 * 1024, maxStorageBufferBindingSize: 32 * 1024 * 1024, minUniformBufferOffsetAlignment: 256 };
        case 'queue': return queue;
        case 'pushErrorScope': return () => undefined;
        case 'popErrorScope': return () => Promise.resolve(null);
        case 'createCommandEncoder': return () => encoderProxy;
        case 'createBuffer': return (desc: { size: number }) => ({ size: desc.size, destroy() {} });
        case 'createBindGroupLayout': return () => ({});
        case 'createPipelineLayout': return () => ({});
        case 'createBindGroup': return (desc: GPUBindGroupDescriptor) => desc;
        case 'createSampler': return () => ({});
        case 'createShaderModule': return () => ({});
        case 'createRenderPipeline':
          return (desc: GPURenderPipelineDescriptor) => desc.label === 'sky-pipeline' ? skyPipelineObj : mainPipelineObj;
        case 'createRenderPipelineAsync':
          return () => Promise.resolve(mainPipelineObj);
        case 'createTexture':
          return (desc: { label?: string; size: { width: number; height: number } }) => ({
            width: desc.size.width,
            height: desc.size.height,
            createView: () => ({ label: `${desc.label ?? 'tex'}-view` } as unknown as GPUTextureView),
            destroy: () => { destroyedTextures.push(desc.label ?? ''); },
          });
        default: return () => undefined;
      }
    },
  });

  const canvas = {
    width: 128,
    height: 128,
    getBoundingClientRect: () => ({ width: 128, height: 128 }),
  } as unknown as HTMLCanvasElement;

  const renderer = new Renderer(canvas);
  const wdev = renderer['device'] as unknown as Record<string, unknown>;
  wdev['device'] = gpuDevice;
  wdev['context'] = {
    configure() {},
    getCurrentTexture: () => ({ createView: () => ({} as GPUTextureView) }),
  };
  wdev['canvas'] = canvas;
  wdev['contextConfigured'] = true;
  wdev['lastWidth'] = 128;
  wdev['lastHeight'] = 128;

  (renderer as unknown as Record<string, unknown>)['pipeline'] = {
    visibility: {
      begin: (encoder: GPUCommandEncoder, desc: GPURenderPassDescriptor) => encoder.beginRenderPass(desc),
      getBinding: () => null,
    },
    needsResize: () => false,
    getSampleCount: () => 1,
    getDepthFormat: () => 'depth24plus-stencil8' as GPUTextureFormat,
    getMultisampleTextureView: () => null,
    getDepthTextureView: () => ({} as GPUTextureView),
    getDepthOnlyTextureView: () => ({} as GPUTextureView),
    getObjectIdTextureView: () => ({} as GPUTextureView),
    getPipeline: () => mainPipelineObj,
    getTransparentPipeline: () => mainPipelineObj,
    opaquePipeline: () => mainPipelineObj,
    getBindGroup: () => ({} as GPUBindGroup),
    getBindGroupLayout: () => ({} as GPUBindGroupLayout),
    getEnvironmentBindGroup: () => envBindGroup,
    getUniformBufferSize: () => MESH_UNIFORM_BYTES,
    updateEnvironment() {},
    setEntityColorTableBuffer() {},
    updateShadowUniform: (buf: Float32Array) => { shadowUniformWrites.push(buf[17] ?? -1); },
    setShadowDepthView: (view: GPUTextureView | null) => { shadowViews.push(view); },
    ensureQuantizedPipelines: () => ensureQuantizedPipelinesFn(),
    destroy() {},
  };
  (renderer as unknown as Record<string, unknown>)['postPasses'] = {
    encode() {},
    destroy() {},
    renderTargets: () => [],
  };

  return {
    renderer,
    passes,
    commands,
    destroyedTextures,
    shadowViews,
    shadowUniformWrites,
    writes,
    draws,
    envBindGroup,
    setThrowOnShadowPass: (shouldThrow: boolean) => { throwOnShadowPass = shouldThrow; },
    setEnsureQuantizedPipelines: (fn: () => Promise<boolean>) => { ensureQuantizedPipelinesFn = fn; },
    render: (options: RenderOptions = {}) =>
      renderer.renderWithResult({ visualEnhancement: { enabled: false }, ...options }),
  };
}

describe('renderer frame environment passes and typed host adapters', () => {
  it('encodes sun shadow pass when enabled and releases ShadowPass depth texture on toggle-off and partial-allocation cleanup', () => {
    const h = createHarness();
    h.renderer.setModelBounds({ min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } });

    assert.equal(h.render({ sunShadows: { enabled: true } }), true);
    assert.ok(h.passes.includes('shadow-depth-pass'));
    assert.notEqual(h.renderer['shadowPass'], null);
    assert.equal(h.shadowUniformWrites.at(-1), 1);
    assert.notEqual(h.shadowViews.at(-1), null);

    h.passes.length = 0;
    const destroyedBefore = h.destroyedTextures.filter((l) => l === 'shadow-depth').length;
    assert.equal(h.render({ sunShadows: { enabled: false } }), true);
    assert.equal(h.passes.includes('shadow-depth-pass'), false);
    assert.equal(
      h.destroyedTextures.filter((l) => l === 'shadow-depth').length,
      destroyedBefore + 1,
      'toggle-off must destroy the allocated shadow depth texture',
    );
    assert.equal(h.renderer['shadowPass'], null, 'toggle-off must clear ShadowPass');
    assert.equal(h.shadowUniformWrites.at(-1), 0);
    assert.equal(h.shadowViews.at(-1), null);

    // Partial allocation cleanup (#3053): fail after ShadowPass allocates, then recover on toggle-off.
    h.setThrowOnShadowPass(true);
    assert.equal(h.render({ sunShadows: { enabled: true } }), false);
    h.setThrowOnShadowPass(false);
    assert.notEqual(h.renderer['shadowPass'], null, 'ShadowPass was stored before failing step');

    assert.equal(h.render({ sunShadows: { enabled: false } }), true);
    assert.equal(
      h.destroyedTextures.filter((l) => l === 'shadow-depth').length,
      destroyedBefore + 2,
      'partially initialized ShadowPass must be destroyed on toggle-off',
    );
    assert.equal(h.renderer['shadowPass'], null);
  });

  it('reuses the sky pipeline across disabled frames without drawing while off (#13378)', () => {
    const h = createHarness();
    const renderSky = (skyEnabled: boolean) => {
      h.commands.length = 0;
      assert.equal(h.render({ environment: { skyEnabled } }), true);
      return h.commands.filter(command => command.op === 'draw').length;
    };
    assert.equal(renderSky(false), 0);
    assert.equal(h.renderer['skyPass'], null);
    assert.equal(renderSky(true), 1);
    const pass = h.renderer['skyPass'];
    assert.ok(pass);
    assert.equal(renderSky(false), 0);
    assert.equal(renderSky(true), 1);
    assert.equal(h.renderer['skyPass'], pass);
  });

  it('draws sky pass lazily and rebinds environment group(1) afterwards', () => {
    const h = createHarness();
    assert.equal(h.renderer['skyPass'], null);

    assert.equal(h.render({ environment: { skyEnabled: true } }), true);
    assert.notEqual(h.renderer['skyPass'], null);

    const skyDrawIdx = h.commands.findIndex((c) => c.op === 'draw');
    const envBindIdx = h.commands.findIndex(
      (c, idx) => idx > skyDrawIdx && c.op === 'setBindGroup' && c.index === 1 && c.group === h.envBindGroup,
    );
    assert.ok(skyDrawIdx >= 0, 'sky pass must emit a non-indexed draw');
    assert.ok(envBindIdx > skyDrawIdx, 'environment bind group(1) must bind after sky draw');
  });

  it('packs per-mesh uniforms with entity anchor and skips meshes outside RTE eye envelope', () => {
    const h = createHarness();
    const inEnvUniform = { label: 'in-env-uniform' } as unknown as GPUBuffer;
    const outEnvUniform = { label: 'out-env-uniform' } as unknown as GPUBuffer;
    const inEnvBindGroup = { label: 'in-env-bg' } as unknown as GPUBindGroup;
    const outEnvBindGroup = { label: 'out-env-bg' } as unknown as GPUBindGroup;
    const identity = { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) };

    const makeMesh = (expressId: number, rteOrigin: [number, number, number], uniformBuffer: GPUBuffer, bindGroup: GPUBindGroup): Mesh => ({
      expressId,
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      indexCount: 3,
      uniformBuffer,
      bindGroup,
      transform: identity,
      rteOrigin,
      color: [0.8, 0.2, 0.2, 1],
    });

    h.renderer.addMesh(makeMesh(42, [1, 2, 3], inEnvUniform, inEnvBindGroup));
    h.renderer.addMesh(makeMesh(99, [1e8, 0, 0], outEnvUniform, outEnvBindGroup));

    assert.equal(h.render(), true);

    const inWrite = h.writes.find((w) => w.buffer === inEnvUniform);
    const outWrite = h.writes.find((w) => w.buffer === outEnvUniform);
    assert.ok(inWrite, 'in-envelope mesh uniform buffer must be written');
    assert.equal(inWrite.u32[MESH_UNIFORM_OFFSET.overrideParams], 42);
    assert.equal(outWrite, undefined, 'out-of-envelope mesh must be skipped before writeBuffer');
    assert.equal(h.draws.length, 1);
    assert.equal(h.draws[0]?.bindGroups.get(0), inEnvBindGroup);
  });

  it('keeps stable quantized WeakMap host identity and dynamic monkey-patched recovery hooks', async () => {
    const h = createHarness();
    const first = h.renderer.enableQuantizedBatches({ deferUntilFirstFrame: true });
    h.renderer.destroy();
    assert.equal(await first, false, 'destroy() must cancel and resolve deferred probe on the same _recoveryHost');

    const h2 = createHarness();
    let probeCalls = 0;
    let resolveProbe!: (ok: boolean) => void;
    h2.setEnsureQuantizedPipelines(() => {
      probeCalls++;
      return new Promise<boolean>((resolve) => { resolveProbe = resolve; });
    });
    const p1 = h2.renderer.enableQuantizedBatches();
    const p2 = h2.renderer.enableQuantizedBatches();
    assert.equal(probeCalls, 1, 'concurrent calls must deduplicate via stable _recoveryHost WeakMap key');
    resolveProbe(true);
    assert.equal(await p1, true);
    assert.equal(await p2, true);

    // Dynamic forwarding: monkey-patched teardown/initOnce/refreshPlacementBounds execute on recoverDevice().
    const r2 = createHarness().renderer;
    let teardownCalls = 0;
    let initOnceCalls = 0;
    let boundsCalls = 0;
    (r2 as unknown as Record<string, unknown>)['deviceLost'] = true;
    (r2 as unknown as Record<string, unknown>)['deviceLostGeneration'] = r2['initGeneration'];
    (r2['scene'] as unknown as Record<string, unknown>)['discardGpuResourcesForRecovery'] = () => {};
    (r2['scene'] as unknown as Record<string, unknown>)['restoreGpuResourcesAfterRecovery'] = () => {};
    (r2 as unknown as Record<string, unknown>)['teardown'] = () => {
      teardownCalls++;
      (r2 as unknown as Record<string, unknown>)['ready'] = false;
      (r2 as unknown as Record<string, unknown>)['pipeline'] = null;
    };
    (r2 as unknown as Record<string, unknown>)['initOnce'] = async () => {
      initOnceCalls++;
      (r2 as unknown as Record<string, unknown>)['pipeline'] = {};
      const dev = r2['device'] as unknown as Record<string, unknown>;
      dev['device'] = {};
      dev['context'] = {};
    };
    (r2 as unknown as Record<string, unknown>)['refreshPlacementBounds'] = () => { boundsCalls++; };

    const res = await r2.recoverDevice();
    assert.equal(res.ok, true);
    assert.equal(teardownCalls, 1);
    assert.equal(initOnceCalls, 1);
    assert.equal(boundsCalls, 1);
  });
});
