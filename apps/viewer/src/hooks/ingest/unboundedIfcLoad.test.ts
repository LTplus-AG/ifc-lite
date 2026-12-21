/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { useViewerStore } from '@/store/index.js';
import { retryWebGPU } from '../useWebGPU.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const previousRenderer = getGlobalRenderer();
const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

afterEach(() => {
  setGlobalRendererRef({ current: previousRenderer });
  for (const [key, descriptor] of [['gpu', gpu], ['storage', storage]] as const) {
    if (descriptor) Object.defineProperty(navigator, key, descriptor);
    else Reflect.deleteProperty(navigator, key);
  }
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

function harness(signal = new AbortController().signal) {
  const errors: { message: string; code: string; retry: unknown }[] = [];
  let settled = 0, begun = 0;
  const load = loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'large.ifc'), modelId: 'large', signal, isCurrent: () => !signal.aborted,
    begin: () => { begun++; }, publish: () => {}, settle: () => { settled++; },
    onError: (message, code, retry) => { errors.push({ message, code, retry }); },
  });
  return { load, errors, settled: () => settled, begun: () => begun };
}

const withWebGPU = () => Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
const readyRenderer = { getGPUDevice: () => ({}), getPipeline: () => ({}) } as unknown as Renderer;
/** A renderer whose WebGPU init failed: the wait gives up at once instead of at its time limit. */
const failedRenderer = { getGPUDevice: () => null, getPipeline: () => null, whenReady: () => Promise.reject(new Error('init failed')) } as unknown as Renderer;

it('refuses with its own code and no Retry when the browser has no WebGPU (#14146)', async () => {
  Reflect.deleteProperty(navigator, 'gpu');
  setGlobalRendererRef(null);
  const run = harness();
  await run.load;
  assert.deepEqual(run.errors.map(({ code, retry }) => ({ code, retry })), [{ code: 'unbounded_webgpu_unavailable', retry: null }]);
  assert.match(run.errors[0]!.message, /WebGPU 3D view/);
  assert.equal(run.settled(), 1);
  assert.equal(run.begun(), 0);
});

it('waits for a viewport that mounts after the load starts (#14146)', async () => {
  withWebGPU();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined });
  // The session's storage client answers its probe; OPFS itself is missing.
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage({ id }: { id: number }) { this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: true } })); }
    terminate() {}
  } });
  setGlobalRendererRef(null);
  const run = harness();
  setTimeout(() => setGlobalRendererRef({ current: readyRenderer }), 20);
  // Past the wait, the session's own OPFS preflight is the next refusal.
  await assert.rejects(run.load, /OPFS/);
  assert.deepEqual(run.errors, []);
  assert.equal(run.settled(), 0);
});

it('refuses with a Retry when WebGPU exists but the renderer cannot start (#14146)', async () => {
  withWebGPU();
  setGlobalRendererRef({ current: failedRenderer });
  const run = harness();
  await run.load;
  assert.deepEqual(run.errors.map(({ code, retry }) => ({ code, retry })), [{ code: 'unbounded_renderer_unavailable', retry: undefined }]);
  assert.match(run.errors[0]!.message, /could not start/);
  assert.equal(run.settled(), 1);
  assert.equal(run.begun(), 0);
});

it('treats a settled no-adapter probe as no WebGPU (#14146)', async () => {
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => null } });
  assert.equal((await retryWebGPU()).category, 'no-gpu');
  setGlobalRendererRef({ current: failedRenderer });
  const run = harness();
  await run.load;
  assert.deepEqual(run.errors.map(({ code, retry }) => ({ code, retry })), [{ code: 'unbounded_webgpu_unavailable', retry: null }]);
  assert.equal(run.settled(), 1);
});

it('stops waiting without an error when the load is cancelled (#14146)', async () => {
  withWebGPU();
  setGlobalRendererRef(null);
  const abort = new AbortController();
  const run = harness(abort.signal);
  const started = performance.now();
  setTimeout(() => abort.abort(), 20);
  await run.load;
  assert.ok(performance.now() - started < 1000, 'the wait ends with the load, not at its time limit');
  assert.deepEqual(run.errors, []);
  assert.equal(run.settled(), 0);
  assert.equal(run.begun(), 0);
});

