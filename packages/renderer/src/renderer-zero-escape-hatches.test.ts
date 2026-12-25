/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for `replayReleasedGeometry` typed host contracts (#13378).
 * Imports only public/pre-existing `origin/main` modules for revert-oracle validity.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { MESH_UNIFORM_BYTES } from './mesh-rte-uniforms.js';
import type { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUMapMode ??= { READ: 1, WRITE: 2 };
(globalThis as Record<string, unknown>).GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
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
    // A host-supplied adapter scene: not built by `new Scene()`, so it carries no replay state.
    const adapterScene = {} as ReturnType<Renderer['getScene']>;
    const noDevice = await replayReleasedGeometry(adapterRenderer(adapterScene, null, h.pipeline), meshBatches([triangleMesh(24)]));
    assert.deepEqual(noDevice, { status: 'unavailable', reason: 'no-device' });
    const noPipeline = await replayReleasedGeometry(adapterRenderer(adapterScene, h.device, null), meshBatches([triangleMesh(24)]));
    assert.deepEqual(noPipeline, { status: 'unavailable', reason: 'no-pipeline' });
  });
});

/** An adapter scene implementing just the streaming calls replay makes, with no replay state of its own. */
function streamingAdapter() {
  const calls: string[] = [];
  let ephemeral = false;
  const scene = {
    setEphemeralStreamingMode(on: boolean) { calls.push(`ephemeral:${on}`); ephemeral = on; },
    isEphemeralStreaming: () => ephemeral,
    finalizeStreamingAsync: async () => { calls.push('finalize'); ephemeral = false; },
    appendToBatches() { calls.push('append'); },
  } as Partial<ReturnType<Renderer['getScene']>> as ReturnType<Renderer['getScene']>;
  return { scene, calls };
}

function adapterRenderer(scene: ReturnType<Renderer['getScene']>, device: GPUDevice | null, pipeline: ReturnType<Renderer['getPipeline']>) {
  return { getScene: () => scene, getGPUDevice: () => device, getPipeline: () => pipeline, requestRender: () => { /* no-op */ } };
}

async function* meshBatches(...batches: readonly MeshData[][]): AsyncIterable<readonly MeshData[]> {
  for (const batch of batches) yield batch;
}