it('re-acquires a replacement renderer if the viewport remounts during storage preflight', async () => {
  withWebGPU();
  let staleAlive = true;
  const staleDevice = { label: 'stale' };
  const freshDevice = { label: 'fresh' };
  let freshExternalLayerChecked = 0;
  const staleRenderer = {
    getGPUDevice: () => (staleAlive ? staleDevice : null),
    getPipeline: () => (staleAlive ? {} : null),
    getExternalTileLayer: () => null,
  } as unknown as Renderer;
  const freshRenderer = {
    getGPUDevice: () => freshDevice,
    getPipeline: () => ({}),
    getExternalTileLayer: () => {
      freshExternalLayerChecked += 1;
      // Stop right after proving the replacement renderer was adopted.
      return {};
    },
  } as unknown as Renderer;
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      getDirectory: async () => ({}),
      estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }),
      persist: async () => true,
    },
  });
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: class {
      onmessage?: (event: MessageEvent) => void;
      postMessage(msg: { id: number; kind?: string }) {
        if (msg.kind === 'probeSyncAccessHandle') {
          setTimeout(() => {
            staleAlive = false;
            setGlobalRendererRef({ current: freshRenderer });
            this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
          }, 15);
          return;
        }
        queueMicrotask(() => {
          this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, hit: false } }));
        });
      }
      terminate() {}
    },
  });
  setGlobalRendererRef({ current: staleRenderer });
  const errors: { message: string; code: string; retry: unknown }[] = [];
  let begun = 0;
  try {
    const load = loadUnboundedIfc({
      file: new File(['ISO-10303-21;'], 'large.ifc'),
      modelId: 'large-remount',
      signal: new AbortController().signal,
      isCurrent: () => true,
      begin: () => {
        begun += 1;
        useViewerStore.getState().upsertModel({
          id: 'large-remount', name: 'large.ifc', ifcDataStore: null, geometryResult: null,
          visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 13,
          idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
        });
      },
      publish: () => {},
      settle: () => {},
      onError: (message, code, retry) => { errors.push({ message, code, retry }); },
    });
    // Reaches the free-tile-layer guard on the replacement renderer after begin() ran.
    await assert.rejects(load, /free WebGPU tile layer/);
    assert.equal(begun, 1);
    assert.equal(freshExternalLayerChecked, 1);
    assert.equal(errors.length, 0);
  } finally {
    useViewerStore.getState().clearAllModels();
  }
});

it('adopts a replacement renderer even when the old renderer still exposes a device, and respects abort', async () => {
  withWebGPU();
  let freshExternalLayerChecked = 0;
  const oldStillAliveRenderer = {
    getGPUDevice: () => ({ label: 'old-still-alive' }),
    getPipeline: () => ({}),
    getExternalTileLayer: () => null,
  } as unknown as Renderer;
  const freshRenderer = {
    getGPUDevice: () => ({ label: 'fresh-remount' }),
    getPipeline: () => ({}),
    getExternalTileLayer: () => { freshExternalLayerChecked += 1; return {}; },
  } as unknown as Renderer;
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      getDirectory: async () => ({}),
      estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }),
      persist: async () => true,
    },
  });
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: class {
      onmessage?: (event: MessageEvent) => void;
      postMessage(msg: { id: number; kind?: string }) {
        if (msg.kind === 'probeSyncAccessHandle') {
          setTimeout(() => {
            // Old renderer NOT torn down yet, but global ref already points to fresh mounted renderer.
            setGlobalRendererRef({ current: freshRenderer });
            this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
          }, 10);
          return;
        }
        queueMicrotask(() => {
          this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, hit: false } }));
        });
      }
      terminate() {}
    },
  });
  setGlobalRendererRef({ current: oldStillAliveRenderer });
  try {
    await assert.rejects(loadUnboundedIfc({
      file: new File(['ISO-10303-21;'], 'large-live-remount.ifc'),
      modelId: 'large-live-remount',
      signal: new AbortController().signal,
      isCurrent: () => true,
      begin: () => {
        useViewerStore.getState().upsertModel({
          id: 'large-live-remount', name: 'large-live-remount.ifc', ifcDataStore: null, geometryResult: null,
          visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 13,
          idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
        });
      },
      publish: () => {},
      settle: () => {},
      onError: () => {},
    }), /free WebGPU tile layer/);
    assert.equal(freshExternalLayerChecked, 1, 'must switch to current global renderer even while old device is still non-null');
  } finally {
    useViewerStore.getState().clearAllModels();
  }
});

it('returns fallback without error or scene replacement when optional <2 GiB streaming lacks WebGPU or OPFS', async () => {
  // 1. Missing WebGPU with fallbackAllowed=true falls back silently to standard local admission.
  Reflect.deleteProperty(navigator, 'gpu');
  setGlobalRendererRef(null);
  const errors: unknown[] = [];
  let begun = 0, settled = 0;
  const noGpuOutcome = await loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'optional-600m.ifc'), modelId: 'opt-nogpu',
    signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
    begin: () => { begun++; }, publish: () => {}, settle: () => { settled++; },
    onError: (m, c) => { errors.push({ m, c }); },
  });
  assert.equal(noGpuOutcome, 'fallback');
  assert.equal(begun, 0);
  assert.equal(settled, 0);
  assert.equal(errors.length, 0);

  // 2. Missing OPFS with fallbackAllowed=true also returns fallback without calling begin/onError.
  withWebGPU();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage({ id }: { id: number }) { this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: true } })); }
    terminate() {}
  } });
  setGlobalRendererRef({ current: { getGPUDevice: () => ({}), getPipeline: () => ({}), getExternalTileLayer: () => null } as unknown as Renderer });
  const noOpfsOutcome = await loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'optional-600m.ifc'), modelId: 'opt-noopfs',
    signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
    begin: () => { begun++; }, publish: () => {}, settle: () => { settled++; },
    onError: (m, c) => { errors.push({ m, c }); },
  });
  assert.equal(noOpfsOutcome, 'fallback');
  assert.equal(begun, 0);
  assert.equal(settled, 0);
  assert.equal(errors.length, 0);

  // 3. Synchronous storage-worker construction failure (e.g. SecurityError) also falls back when optional.
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    constructor() { throw new DOMException('Worker blocked by CSP', 'SecurityError'); }
  } });
  const workerBlockedOutcome = await loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'optional-600m.ifc'), modelId: 'opt-csp',
    signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
    begin: () => { begun++; }, publish: () => {}, settle: () => { settled++; },
    onError: (m, c) => { errors.push({ m, c }); },
  });
  assert.equal(workerBlockedOutcome, 'fallback');
  assert.equal(begun, 0);
  assert.equal(settled, 0);
  assert.equal(errors.length, 0);

  // 4. Opening a second streaming model while an existing model owns the external tile layer reaches onAdmitted()
  // so begin() can clear the previous scene and release the layer (must NOT fail pre-admission!).
  let existingLayer: unknown = { label: 'previous-streaming-model' };
  let releasedByBegin = false;
  const replacingRenderer = {
    getGPUDevice: () => ({ label: 'live' }),
    getPipeline: () => ({}),
    getExternalTileLayer: () => existingLayer,
    setExternalTileLayer: (layer: unknown) => { existingLayer = layer; },
    requestRender: () => {},
  } as unknown as Renderer;
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      getDirectory: async () => ({}),
      estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }),
      persist: async () => true,
    },
  });
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: class {
      onmessage?: (event: MessageEvent) => void;
      postMessage(msg: { id: number; kind?: string }) {
        queueMicrotask(() => {
          if (msg.kind === 'probeSyncAccessHandle') {
            this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
          } else {
            this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: false, error: 'stop-after-admit' } }));
          }
        });
      }
      terminate() {}
    },
  });
  setGlobalRendererRef({ current: replacingRenderer });
  try {
    await assert.rejects(loadUnboundedIfc({
      file: new File(['ISO-10303-21;'], 'second-streaming.ifc'), modelId: 'second-stream',
      signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
      begin: () => {
        releasedByBegin = true;
        existingLayer = null;
        useViewerStore.getState().upsertModel({
          id: 'second-stream', name: 'second-streaming.ifc', ifcDataStore: null, geometryResult: null,
          visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 13,
          idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
        });
      },
      publish: () => {}, settle: () => {}, onError: () => {},
    }), /stop-after-admit/);
    assert.equal(releasedByBegin, true, 'second streaming load must reach begin() to release prior model layer instead of failing pre-admission');
  } finally {
    useViewerStore.getState().clearAllModels();
  }
});