// Every row matches what `origin/main` (the former `as unknown as` cast) returns for the same call.
describe('replayReleasedGeometry keeps origin/main outcomes beyond the renderer\'s own Scene (#13378)', () => {
  it('replays into a transparent Proxy over a real Scene', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(30)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const proxied = new Proxy(h.renderer.getScene(), {});
    const result = await replayReleasedGeometry(adapterRenderer(proxied, h.device, h.pipeline), meshBatches([triangleMesh(31)]));
    assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
    assert.equal(h.scene.getBatchedMeshes().length, 1);
    assert.ok(h.scene.getEntityBoundingBox(31) !== null);
  });

  it('replays into a real Scene from a separately loaded copy of the renderer package', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(32)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    // A second, independently loaded module graph (host app + plugin bundling their own copy).
    const packageRoot = fileURLToPath(new URL('..', import.meta.url));
    const copyRoot = mkdtempSync(join(packageRoot, '.replay-copy-'));
    try {
      cpSync(fileURLToPath(new URL('.', import.meta.url)), join(copyRoot, 'src'), {
        recursive: true,
        filter: (source) => !source.endsWith('.test.ts'),
      });
      const copy: typeof import('./released-geometry-replay-lazy.js') = await import(
        pathToFileURL(join(copyRoot, 'src', 'released-geometry-replay-lazy.ts')).href
      );
      assert.notEqual(copy.replayReleasedGeometry, replayReleasedGeometry);
      const result = await copy.replayReleasedGeometry(adapterRenderer(h.renderer.getScene(), h.device, h.pipeline), meshBatches([triangleMesh(33)]));
      assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
      assert.equal(h.scene.getBatchedMeshes().length, 1);
      assert.ok(h.scene.getEntityBoundingBox(33) !== null);
    } finally {
      rmSync(copyRoot, { recursive: true, force: true });
    }
  });

  it('reports cancelled for an adapter scene when the signal is already aborted', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    const controller = new AbortController();
    controller.abort();
    const result = await replayReleasedGeometry(adapterRenderer(scene, h.device, h.pipeline), meshBatches([triangleMesh(34)]), { signal: controller.signal });
    assert.deepEqual(result, { status: 'cancelled', batches: 0, meshes: 0 });
    assert.deepEqual(calls, []);
  });

  it('reports superseded for an adapter scene when isCurrent() is false', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    const result = await replayReleasedGeometry(adapterRenderer(scene, h.device, h.pipeline), meshBatches([triangleMesh(35)]), { isCurrent: () => false });
    assert.deepEqual(result, { status: 'superseded', batches: 0, meshes: 0 });
    assert.deepEqual(calls, []);
  });

  it('completes an adapter scene replay with an empty iterable or only empty batches', async () => {
    const h = makeReplayHarness();
    const none = streamingAdapter();
    const empty = await replayReleasedGeometry(adapterRenderer(none.scene, h.device, h.pipeline), meshBatches());
    assert.deepEqual(empty, { status: 'complete', batches: 0, meshes: 0 });
    assert.deepEqual(none.calls, ['ephemeral:true', 'finalize']);

    const blank = streamingAdapter();
    const emptyBatch = await replayReleasedGeometry(adapterRenderer(blank.scene, h.device, h.pipeline), meshBatches([]));
    assert.deepEqual(emptyBatch, { status: 'complete', batches: 0, meshes: 0 });
    assert.deepEqual(blank.calls, ['ephemeral:true', 'finalize']);
  });

  it('replays into a real Scene seen without a replay epoch (epoch read on its own, as the cast read it)', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(37)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const withoutEpoch = new Proxy(real, {
      has: (target, key) => key !== 'replayEpoch' && Reflect.has(target, key),
      get: (target, key, receiver) => (key === 'replayEpoch' ? undefined : Reflect.get(target, key, receiver)),
    });
    const result = await replayReleasedGeometry(adapterRenderer(withoutEpoch, h.device, h.pipeline), meshBatches([triangleMesh(38)]));
    assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
    assert.ok(h.scene.getEntityBoundingBox(38) !== null);
  });

  it('reports superseded when an adapter scene\'s own numeric replayEpoch moves mid-replay', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    const epochHolder = Object.assign(scene, { replayEpoch: 0 });
    async function* moving(): AsyncIterable<readonly MeshData[]> {
      yield [];
      epochHolder.replayEpoch = 1;
      yield [triangleMesh(39)];
    }
    const result = await replayReleasedGeometry(adapterRenderer(epochHolder, h.device, h.pipeline), moving());
    assert.deepEqual(result, { status: 'superseded', batches: 0, meshes: 0 });
    assert.deepEqual(calls, ['ephemeral:true']);
  });

  it('compares a non-numeric adapter replayEpoch by identity, as the cast did', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    const epochHolder = Object.assign(scene, { replayEpoch: 'a' });
    async function* moving(): AsyncIterable<readonly MeshData[]> {
      yield [];
      epochHolder.replayEpoch = 'b';
      yield [triangleMesh(40)];
    }
    const result = await replayReleasedGeometry(adapterRenderer(epochHolder, h.device, h.pipeline), moving());
    assert.deepEqual(result, { status: 'superseded', batches: 0, meshes: 0 });
    assert.deepEqual(calls, ['ephemeral:true']);
  });

  it('fences a real Scene whose replayEpoch is readable but hidden from `in` when it clears mid-replay', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(41)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const hidden = new Proxy(real, { has: (target, key) => key !== 'replayEpoch' && Reflect.has(target, key) });
    async function* clearing(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(42)];
      h.scene.clear();
      yield [triangleMesh(43)];
    }
    const result = await replayReleasedGeometry(adapterRenderer(hidden, h.device, h.pipeline), clearing());
    assert.equal(result.status, 'superseded');
    assert.equal(h.scene.getBatchedMeshes().length, 0);
    assert.equal(h.scene.getEntityBoundingBox(42), null);
  });

  it('replays into a forwarding facade over a real Scene (get/set forward, empty proxy target)', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(44)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const facade = new Proxy({}, {
      get: (_target, key) => Reflect.get(real, key),
      set: (_target, key, value) => Reflect.set(real, key, value),
    }) as ReturnType<Renderer['getScene']>;
    const result = await replayReleasedGeometry(adapterRenderer(facade, h.device, h.pipeline), meshBatches([triangleMesh(45)]));
    assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
    assert.equal(h.scene.getBatchedMeshes().length, 1);
    assert.ok(h.scene.getEntityBoundingBox(45) !== null);
  });

  it('replays into a forwarding facade whose Proxy target is a function', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(50)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const facade = new Proxy(function facadeTarget() {}, {
      get: (_target, key) => Reflect.get(real, key),
      set: (_target, key, value) => Reflect.set(real, key, value),
    }) as unknown as ReturnType<Renderer['getScene']>;
    const result = await replayReleasedGeometry(adapterRenderer(facade, h.device, h.pipeline), meshBatches([triangleMesh(51)]));
    assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
    assert.equal(h.scene.getBatchedMeshes().length, 1);
    assert.ok(h.scene.getEntityBoundingBox(51) !== null);
  });

  it('reports cancelled before touching replay state, even when a replay-state getter throws', async () => {
    const h = makeReplayHarness();
    const real = h.renderer.getScene();
    const throwing = new Proxy(real, {
      get: (target, key, receiver) => {
        if (key === 'batchedMeshes') throw new Error('replay state read before the cancellation check');
        return Reflect.get(target, key, receiver);
      },
    });
    const controller = new AbortController();
    controller.abort();
    const result = await replayReleasedGeometry(adapterRenderer(throwing, h.device, h.pipeline), meshBatches([triangleMesh(46)]), { signal: controller.signal });
    assert.deepEqual(result, { status: 'cancelled', batches: 0, meshes: 0 });
  });

  it('reads and writes the scene\'s replay state exactly as the cast did: same accesses, same order, same count', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(47)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const watched = new Set(['streamingFragments', 'batchedMeshes', 'boundingBoxes', 'modelTranslations', 'replayEpoch']);
    const log: string[] = [];
    const logged = new Proxy(real, {
      get: (target, key, receiver) => { if (typeof key === 'string' && watched.has(key)) log.push(`get ${key}`); return Reflect.get(target, key, receiver); },
      set: (target, key, value, receiver) => { if (typeof key === 'string' && watched.has(key)) log.push(`set ${key}`); return Reflect.set(target, key, value, receiver); },
    });
    const result = await replayReleasedGeometry(adapterRenderer(logged, h.device, h.pipeline), meshBatches([triangleMesh(48)], [triangleMesh(49)]));
    assert.deepEqual(result, { status: 'complete', batches: 2, meshes: 2 });
    assert.deepEqual(log, REPLAY_ACCESS_LOG);
  });

  it('makes the cast\'s scene accesses for an adapter scene without replay state before its TypeError', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    const watched = new Set(['streamingFragments', 'batchedMeshes', 'boundingBoxes', 'modelTranslations', 'replayEpoch']);
    const log: string[] = [];
    const logged = new Proxy(scene, {
      get: (target, key, receiver) => { if (typeof key === 'string' && watched.has(key)) log.push(`get ${key}`); return Reflect.get(target, key, receiver); },
      set: (target, key, value, receiver) => { if (typeof key === 'string' && watched.has(key)) log.push(`set ${key}`); return Reflect.set(target, key, value, receiver); },
    });
    await assert.rejects(replayReleasedGeometry(adapterRenderer(logged, h.device, h.pipeline), meshBatches([triangleMesh(52)])), TypeError);
    assert.equal(calls.includes('append'), false);
    assert.deepEqual(log, ADAPTER_READ_LOG_ON_MAIN);
  });

  for (const [missing, local] of [
    ['boundingBoxes', () => ({ modelTranslations: { releasedEntities: new Map() } })],
    ['modelTranslations.releasedEntities', () => ({ boundingBoxes: new Map(), modelTranslations: {} })],
    ['an array streamingFragments (a Set instead)', () => ({ streamingFragments: new Set(), boundingBoxes: new Map(), modelTranslations: { releasedEntities: new Map() } })],
    ['an object streamingFragments (an iterable string instead)', () => ({ streamingFragments: '', boundingBoxes: new Map(), modelTranslations: { releasedEntities: new Map() } })],
  ] as const) {
    it(`completes a partial-state adapter over a real Scene that lacks ${missing}, as the cast did`, async () => {
      const h = makeReplayHarness();
      h.scene.appendToBatches([triangleMesh(180)], h.device, h.pipeline, false);
      h.scene.releaseGeometryData();
      h.scene.resetReleasedForRebuild();
      const real = h.renderer.getScene();
      // `boundingBoxes`, `modelTranslations` (and any other key of `own`) are served from a local object; everything else is the Scene's, methods bound to it.
      const own: Record<string, unknown> = local();
      const served = new Set(['boundingBoxes', 'modelTranslations', ...Object.keys(own)]);
      const partial = new Proxy(real, {
        get: (target, key) => {
          if (typeof key === 'string' && served.has(key)) return own[key];
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, key, value) => {
          if (typeof key === 'string' && served.has(key)) { own[key] = value; return true; }
          return Reflect.set(target, key, value);
        },
      });
      const result = await replayReleasedGeometry(adapterRenderer(partial, h.device, h.pipeline), meshBatches([triangleMesh(181)]));
      assert.deepEqual(result, { status: 'complete', batches: 1, meshes: 1 });
      assert.ok(h.scene.getEntityBoundingBox(181) !== null);
    });
  }

  it('rolls back a cancelled replay whose batchedMeshes is a list class (includes/filter, not an Array), as the cast did', async () => {
    const h = makeReplayHarness();
    h.scene.appendToBatches([triangleMesh(182)], h.device, h.pipeline, false);
    h.scene.releaseGeometryData();
    h.scene.resetReleasedForRebuild();
    const real = h.renderer.getScene();
    const calls: string[] = [];
    class FragmentList {
      includes(): boolean { calls.push('includes'); return false; }
      filter(): FragmentList { calls.push('filter'); return this; }
    }
    const own: Record<string, unknown> = { batchedMeshes: new FragmentList() };
    const partial = new Proxy(real, {
      get: (target, key) => {
        if (key === 'batchedMeshes') return own.batchedMeshes;
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (target, key, value) => {
        if (key === 'batchedMeshes') { own.batchedMeshes = value; return true; }
        return Reflect.set(target, key, value);
      },
    });
    const controller = new AbortController();
    async function* abortAfterFirst(): AsyncIterable<readonly MeshData[]> {
      yield [triangleMesh(183)];
      controller.abort();
      yield [triangleMesh(184)];
    }
    const result = await replayReleasedGeometry(adapterRenderer(partial, h.device, h.pipeline), abortAfterFirst(), { signal: controller.signal });
    assert.deepEqual(result, ROLLBACK_RESULT_ON_MAIN);
    assert.deepEqual(calls, ROLLBACK_CALLS_ON_MAIN);
  });

  it('reports unavailable for a primitive scene without a device, reading its epoch as plain JS does', async () => {
    const primitive = 0 as unknown as ReturnType<Renderer['getScene']>;
    const result = await replayReleasedGeometry(adapterRenderer(primitive, null, null), meshBatches([triangleMesh(185)]));
    assert.deepEqual(result, { status: 'unavailable', reason: 'no-device' });
  });

  it('still rejects with TypeError when an adapter scene receives a non-empty batch, without appending', async () => {
    const h = makeReplayHarness();
    const { scene, calls } = streamingAdapter();
    await assert.rejects(
      replayReleasedGeometry(adapterRenderer(scene, h.device, h.pipeline), meshBatches([triangleMesh(36)])),
      TypeError,
    );
    assert.equal(calls.includes('append'), false);
  });
});