async function makeWarmFixture(name: string) {
  const { EntityBlockIndex, serializeBlocksToBuffer } = await import('../../lib/unbounded/entity-block-index.js');
  const { serializeTilesMeta } = await import('../../lib/unbounded/tile-codec.js');
  const { serializeSpatialTree } = await import('../../lib/unbounded/unbounded-spatial-tree.js');
  const { streamingFileKey } = await import('../../lib/unbounded/unbounded-warm-index.js');
  const { UNBOUNDED_MANIFEST_VERSION } = await import('../../lib/unbounded/opfs-storage-host.js');
  const file = new File([new Uint8Array(104)], name, { lastModified: 0 });
  const fingerprint = await streamingFileKey(file);
  const blockIndex = new EntityBlockIndex(64);
  blockIndex.appendBatch(Uint32Array.of(1), Uint32Array.of(1), Uint32Array.of(55), Uint32Array.of(0), Uint32Array.of(20));
  const blocks = blockIndex.finalize();
  const empty = { count: 0, fences: [] };
  const warmPayload = {
    hit: true,
    manifest: {
      version: UNBOUNDED_MANIFEST_VERSION, fingerprint, fileName: file.name, fileSize: file.size, lastModified: 0,
      schema: 'IFC4', stripeHashes: ['0123456789abcdef'], lengthScale: 0.001, planeAngleToRadians: Math.PI / 180,
      knownRepMapIds: [], rtcZup: [0, 0, 0] as const, needsShift: false,
      boundsMinYup: [0, 0, 0] as const, boundsMaxYup: [1, 1, 1] as const, tileCount: 1,
      totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
      preambleBase64: btoa("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
      tableFences: { props: empty, types: empty, voids: empty, styles: empty, materials: empty, tileProducts: empty,
        guid: { count: 0, fenceHi: [], fenceLo: [] } },
      tileRing: { activeSeg: 0, segSizes: [0, 0, 0], entries: [] },
    },
    blocksBuf: serializeBlocksToBuffer(blocks),
    tilesMetaBuf: serializeTilesMeta([{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: 1, productCount: 1, rgba8: 0 }]),
    spatialTreeBuf: serializeSpatialTree({ nodes: [] }),
  };
  return { file, blocks, warmPayload };
}

function withFakeGpuGlobals<T>(fn: (fakeDevice: GPUDevice) => Promise<T>): Promise<T> {
  const keys = ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUMapMode'] as const;
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  Object.defineProperties(globalThis, {
    GPUBufferUsage: { configurable: true, value: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } },
    GPUTextureUsage: { configurable: true, value: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } },
    GPUShaderStage: { configurable: true, value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } },
    GPUMapMode: { configurable: true, value: { READ: 1, WRITE: 2 } },
  });
  const fakeDevice = {
    label: 'live-device',
    limits: { maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
    createRenderPipeline: () => ({}), createBindGroup: () => ({}),
    pushErrorScope() {}, popErrorScope: async () => null,
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    addEventListener() {}, removeEventListener() {},
  } as unknown as GPUDevice;
  return fn(fakeDevice).finally(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });
}