/** The scene accesses for the two-batch replay above (including wave-confirmed GPU consolidation at finalize, #15080). */
const REPLAY_ACCESS_LOG: readonly string[] = [
  'get replayEpoch', 'get replayEpoch', 'get replayEpoch', 'get modelTranslations',
  'get streamingFragments', 'get boundingBoxes', 'set boundingBoxes', 'get modelTranslations',
  'get modelTranslations', 'get modelTranslations', 'get modelTranslations', 'get modelTranslations',
  'get modelTranslations', 'get modelTranslations', 'get batchedMeshes', 'get streamingFragments',
  'get boundingBoxes', 'get modelTranslations', 'set boundingBoxes', 'get streamingFragments',
  'get replayEpoch', 'get modelTranslations', 'get streamingFragments', 'get boundingBoxes',
  'set boundingBoxes', 'get modelTranslations', 'get modelTranslations', 'get modelTranslations',
  'get modelTranslations', 'get modelTranslations', 'get modelTranslations', 'get modelTranslations',
  'get batchedMeshes', 'get streamingFragments', 'get boundingBoxes', 'get modelTranslations',
  'set boundingBoxes', 'get streamingFragments', 'get replayEpoch', 'get replayEpoch',
  'get streamingFragments', 'get replayEpoch', 'get replayEpoch', 'get streamingFragments',
  'get batchedMeshes', 'get streamingFragments', 'get replayEpoch', 'get replayEpoch',
  'get replayEpoch', 'get replayEpoch',
  'get batchedMeshes', 'get modelTranslations', 'set batchedMeshes', 'get replayEpoch',
  'get modelTranslations', 'get streamingFragments', 'get modelTranslations', 'set streamingFragments',
  'get replayEpoch', 'get replayEpoch', 'get boundingBoxes', 'get boundingBoxes',
  'get boundingBoxes', 'get boundingBoxes', 'get modelTranslations', 'get modelTranslations',
  'get modelTranslations', 'get modelTranslations',
];

/** The scene accesses origin/main's cast-based replay makes for the stateless adapter above, up to its TypeError. */
const ADAPTER_READ_LOG_ON_MAIN: readonly string[] = [
  'get replayEpoch', 'get replayEpoch', 'get replayEpoch', 'get replayEpoch',
  'get modelTranslations', 'get streamingFragments', 'get boundingBoxes', 'get replayEpoch',
];

/** What origin/main's cast-based rollback returned and called for the list-class row above. */
const ROLLBACK_RESULT_ON_MAIN = { status: 'cancelled', batches: 1, meshes: 1 };
const ROLLBACK_CALLS_ON_MAIN: readonly string[] = ['includes', 'filter'];