it('never orphans an external GPU tile layer when cancelled in the post-device-acquisition continuation (pre-admit and warm-hit attach)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (fakeDevice) => {
    const { UnboundedSessionCoordinator } = await import('../../lib/unbounded/unbounded-coordinator.js');
    const { file, warmPayload } = await makeWarmFixture('cancel-warm.ifc');
    for (const cancelOnCall of [1, 3] as const) {
      let attachedLayer: unknown = null, attachCalls = 0, begun = 0, readyCalls = 0, getDeviceCalls = 0;
      const renderer = {
        getGPUDevice: () => {
          getDeviceCalls++;
          if (getDeviceCalls === cancelOnCall) queueMicrotask(() => coordinator.dispose());
          return fakeDevice;
        },
        getPipeline: () => ({}), getExternalTileLayer: () => attachedLayer,
        setExternalTileLayer: (layer: unknown) => { attachCalls++; attachedLayer = layer; },
        requestRender: () => {},
      } as unknown as Renderer;
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
      });
      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        value: class {
          onmessage?: (event: MessageEvent) => void;
          postMessage(msg: { id: number; kind?: string }) {
            queueMicrotask(() => {
              if (msg.kind === 'probeSyncAccessHandle') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
              else if (msg.kind === 'checkWarm') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, ...warmPayload } }));
              else if (msg.kind === 'readCachedTile') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, buffer: null } }));
              else this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
            });
          }
          terminate() {}
        },
      });
      const coordinator = new UnboundedSessionCoordinator(file, renderer, async () => renderer);
      await assert.rejects(coordinator.start({
        onAdmitted: () => { begun++; }, onReady: () => { readyCalls++; },
        onProgress: () => {}, onIndexComplete: () => {}, onWarning: () => {}, onError: () => {},
      }), /AbortError|aborted/i);
      assert.equal(getDeviceCalls, cancelOnCall, `expected cancellation at getGPUDevice call ${cancelOnCall}`);
      if (cancelOnCall === 1) assert.equal(begun, 0, 'onAdmitted must not run when dispose landed after pre-admit device acquisition');
      assert.equal(readyCalls, 0, 'onReady must not run after abort');
      assert.equal(attachCalls, 0, 'cancelled coordinator must never attach a GPU tile layer');
      assert.equal(attachedLayer, null, 'renderer must retain no orphaned tile layer after abort');
    }
  });
});

it('preserves stale warm-index cold rebuild after initial loader cleanup aborts the load signal', async () => {
  withWebGPU();
  let attachedLayer: unknown = null;
  let coldScanStarted!: () => void;
  const coldScanPromise = new Promise<void>((resolve) => { coldScanStarted = resolve; });
  await withFakeGpuGlobals(async (fakeDevice) => {
    const { file, blocks, warmPayload } = await makeWarmFixture('stale-warm.ifc');
    const renderer = {
      getGPUDevice: () => fakeDevice, getPipeline: () => ({}),
      getExternalTileLayer: () => attachedLayer,
      setExternalTileLayer: (layer: unknown) => { attachedLayer = layer; },
      getCamera: () => ({ fitToBounds() {} }), requestRender: () => {},
    } as unknown as Renderer;
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
    });
    const emptyU32 = new Uint32Array(0);
    const preamble = new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;");
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage(msg: { id?: number; kind?: string }) {
          queueMicrotask(() => {
            if (msg.kind === 'probeSyncAccessHandle') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
            else if (msg.kind === 'checkWarm') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, ...warmPayload } }));
            else if (msg.kind === 'readCachedTile') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, buffer: null } }));
            else if (msg.kind === 'scout') {
              this.onmessage?.(new MessageEvent('message', { data: { kind: 'scoutDone', scout: {
                schema: 'IFC4', lengthScale: 0.001, planeAngleToRadians: Math.PI / 180, rtcZup: [0, 0, 0], needsShift: false,
                preamble, blocks, firstProductIds: emptyU32, repMapIds: emptyU32,
                voidKeys: emptyU32, voidVals: emptyU32, styleKeys: emptyU32, styleVals: emptyU32,
                matKeys: emptyU32, matVals: emptyU32, typeKeys: emptyU32, typeVals: emptyU32,
                window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
              } } }));
            } else if (msg.kind === 'scanFull') coldScanStarted();
            else if (msg.id !== undefined) this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
          });
        }
        terminate() {}
      },
    });
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    try {
      const controller = new AbortController();
      let publishedCount = 0;
      const outcome = await loadUnboundedIfc({
        file, modelId: 'warm-stale', signal: controller.signal, isCurrent: () => !controller.signal.aborted,
        begin: () => {
          useViewerStore.getState().upsertModel({
            id: 'warm-stale', name: file.name, ifcDataStore: null, geometryResult: null,
            visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: file.size,
            idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
          });
        },
        publish: () => { publishedCount++; }, settle: () => {}, onError: () => {},
      });
      assert.equal(outcome, 'handled');
      assert.equal(publishedCount, 1);
      // Simulate useIfcLoader.ts finally cleanup aborting the initial load signal right after publication.
      controller.abort();
      await Promise.race([coldScanPromise, new Promise((_, rej) => setTimeout(() => rej(new Error('cold rebuild never reached scanFull')), 2000))]);
      assert.notEqual(attachedLayer, null, 'replacement GPU tile layer must stay attached across stale warm-cache rebuild');
      assert.equal(useViewerStore.getState().models.get('warm-stale')?.cacheState, 'none', 'second onReady must publish cold replacement state');
      // Removing the model from the store must still tear down the replacement session via ownership guard.
      useViewerStore.getState().clearAllModels();
      assert.equal(attachedLayer, null, 'clearing the model must still dispose the replacement session');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

it('disables optional streaming on model 0 when restoring a multi-model federation so all members reopen', async () => {
  const { planReplacedSceneRestore } = await import('./primaryReplacement.js');
  const eligibility = await import('./unboundedEligibility.js');
  assert.equal(typeof eligibility.localStreamingMode, 'function', 'localStreamingMode must be exported');
  const { localStreamingMode } = eligibility;
  const firstFile = new File(['ISO-10303-21;'], 'First600M.ifc');
  Object.defineProperty(firstFile, 'size', { configurable: true, value: 600 * 1024 * 1024 });
  const secondFile = new File(['ISO-10303-21;'], 'Second.ifc');
  const reopened: Array<{ id: string; kind: string; disableOptionalStreaming?: boolean }> = [];
  useViewerStore.getState().clearAllModels();
  useViewerStore.getState().upsertModel({
    id: 'failed-primary', name: 'bad.ifc', ifcDataStore: null, geometryResult: null,
    visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 10,
    idOffset: 0, maxExpressId: 10, loadState: 'error', loadError: 'boom',
  });
  try {
    const restore = planReplacedSceneRestore(
      [
        { id: 'm1', name: 'First600M.ifc', visible: true, collapsed: false, loadedAt: 1, source: { file: firstFile }, options: {} },
        { id: 'm2', name: 'Second.ifc', visible: true, collapsed: false, loadedAt: 2, source: { file: secondFile }, options: {} },
      ],
      { initialized: true, current: true, cancelled: false, modelId: 'failed-primary', file: undefined },
      async (source, target, opts) => {
        const file = 'file' in source ? source.file : undefined;
        reopened.push({ id: target.modelId!, kind: target.kind, disableOptionalStreaming: opts?.disableOptionalStreaming });
        assert.equal(
          localStreamingMode({ file, primary: target.kind === 'primary', exact: true, merging: false, overlays: false, allowOptional: !opts?.disableOptionalStreaming }, undefined),
          'off',
          'multi-model federation restoration must not route model 0 into read-only streaming',
        );
        if (target.kind === 'primary') useViewerStore.getState().clearAllModels();
        useViewerStore.getState().upsertModel({
          id: target.modelId!, name: file?.name ?? target.modelId!, ifcDataStore: null, geometryResult: null,
          visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: file?.size ?? 0,
          idOffset: target.kind === 'primary' ? 0 : 1000, maxExpressId: 999, loadState: 'complete',
        });
      },
    );
    assert.ok(restore, 'restore plan must be created for a failed replacement');
    useViewerStore.getState().removeModel('failed-primary');
    await restore();
    assert.deepEqual(reopened, [
      { id: 'm1', kind: 'primary', disableOptionalStreaming: true },
      { id: 'm2', kind: 'federated', disableOptionalStreaming: undefined },
    ]);
    assert.deepEqual([...useViewerStore.getState().models.keys()], ['m1', 'm2']);
  } finally {
    useViewerStore.getState().clearAllModels();
  }
});
