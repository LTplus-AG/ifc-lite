/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createElement } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, markGlobalRendererConfigured, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { ModelMetadataPanel } from '@/components/viewer/properties/ModelMetadataPanel.js';
import { dismiss, getToasts } from '@/components/ui/toast-store.js';
import { toast } from '@/components/ui/toast.js';
import { resolve as translate } from '@/i18n/registry.js';
import { __resetStaleDeploymentForTests } from '@/lib/stale-deployment.js';
import { useViewerStore } from '@/store/index.js';
import { cleanup, render, waitFor } from '@/test/render.js';
import type { UnboundedDataStore } from '../../lib/unbounded/unbounded-data-store.js';
import type { UnboundedManifest } from '../../lib/unbounded/opfs-storage-host.js';
import { encodeTilePayload, serializeTilesMeta, type UnboundedTileMeta } from '../../lib/unbounded/tile-codec.js';
import { GEOMETRY_OUTPUT_REVISION } from '../geometryCacheKey.js';
import { retryWebGPU } from '../useWebGPU.js';
import { MemoryOpfs, MemoryStorageWorker } from '../../test/memory-opfs.js';
import { OpfsStorageClient } from '../../lib/unbounded/opfs-storage-client.js';
import { streamingFileKey } from '../../lib/unbounded/unbounded-warm-index.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const previousRenderer = getGlobalRenderer();
const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  setGlobalRendererRef({ current: previousRenderer });
  for (const [key, descriptor] of [['gpu', gpu], ['storage', storage]] as const) {
    if (descriptor) Object.defineProperty(navigator, key, descriptor);
    else Reflect.deleteProperty(navigator, key);
  }
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

function harness(signal = new AbortController().signal, fallbackAllowed = false) {
  const errors: { message: string; code: string; retry: unknown }[] = [];
  let settled = 0, begun = 0;
  const load = loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'large.ifc'), modelId: 'large', signal, fallbackAllowed, isCurrent: () => !signal.aborted,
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
  await run.load;
  assert.deepEqual(run.errors.map(({ code }) => code), ['unbounded_storage_unsupported']);
  assert.equal(run.settled(), 1);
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

async function makeWarmFixture(name: string, maxId = 1, records = '') {
  const { EntityBlockIndex, serializeBlocksToBuffer } = await import('../../lib/unbounded/entity-block-index.js');
  const { serializeTilesMeta } = await import('../../lib/unbounded/tile-codec.js');
  const { serializeSpatialTree } = await import('../../lib/unbounded/unbounded-spatial-tree.js');
  const { streamingFileKey } = await import('../../lib/unbounded/unbounded-warm-index.js');
  const { UNBOUNDED_MANIFEST_VERSION } = await import('../../lib/unbounded/opfs-storage-host.js');
  const file = new File([new Uint8Array(55), records.padEnd(49, ' ')], name, { lastModified: 0 });
  const fingerprint = await streamingFileKey(file);
  const blockIndex = new EntityBlockIndex(64);
  blockIndex.appendBatch(Uint32Array.of(1), Uint32Array.of(maxId), Uint32Array.of(55), Uint32Array.of(0), Uint32Array.of(Math.max(20, records.length)));
  const blocks = blockIndex.finalize();
  const empty = { count: 0, fences: [] };
  const manifest: UnboundedManifest = {
    version: UNBOUNDED_MANIFEST_VERSION, geometryRevision: GEOMETRY_OUTPUT_REVISION,
    fingerprint, fileName: file.name, fileSize: file.size, lastModified: 0,
    schema: 'IFC4', stripeHashes: ['0123456789abcdef'], lengthScale: 0.001, planeAngleToRadians: Math.PI / 180,
    knownRepMapIds: [], rtcZup: [0, 0, 0], needsShift: false,
    boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], tileCount: 1,
    totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
    preambleBase64: btoa("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
    tableFences: { props: empty, types: empty, voids: empty, styles: empty, materials: empty, tileProducts: empty,
      guid: { count: 0, fenceHi: [], fenceLo: [] } },
    tileRing: { activeSeg: 0, segSizes: [0, 0, 0], entries: [] },
  };
  const warmPayload = {
    hit: true,
    manifest,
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

function makeStubRenderer(
  initialDevice: GPUDevice | null,
  onSetExternalTileLayer?: (next: unknown) => void,
  options?: { callbackBeforeInstall?: boolean },
) {
  let device = initialDevice;
  type StubLayer = {
    getStats?: () => { hlodBoxCount: number };
    hasTile?: (id: number) => boolean;
    destroy?: () => void;
    onCameraFrame?: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null;
  };
  let layer: StubLayer | null = null;
  let renderCalls = 0;
  let fitCalls = 0;
  let position = { x: 10, y: 20, z: 30 };
  let target = { x: 0, y: 0, z: 0 };
  let up = { x: 0, y: 1, z: 0 };
  let fov = Math.PI / 4;
  let projectionMode: 'perspective' | 'orthographic' = 'perspective';
  let orthoSize = 15;
  const deviceLostListeners = new Set<(info: { message: string; reason: string }) => void>();
  const renderer = {
    getGPUDevice: () => device,
    getPipeline: () => (device ? {} : null),
    getExternalTileLayer: () => layer,
    setExternalTileLayer: (next: StubLayer | null) => {
      if (options?.callbackBeforeInstall) onSetExternalTileLayer?.(next);
      if (layer && layer !== next) layer.destroy?.();
      layer = next;
      if (!options?.callbackBeforeInstall) onSetExternalTileLayer?.(next);
    },
    onDeviceLost: (listener: (info: { message: string; reason: string }) => void) => {
      deviceLostListeners.add(listener);
      return () => { deviceLostListeners.delete(listener); };
    },
    getCamera: () => ({
      getPosition: () => ({ ...position }),
      getTarget: () => ({ ...target }),
      getUp: () => ({ ...up }),
      getFOV: () => fov,
      getAspect: () => 1.5,
      getActiveLensShift: () => ({ x: 0, y: 0 }),
      getProjectionMode: () => projectionMode,
      getOrthoSize: () => orthoSize,
      setPosition: (x: number, y: number, z: number) => { position = { x, y, z }; },
      setTarget: (x: number, y: number, z: number) => { target = { x, y, z }; },
      setUp: (x: number, y: number, z: number) => { up = { x, y, z }; },
      setFOV: (next: number) => { fov = next; },
      setProjectionMode: (mode: 'perspective' | 'orthographic') => { projectionMode = mode; },
      setOrthoSize: (size: number) => { orthoSize = size; },
      fitToBounds: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }) => {
        fitCalls++;
        target = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
        // The real camera ends up on its own target for a box without size.
        const sized = max.x > min.x || max.y > min.y || max.z > min.z;
        position = sized ? { x: max.x + 7, y: max.y + 5, z: max.z + 7 } : { ...target };
      },
    }),
    requestRender: () => { renderCalls++; },
    getScene: () => null,
  } as unknown as Renderer;
  return {
    renderer,
    setDevice: (next: GPUDevice | null) => { device = next; },
    emitDeviceLost: () => {
      if (layer) { layer.destroy?.(); layer = null; }
      device = null;
      for (const listener of [...deviceLostListeners]) listener({ message: 'simulated gpu loss', reason: 'unknown' });
    },
    unmount: () => {
      if (layer) { layer.destroy?.(); layer = null; }
      device = null;
    },
    layer: () => layer,
    renderCalls: () => renderCalls,
    fitCalls: () => fitCalls,
    cameraPose: () => ({ position: { ...position }, target: { ...target }, projectionMode, orthoSize }),
  };
}

it('preserves complete previews and custom camera poses across remounts during finalizeCold and post-index, and fits initial bounds when no preview exists', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device1) => {
    const { encodeTilePayload } = await import('../../lib/unbounded/tile-codec.js');
    const device2 = { ...device1, label: 'device-2' } as unknown as GPUDevice;
    const device3 = { ...device1, label: 'device-3' } as unknown as GPUDevice;
    const device4 = { ...device1, label: 'device-4' } as unknown as GPUDevice;
    const { file, blocks } = await makeWarmFixture('remount-cold.ifc');
    const emptyU32 = new Uint32Array(0);
    const preamble = new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;");
    const makePreviewBuffer = () => encodeTilePayload({
      tileId: 0, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [5, 5, 5],
      productIds: Uint32Array.of(1), productColors: Uint32Array.of(0xff123456),
      opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
    });

    const runScenario = async (mode: 'preview-untouched' | 'preview-without-size' | 'preview-remount-untouched' | 'preview-finalize-remount' | 'no-preview-unmounted-at-complete' | 'initial-attach-race') => {
      let releaseFinalize!: () => void;
      const finalizeGate = new Promise<void>((resolve) => { releaseFinalize = resolve; });
      let finalizeReached!: () => void;
      const onFinalizeReached = new Promise<void>((resolve) => { finalizeReached = resolve; });
      let releaseScan!: () => void;
      const scanGate = new Promise<void>((resolve) => { releaseScan = resolve; });
      let scanReached!: () => void;
      const onScanReached = new Promise<void>((resolve) => { scanReached = resolve; });
      let writtenTile0Bytes = 0;
      const errors: string[] = [];
      const r2 = makeStubRenderer(device2);
      let triggerInitialReplace = mode === 'initial-attach-race';
      const r1 = makeStubRenderer(device1, (next) => {
        if (next && triggerInitialReplace) {
          triggerInitialReplace = false;
          setGlobalRendererRef({ current: r2.renderer });
        }
      }, { callbackBeforeInstall: mode === 'initial-attach-race' });
      const r3 = makeStubRenderer(device3);
      const r4 = makeStubRenderer(device4);
      // Left over from an earlier orthographic view. A replacement renderer does not get it in perspective.
      if (mode === 'preview-remount-untouched') r1.renderer.getCamera().setOrthoSize(99);

      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
      });
      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        value: class {
          onmessage?: (event: MessageEvent) => void;
          postMessage(rawMsg: { id?: number; kind?: string; tileId?: number; buffer?: ArrayBuffer }, transfer?: Transferable[]) {
            const msg = transfer?.length ? structuredClone(rawMsg, { transfer }) : rawMsg;
            queueMicrotask(() => {
              if (msg.kind === 'probeSyncAccessHandle') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
              else if (msg.kind === 'checkWarm') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, hit: false } }));
              else if (msg.kind === 'scout') {
                this.onmessage?.(new MessageEvent('message', { data: { kind: 'scoutDone', scout: {
                  schema: 'IFC4', lengthScale: 0.001, planeAngleToRadians: Math.PI / 180, rtcZup: [0, 0, 0], needsShift: false,
                  preamble, blocks, firstProductIds: mode === 'no-preview-unmounted-at-complete' ? emptyU32 : Uint32Array.of(1), repMapIds: emptyU32,
                  voidKeys: emptyU32, voidVals: emptyU32, styleKeys: emptyU32, styleVals: emptyU32,
                  matKeys: emptyU32, matVals: emptyU32, typeKeys: emptyU32, typeVals: emptyU32,
                  window0BoundsMin: [0, 0, 0], window0BoundsMax: mode === 'preview-without-size' ? [0, 0, 0] : [5, 5, 5],
                } } }));
              } else if (msg.kind === 'mesh') {
                this.onmessage?.(new MessageEvent('message', { data: {
                  kind: 'tile', heapBytes: 1024,
                  result: { buffer: makePreviewBuffer(), missingDependencies: false, missingProducts: [], failedProducts: [] },
                } }));
              } else if (msg.kind === 'scanFull') {
                scanReached();
                void scanGate.then(() => {
                  this.onmessage?.(new MessageEvent('message', { data: {
                    kind: 'scanBatch', bytesScanned: file.size, totalEntities: 1,
                    batch: {
                      props: { keys: emptyU32, values: emptyU32 }, types: { keys: emptyU32, values: emptyU32 },
                      voids: { keys: emptyU32, values: emptyU32 }, styles: { keys: emptyU32, values: emptyU32 },
                      materials: { keys: emptyU32, values: emptyU32 }, tileProducts: { keys: emptyU32, values: emptyU32 },
                      guid: { hi: emptyU32, lo: emptyU32, ids: emptyU32 },
                    },
                  } }));
                  queueMicrotask(() => {
                    this.onmessage?.(new MessageEvent('message', { data: {
                      kind: 'scanComplete',
                      result: {
                        blocks, knownRepMapIds: emptyU32, stripeHashes: ['0123456789abcdef'],
                        tiles: [{ tileId: 1, min: [0, 0, 0], max: [10, 10, 10], sampleProductId: 1, productCount: 1, rgba8: 0 }],
                        spatialTree: { nodes: [] }, boundsMinYup: [0, 0, 0], boundsMaxYup: [10, 10, 10],
                        totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
                      },
                    } }));
                  });
                });
              } else if (msg.kind === 'writeCachedTile') {
                writtenTile0Bytes = msg.buffer?.byteLength ?? 0;
                this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
              } else if (msg.kind === 'finalizeCold') {
                finalizeReached();
                void finalizeGate.then(() => {
                  this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
                });
              } else if (msg.id !== undefined) {
                this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
              }
            });
          }
          terminate() {}
        },
      });

      setGlobalRendererRef({ current: r1.renderer });
      useViewerStore.getState().clearAllModels();
      try {
        const controller = new AbortController();
        const outcome = await loadUnboundedIfc({
          file, modelId: 'remount-model', signal: controller.signal, isCurrent: () => !controller.signal.aborted,
          begin: () => {
            useViewerStore.getState().upsertModel({
              id: 'remount-model', name: file.name, ifcDataStore: null, geometryResult: null,
              visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: file.size,
              idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
            });
          },
          publish: () => {}, settle: () => {}, onError: (msg) => { errors.push(msg); },
        });
        assert.equal(outcome, 'handled');
        controller.abort();
        await onScanReached;

        const layer1 = r1.layer();
        if (mode === 'initial-attach-race') {
          assert.equal(layer1, null, 'superseded r1 must release its layer when r2 replaced it during initial attach');
          assert.ok(r2.layer(), 'replacement r2 installed before watch subscription must be reconciled immediately');
          assert.equal(r2.layer()?.hasTile?.(0), true, 'reconciled r2 layer must carry tile 0 preview');
          assert.equal(useViewerStore.getState().models.get('remount-model')?.interactiveReady, true);
          releaseScan();
          releaseFinalize();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out waiting for index completion after initial-attach race')), 2000);
            const unsub = useViewerStore.subscribe((s) => {
              if (s.models.get('remount-model')?.geometryLoadState === 'interactive') { clearTimeout(timer); unsub(); resolve(); }
            });
          });
          assert.deepEqual(errors, []);
          assert.equal(r2.layer()?.getStats?.().hlodBoxCount, 1);
          return;
        }
        assert.ok(layer1, 'initial renderer must hold the tile layer');

        if (mode === 'preview-untouched' || mode === 'preview-without-size') {
          if (mode === 'preview-untouched') assert.deepEqual(r1.cameraPose().target, { x: 2.5, y: 2.5, z: 2.5 }, 'the preview frames the start of the file');
          releaseScan();
          releaseFinalize();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out waiting for index completion with an untouched camera')), 2000);
            const unsub = useViewerStore.subscribe((s) => {
              if (s.models.get('remount-model')?.geometryLoadState === 'interactive') { clearTimeout(timer); unsub(); resolve(); }
            });
          });
          // The store updates before the camera, within the same call.
          await Promise.resolve();
          assert.deepEqual(errors, []);
          assert.deepEqual(r1.cameraPose().target, { x: 5, y: 5, z: 5 }, 'the whole model comes into view after the full scan');
          return;
        }
        if (mode === 'preview-remount-untouched') {
          releaseScan();
          await onFinalizeReached;
          r1.unmount();
          setGlobalRendererRef(null);
          setGlobalRendererRef({ current: r2.renderer });
          assert.deepEqual(r2.cameraPose().target, { x: 2.5, y: 2.5, z: 2.5 }, 'the replacement renderer takes over the preview view');
          releaseFinalize();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out waiting for index completion after an untouched remount')), 2000);
            const unsub = useViewerStore.subscribe((s) => {
              if (s.models.get('remount-model')?.geometryLoadState === 'interactive') { clearTimeout(timer); unsub(); resolve(); }
            });
          });
          await Promise.resolve();
          assert.deepEqual(errors, []);
          assert.deepEqual(r2.cameraPose().target, { x: 5, y: 5, z: 5 }, 'an unused orthographic size must not count as a user move');
          return;
        }
        if (mode === 'preview-finalize-remount') {
          assert.equal(layer1?.hasTile?.(0), true, 'initial layer must carry tile 0 preview');
          r1.renderer.getCamera().setPosition(42, 18, 99);
          r1.renderer.getCamera().setTarget(1, 2, 3);
          r1.renderer.getCamera().setProjectionMode('orthographic');
          r1.renderer.getCamera().setOrthoSize(27);

          // Advance past writeCachedTile(0) into finalizeCold, then remount before finalizeCold completes.
          releaseScan();
          await onFinalizeReached;
          assert.ok(writtenTile0Bytes > 0, 'window-0 preview blob must have been written to OPFS');

          r1.unmount();
          setGlobalRendererRef(null);
          setGlobalRendererRef({ current: r2.renderer }, { awaitingConfiguration: true });
          assert.equal(r2.layer(), null, 'unconfigured replacement renderer must not attach early');
          markGlobalRendererConfigured(r2.renderer);
          const layer2 = r2.layer();
          assert.ok(layer2 && layer2 !== layer1, 'configured replacement renderer must receive a fresh tile layer during finalizeCold');
          assert.equal(layer2?.hasTile?.(0), true, 'complete preview must survive OPFS writeCachedTile transfer during finalizeCold');
          assert.deepEqual(r2.cameraPose(), { position: { x: 42, y: 18, z: 99 }, target: { x: 1, y: 2, z: 3 }, projectionMode: 'orthographic', orthoSize: 27 });

          releaseFinalize();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out waiting for index completion after finalizeCold remount')), 2000);
            const unsub = useViewerStore.subscribe((s) => {
              if (s.models.get('remount-model')?.geometryLoadState === 'interactive') { clearTimeout(timer); unsub(); resolve(); }
            });
          });
          assert.deepEqual(errors, [], 'remount during finalizeCold must not fail indexing');
          assert.equal(r2.layer()?.getStats?.().hlodBoxCount, 1, 'completed index must install HLOD boxes on the replacement layer');
          assert.deepEqual(r2.cameraPose().position, { x: 42, y: 18, z: 99 }, 'interactive preview load must keep user camera pose on index completion');

          // Second remount after indexing completes must preserve HLOD boxes and camera pose.
          const layer2BeforeUnmount = r2.layer();
          assert.ok(layer2BeforeUnmount);
          r2.unmount();
          setGlobalRendererRef(null);
          setGlobalRendererRef({ current: r3.renderer });
          assert.ok(r3.layer() && r3.layer() !== layer2BeforeUnmount, 'post-index remount must attach a distinct tile layer');
          assert.equal(r3.layer()?.getStats?.().hlodBoxCount, 1, 'post-index remount must re-install HLOD boxes');
          assert.deepEqual(r3.cameraPose().position, { x: 42, y: 18, z: 99 });
          assert.ok(r3.renderCalls() > 0, 'post-index remount must request a render');

          useViewerStore.getState().clearAllModels();
          assert.equal(r3.layer(), null, 'clearing model must detach active replacement layer');
          setGlobalRendererRef({ current: r4.renderer });
          assert.equal(r4.layer(), null, 'disposed session must not attach to future renderers');
        } else {
          r1.unmount();
          setGlobalRendererRef(null);
          releaseScan();
          releaseFinalize();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out waiting for index completion while unmounted')), 2000);
            const unsub = useViewerStore.subscribe((s) => {
              if (s.models.get('remount-model')?.geometryLoadState === 'interactive') { clearTimeout(timer); unsub(); resolve(); }
            });
          });
          assert.deepEqual(errors, [], 'finishing scan while viewport is unmounted must not fail the session');
          setGlobalRendererRef({ current: r2.renderer });
          assert.ok(r2.layer(), 'mounting replacement renderer after scan completes must attach fresh layer');
          assert.equal(r2.layer()?.getStats?.().hlodBoxCount, 1, 'delayed mount must immediately bind saved HLOD boxes');
          assert.deepEqual(r2.cameraPose().position, { x: 17, y: 15, z: 17 }, 'no-preview load must preserve the full-bounds fit (distinct from scout bounds 12,10,12) on delayed mount');
          assert.deepEqual(r2.cameraPose().target, { x: 5, y: 5, z: 5 });
        }
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    };

    await runScenario('preview-untouched');
    await runScenario('preview-without-size');
    await runScenario('preview-remount-untouched');
    await runScenario('preview-finalize-remount');
    await runScenario('no-preview-unmounted-at-complete');
    await runScenario('initial-attach-race');
  });
});

it('cancels demand immediately on unmount, recovers in-place WebGPU device loss, and handles reentrant attachment safely', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device1) => {
    const device2 = { ...device1, label: 'recovered-device' } as unknown as GPUDevice;
    const device3 = { ...device1, label: 'nested-device' } as unknown as GPUDevice;
    const { hashStripeSample } = await import('../../lib/unbounded/unbounded-stripe-hash.js');
    const { encodeTilePayload, serializeTilesMeta } = await import('../../lib/unbounded/tile-codec.js');
    const { file, warmPayload: baseWarm } = await makeWarmFixture('device-recovery.ifc');
    const warmPayload = {
      ...baseWarm,
      manifest: {
        ...baseWarm.manifest,
        stripeHashes: [hashStripeSample(new Uint8Array(await file.arrayBuffer()))],
        tileCount: 3,
        totalProducts: 3,
        totalEntities: 3,
        boundsMaxYup: [8, 2, 2] as const,
      },
      tilesMetaBuf: serializeTilesMeta([
        { tileId: 1, min: [0, 0, 0], max: [2, 2, 2], sampleProductId: 1, productCount: 1, rgba8: 0 },
        { tileId: 2, min: [3, 0, 0], max: [5, 2, 2], sampleProductId: 2, productCount: 1, rgba8: 0 },
        { tileId: 3, min: [6, 0, 0], max: [8, 2, 2], sampleProductId: 3, productCount: 1, rgba8: 0 },
      ]),
    };

    let unmounted = false;
    let readsAfterUnmount = 0;
    const pendingReads: Array<() => void> = [];
    const tileBuffer = (tileId: number) => encodeTilePayload({
      tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [2, 2, 2],
      productIds: Uint32Array.of(tileId), productColors: Uint32Array.of(0xff123456),
      opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
    });
    const r1 = makeStubRenderer(device1);
    const r3 = makeStubRenderer(device3);
    let triggerNestedToR3 = false;
    const r2 = makeStubRenderer(device2, (next) => {
      if (next && triggerNestedToR3) {
        triggerNestedToR3 = false;
        setGlobalRendererRef({ current: r3.renderer });
      }
    });

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
    });
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage(msg: { id: number; kind?: string; tileId?: number }) {
          if (msg.kind === 'readCachedTile' && (msg.tileId ?? 0) > 0) {
            if (unmounted) readsAfterUnmount++;
            pendingReads.push(() => {
              this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, buffer: tileBuffer(msg.tileId!) } }));
            });
            return;
          }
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
    setGlobalRendererRef({ current: r1.renderer });
    useViewerStore.getState().clearAllModels();
    try {
      const controller = new AbortController();
      await loadUnboundedIfc({
        file, modelId: 'warm-recovery', signal: controller.signal, isCurrent: () => !controller.signal.aborted,
        begin: () => {
          useViewerStore.getState().upsertModel({
            id: 'warm-recovery', name: file.name, ifcDataStore: null, geometryResult: null,
            visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: file.size,
            idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
          });
        },
        publish: () => {}, settle: () => {}, onError: () => {},
      });
      controller.abort();
      const layer1 = r1.layer();
      assert.ok(layer1, 'warm load must attach initial layer');
      assert.equal(layer1?.getStats?.().hlodBoxCount, 3);

      // Drive demand on layer1 so OPFS tile reads are in flight, then unmount before they resolve.
      layer1?.onCameraFrame?.([10, 20, 30], Math.PI / 4, 800);
      assert.ok(pendingReads.length > 0, 'demand must start OPFS reads while mounted');
      unmounted = true;
      r1.unmount();
      setGlobalRendererRef(null);
      while (pendingReads.length > 0) pendingReads.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(readsAfterUnmount, 0, 'unmounting must immediately abort demand so no further tile reads start while unmounted');

      // Re-mount on r1 with device1 and verify camera stays untouched.
      unmounted = false;
      r1.renderer.getCamera().setPosition(7, 8, 9);
      const fitsBefore = r1.fitCalls();
      r1.setDevice(device1);
      setGlobalRendererRef({ current: r1.renderer });
      const recoveredLayer = r1.layer();
      assert.ok(recoveredLayer, 'remounting after null must attach a fresh layer');
      assert.equal(recoveredLayer?.getStats?.().hlodBoxCount, 3);

      // In-place WebGPU device loss must immediately abort demand during the pending recovery window.
      recoveredLayer?.onCameraFrame?.([10, 20, 30], Math.PI / 4, 800);
      assert.ok(pendingReads.length > 0, 'demand must start reads before GPU device loss');
      unmounted = true;
      r1.emitDeviceLost();
      while (pendingReads.length > 0) pendingReads.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(readsAfterUnmount, 0, 'GPU device loss must abort demand immediately while recovery is pending');
      unmounted = false;

      // Completing recovery swaps GPUDevice and notifies global renderer readiness.
      r1.setDevice(device2);
      markGlobalRendererConfigured(r1.renderer);
      const layer2 = r1.layer();
      assert.ok(layer2 && layer2 !== recoveredLayer, 'recovered GPUDevice must receive a new tile layer');
      assert.equal(layer2?.getStats?.().hlodBoxCount, 3, 'recovered layer must restore HLOD boxes');
      assert.equal(r1.fitCalls(), fitsBefore, 'in-place device recovery must preserve the existing camera without refitting');
      assert.deepEqual(r1.cameraPose().position, { x: 7, y: 8, z: 9 });

      // Explicitly clearing the layer while device2 is unchanged must not silently re-steal it.
      r1.renderer.setExternalTileLayer(null);
      markGlobalRendererConfigured(r1.renderer);
      assert.equal(r1.layer(), null, 'same renderer + same device must not steal an explicitly cleared layer');

      // Nested reentrant transition r1 -> r2 -> r3 inside setExternalTileLayer must drain and land on r3.
      triggerNestedToR3 = true;
      setGlobalRendererRef({ current: r2.renderer });
      assert.equal(r2.layer(), null, 'intermediate renderer must release its layer when nested r3 supersedes it');
      assert.ok(r3.layer(), 'nested r3 notification during rebind must not be dropped');
      assert.equal(r3.layer()?.getStats?.().hlodBoxCount, 3);

      // Pre-install synchronous disposal (matching replaceRendererExternalTileLayer live-exit ordering)
      // must uninstall the destroyed layer and never resurrect a renderer watcher.
      let disposeOnAttach = false;
      const rDispose = makeStubRenderer(device1, (next) => {
        if (next && disposeOnAttach) {
          disposeOnAttach = false;
          useViewerStore.getState().clearAllModels();
        }
      }, { callbackBeforeInstall: true });
      disposeOnAttach = true;
      setGlobalRendererRef({ current: rDispose.renderer });
      assert.equal(rDispose.layer(), null, 'pre-install synchronous dispose must uninstall the destroyed layer from the renderer slot');
      const rAfterDispose = makeStubRenderer(device2);
      setGlobalRendererRef({ current: rAfterDispose.renderer });
      assert.equal(rAfterDispose.layer(), null, 'disposed session must not keep a resurrected renderer watcher');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

it('retains warm preview across initial reconciliation and aborts before onReady if replacement GPU allocation fails', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device1) => {
    const { hashStripeSample } = await import('../../lib/unbounded/unbounded-stripe-hash.js');
    const { encodeTilePayload } = await import('../../lib/unbounded/tile-codec.js');
    const { UnboundedSessionCoordinator } = await import('../../lib/unbounded/unbounded-coordinator.js');
    const { file, warmPayload: baseWarm } = await makeWarmFixture('warm-initial-reconcile.ifc');
    const warmPayload = {
      ...baseWarm,
      manifest: { ...baseWarm.manifest, stripeHashes: [hashStripeSample(new Uint8Array(await file.arrayBuffer()))] },
    };
    const tile0 = () => encodeTilePayload({
      tileId: 0, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
      productIds: Uint32Array.of(1), productColors: Uint32Array.of(0xff123456),
      opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
    });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
    });
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage(msg: { id: number; kind?: string; tileId?: number }) {
          queueMicrotask(() => {
            if (msg.kind === 'probeSyncAccessHandle') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
            else if (msg.kind === 'checkWarm') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, ...warmPayload } }));
            else if (msg.kind === 'readCachedTile' && msg.tileId === 0) this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, buffer: tile0() } }));
            else this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
          });
        }
        terminate() {}
      },
    });

    // 1. Warm hit reconciled onto r2 during initial attach preserves tile 0 preview.
    const device2 = { ...device1, label: 'warm-r2' } as unknown as GPUDevice;
    const r2 = makeStubRenderer(device2);
    const r1 = makeStubRenderer(device1);
    let warmReadyPreview = false;
    const okCoord = new UnboundedSessionCoordinator(
      file, r1.renderer, async () => r1.renderer,
      (listener) => { listener(r2.renderer); return () => {}; },
    );
    await okCoord.start({
      onAdmitted: () => {}, onProgress: () => {}, onIndexComplete: () => {}, onWarning: () => {}, onError: () => {},
      onReady: ({ hasPreview }) => { warmReadyPreview = hasPreview; },
    });
    assert.equal(r1.layer(), null);
    assert.equal(r2.layer()?.hasTile?.(0), true, 'warm-cache initial reconciliation must upload tile 0 onto replacement layer');
    assert.equal(warmReadyPreview, true, 'onReady must report hasPreview from active reconciled layer');
    okCoord.dispose();

    // 2. Replacement GPU allocation failure during initial reconciliation propagates the original
    // error once through loadUnboundedIfc (never double-reported or masked as AbortError) and never publishes.
    const brokenDevice = { ...device1, createBuffer: () => { throw new Error('simulated GPU OOM'); } } as unknown as GPUDevice;
    const rBroken = makeStubRenderer(brokenDevice);
    let swapToBroken = true;
    const rInit = makeStubRenderer(device1, (next) => {
      if (next && swapToBroken) {
        swapToBroken = false;
        setGlobalRendererRef({ current: rBroken.renderer });
      }
    }, { callbackBeforeInstall: true });
    let publishCalls = 0;
    const reportedErrors: string[] = [];
    setGlobalRendererRef({ current: rInit.renderer });
    useViewerStore.getState().clearAllModels();
    try {
      const controller = new AbortController();
      await assert.rejects(loadUnboundedIfc({
        file, modelId: 'warm-oom', signal: controller.signal, isCurrent: () => !controller.signal.aborted,
        begin: () => {
          useViewerStore.getState().upsertModel({
            id: 'warm-oom', name: file.name, ifcDataStore: null, geometryResult: null,
            visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: file.size,
            idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
          });
        },
        publish: () => { publishCalls++; },
        settle: () => {},
        onError: (msg) => { reportedErrors.push(msg); },
      }), /simulated GPU OOM/);
      assert.equal(publishCalls, 0, 'failed initial reconciliation must never publish an ended dataStore');
      assert.deepEqual(reportedErrors, [], 'startup failure must propagate via rejection only, never double-reporting through onError');
      assert.equal(rInit.layer(), null);
      assert.equal(rBroken.layer(), null);
      const rLater = makeStubRenderer(device2);
      setGlobalRendererRef({ current: rLater.renderer });
      assert.equal(rLater.layer(), null, 'watcher subscription must be cleaned up when initial reconciliation throws');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

const NOWHERE = { boundsMinYup: [-50, -50, -50] as [number, number, number], boundsMaxYup: [50, 50, 50] as [number, number, number] };
const unplacedTiles = (places: readonly number[]): UnboundedTileMeta[] => places.map((_, i) => (
  { tileId: i + 1, min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5], sampleProductId: i + 1, productCount: 1, rgba8: 0, suppressHlod: true, unplaced: true }));
const tileAt = (tileId: number, at: number) => encodeTilePayload({
  tileId, originYup: [0, 0, 0], boundsMin: [at, 0, 0], boundsMax: [at + 10, 10, 10],
  productIds: Uint32Array.of(tileId), productColors: Uint32Array.of(0xff123456),
  opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
  transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
});

/**
 * Answer the storage and scan workers for one cold scan or one saved index. A cold scan starts after `scout`;
 * its result waits for `release` and fails when it rejects. No saved index matches its file, so each is rebuilt.
 */
function serveStreamingIndex({
  open, file, blocks, warmPayload, lengthScale, spatialTree, nodes, totalEntities = 1, scout = Promise.resolve(), release = Promise.resolve(),
  fails = () => undefined, unplacedAt, projectIds,
}: {
  open: 'cold' | 'warm'; lengthScale: number; spatialTree: ArrayBuffer; nodes: object[]; totalEntities?: number;
  scout?: Promise<void>; release?: Promise<void>;
  /** The browser's error for a request to the storage worker. */
  fails?: (kind: string) => { name: string; error: string } | undefined;
  /** The scan finds no position for any object, and gives its usual box for that. The tiles 1, 2, ... are 10 m boxes at these places. */
  unplacedAt?: readonly number[];
  /** Named by the scan, and in the saved index, when there are several. */
  projectIds?: number[];
} & Awaited<ReturnType<typeof makeWarmFixture>>) {
  const warm = open === 'warm'
    ? { ...warmPayload, manifest: { ...warmPayload.manifest, lengthScale, totalEntities, ...(projectIds && { projectIds }), ...(unplacedAt && { ...NOWHERE, tileCount: unplacedAt.length }) },
      spatialTreeBuf: spatialTree, ...(unplacedAt && { tilesMetaBuf: serializeTilesMeta(unplacedTiles(unplacedAt)) }) }
    : { hit: false };
  const none = new Uint32Array(0);
  const pairs = { keys: none, values: none };
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 ** 3, usage: 0 }), persist: async () => true },
  });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage(msg: { id?: number; kind?: string; tileId?: number }) {
      const reply = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      const failure = msg.id !== undefined && msg.kind ? fails(msg.kind) : undefined;
      if (failure) reply({ id: msg.id, ok: false, ...failure });
      else if (msg.kind === 'probeSyncAccessHandle') reply({ id: msg.id, ok: true, supported: true });
      else if (msg.kind === 'checkWarm') reply({ id: msg.id, ok: true, ...warm });
      else if (msg.kind === 'readCachedTile') reply({ id: msg.id, ok: true, buffer: unplacedAt ? tileAt(msg.tileId!, unplacedAt[msg.tileId! - 1]!) : null });
      else if (msg.kind === 'scout') void scout.then(() => reply({ kind: 'scoutDone', scout: {
        schema: 'IFC4', lengthScale, planeAngleToRadians: Math.PI / 180, rtcZup: [0, 0, 0], needsShift: false,
        preamble: new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
        blocks, firstProductIds: none, repMapIds: none, voidKeys: none, voidVals: none, styleKeys: none, styleVals: none,
        matKeys: none, matVals: none, typeKeys: none, typeVals: none, window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
      } }));
      else if (msg.kind === 'scanFull') void release.then(() => {
        reply({ kind: 'scanBatch', bytesScanned: file.size, totalEntities, batch: {
          props: pairs, types: pairs, voids: pairs, styles: pairs, materials: pairs, tileProducts: pairs,
          guid: { hi: none, lo: none, ids: none },
        } });
        reply({ kind: 'scanComplete', result: {
          blocks, knownRepMapIds: none, stripeHashes: ['0123456789abcdef'], spatialTree: { nodes },
          tiles: unplacedAt ? unplacedTiles(unplacedAt) : [{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: 1, productCount: 1, rgba8: 0 }],
          ...(unplacedAt ? NOWHERE : { boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1] }),
          totalEntities, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0, ...(projectIds && { projectIds }),
        } });
      }, (error: Error) => reply({ kind: 'error', error: error.message }));
      else if (msg.id !== undefined) reply({ id: msg.id, ok: true });
    }
    terminate() {}
  } });
}

for (const [unit, lengthScale, elevations] of [
  ['millimetre', 0.001, [0, 3500, 55700]],
  ['metre', 1, [0, 3.5, 55.7]],
] as const) {
  for (const open of ['cold', 'warm'] as const) {
    it(`gives storey elevations in metres for a ${unit} file on a ${open} open`, async () => {
      withWebGPU();
      await withFakeGpuGlobals(async (device) => {
        const { UnboundedSessionCoordinator } = await import('../../lib/unbounded/unbounded-coordinator.js');
        const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
        const { file, blocks, warmPayload } = await makeWarmFixture(`${unit}-${open}.ifc`, 33, [
          "#21=IFCBUILDINGSTOREY('',$,'Placed',$,$,#31,$,$,.ELEMENT.,$);",
          `#31=IFCLOCALPLACEMENT($,#32);#32=IFCAXIS2PLACEMENT3D(#33,$,$);#33=IFCCARTESIANPOINT((0.,0.,${elevations[2] * 2}));`,
        ].join(''));
        // The scan reports, and the saved tree holds, the file's own numbers.
        const spatialTree = { nodes: [
          { expressId: 1, kind: tree.SPATIAL_PROJECT, elevation: Number.NaN, name: 'Project', parentId: 0, containedCount: 0 },
          ...elevations.map((elevation, i) => (
            { expressId: 10 + i, kind: tree.SPATIAL_STOREY, elevation, name: `Level ${i}`, parentId: 1, containedCount: 0 })),
          { expressId: 20, kind: tree.SPATIAL_STOREY, elevation: Number.NaN, name: 'No elevation', parentId: 1, containedCount: 0 },
          { expressId: 21, kind: tree.SPATIAL_STOREY, elevation: Number.NaN, name: 'Height from its placement', parentId: 1, containedCount: 0 },
        ] };
        serveStreamingIndex({ open, file, blocks, warmPayload, lengthScale, spatialTree: tree.serializeSpatialTree(spatialTree), nodes: spatialTree.nodes });
        const { renderer } = makeStubRenderer(device);
        const coordinator = new UnboundedSessionCoordinator(file, renderer, async () => renderer);
        try {
          let warmHit: boolean | undefined;
          let indexed!: () => void, failed!: (error: Error) => void;
          const indexing = new Promise<void>((resolve, reject) => { indexed = resolve; failed = reject; });
          const store = await coordinator.start({
            onAdmitted: () => {}, onReady: (ready) => { warmHit ??= ready.warmHit; }, onProgress: () => {},
            onIndexComplete: () => indexed(), onWarning: () => {}, onError: (error) => failed(error),
          });
          await indexing;
          assert.equal(warmHit, open === 'warm');
          const hierarchy = store.spatialHierarchy;
          assert.ok(hierarchy);
          const rounded = (values: Iterable<readonly [number, number]>) => [...values].map(([id, m]) => [id, Number(m.toFixed(6))]);
          assert.deepEqual(rounded(hierarchy.storeyElevations), [[10, 0], [11, 3.5], [12, 55.7], [21, 111.4]]);
          assert.deepEqual(rounded(hierarchy.storeyHeights), [[10, 3.5], [11, 52.2], [12, 55.7]]);
          assert.deepEqual(hierarchy.project.children.map((storey) => storey.elevation?.toFixed(3)), ['0.000', '3.500', '55.700', undefined, '111.400']);
          assert.equal(hierarchy.getStoreyByElevation(55.9), 12);
          assert.equal(hierarchy.getStoreyByElevation(111.4), 21);
        } finally {
          coordinator.dispose();
        }
      });
    });
  }
}

function LoadedModelInfo() {
  const model = useViewerStore((state) => state.models.get('info'));
  return model?.ifcDataStore ? createElement(ModelMetadataPanel, { model }) : null;
}

for (const [open, scanFails] of [['cold', false], ['cold', true], ['warm', false]] as const) {
  it(`shows what the index knows, and never a provisional 0, in the model info of a ${open} streaming open${scanFails ? ' whose scan fails' : ''}`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture(`info-${open}.ifc`, 5926345);
      const nodes = [
        { expressId: 1, kind: tree.SPATIAL_PROJECT, elevation: Number.NaN, name: 'Tower', parentId: 0, containedCount: 0 },
        ...[10, 11, 12].map((expressId) => ({ expressId, kind: tree.SPATIAL_STOREY, elevation: 0, name: 'Level', parentId: 1, containedCount: 5 })),
      ];
      let release!: () => void, failScan!: (error: Error) => void;
      serveStreamingIndex({
        ...fixture, open, lengthScale: 1, nodes, spatialTree: tree.serializeSpatialTree({ nodes }), totalEntities: 4411,
        release: new Promise<void>((resolve, reject) => { release = resolve; failScan = reject; }),
      });
      const { renderer } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      localStorage.setItem('ifc-lite:properties:section:model-technical-details', 'open');
      const panel = render(createElement(LoadedModelInfo));
      const row = (label: string) => [...panel.querySelectorAll('.inspector-kv')]
        .find((el) => el.children[0]?.textContent === label)?.children[1]?.textContent;
      const numbers = () => ['Total Entities', 'Building Storeys', 'Elements with Geometry', 'Max Express ID'].map(row);
      try {
        await loadUnboundedIfc({
          file: fixture.file, modelId: 'info', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => {
            useViewerStore.getState().upsertModel({
              id: 'info', name: 'info.ifc', ifcDataStore: null, geometryResult: null,
              visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 104,
              idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
            });
          },
          publish: () => {}, settle: () => {}, onError: (message) => { if (!scanFails) assert.fail(message); },
        });
        if (open === 'cold') {
          await waitFor(() => numbers()[0] !== undefined, 'the panel shows the model before its scan ends');
          assert.deepEqual(numbers(), ['—', '—', 'Not available while streaming', '—']);
        }
        if (scanFails) {
          failScan(new Error('disk full'));
          await waitFor(() => useViewerStore.getState().models.get('info')?.loadState === 'error', 'the scan has failed');
          await waitFor(() => numbers()[0] !== '—', 'the panel no longer waits for an index');
          assert.deepEqual(numbers(), ['N/A', 'N/A', 'Not available while streaming', 'N/A']);
          return;
        }
        release();
        await waitFor(() => useViewerStore.getState().models.get('info')?.metadataLoadState === 'lazy', 'the index is installed');
        await waitFor(() => numbers()[0] !== '—', 'the panel shows the index');
        assert.deepEqual(numbers(), ['4,411', '3', 'Not available while streaming', '5,926,345']);
        assert.equal(row('Name'), 'Tower');
        assert.doesNotMatch(panel.textContent ?? '', /No classification systems/, 'the scan does not index classifications');
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

for (const open of ['cold', 'warm'] as const) {
  it(`tells the user on a ${open} open for how many storeys the height could not be read (#14661)`, async (t) => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const { EntityBlockIndex, serializeBlocksToBuffer } = await import('../../lib/unbounded/entity-block-index.js');
      const { file, warmPayload } = await makeWarmFixture(`scattered-${open}.ifc`, 33);
      // So many places for each id that the viewer does not look at them all.
      const count = 300_000, index = new EntityBlockIndex(count), all = (value: number) => new Uint32Array(count).fill(value);
      index.appendBatch(all(1), Uint32Array.from({ length: count }, (_, i) => 100 + i), all(55), all(0), all(20));
      const blocks = index.finalize(), nodes = [
        { expressId: 1, kind: tree.SPATIAL_PROJECT, elevation: Number.NaN, name: 'Tower', parentId: 0, containedCount: 0 },
        ...[10, 11].map((expressId) => ({ expressId, kind: tree.SPATIAL_STOREY, elevation: Number.NaN, name: 'Level', parentId: 1, containedCount: 0 })),
      ];
      serveStreamingIndex({ open, file, blocks, warmPayload: { ...warmPayload, blocksBuf: serializeBlocksToBuffer(blocks) }, lengthScale: 1, nodes, spatialTree: tree.serializeSpatialTree({ nodes }) });
      const said: string[] = [];
      t.mock.method(toast, 'info', (message: string) => { said.push(message); });
      const { renderer } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      try {
        await loadUnboundedIfc({
          file, modelId: 'scattered', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => addStreamingModel('scattered'), publish: () => {}, settle: () => {}, onError: (message) => assert.fail(message),
        });
        await waitFor(() => useViewerStore.getState().models.get('scattered')?.metadataLoadState === 'lazy', 'the index is installed');
        assert.equal(said.filter(message => message.startsWith('Storeys whose height could not be read: 2.')).length, 1, said.join(' | '));
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

function addStreamingModel(id: string) {
  useViewerStore.getState().upsertModel({
    id, name: `${id}.ifc`, ifcDataStore: null, geometryResult: null,
    visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 104,
    idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
  });
}

for (const open of ['cold', 'warm'] as const) for (const moves of [false, true]) {
  it(`${moves ? 'leaves the camera where the user put it' : 'shows the model once'} when only its tiles tell where it is, on a ${open} open (#14888)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture('unplaced.ifc', 33);
      serveStreamingIndex({ ...fixture, open, lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }), unplacedAt: [80_000, 95_000] });
      const { renderer, layer, cameraPose } = makeStubRenderer(device), camera = renderer.getCamera();
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      /** Draw frames until nothing is loaded any more. The view is judged ten times a second at most. */
      const draw = async () => {
        for (let i = 0; i < 4; i++) {
          const { x, y, z } = camera.getPosition();
          layer()!.onCameraFrame!([x, y, z], 1, 800);
          await new Promise(resolve => setTimeout(resolve, 110));
        }
      };
      try {
        await loadUnboundedIfc({
          file: fixture.file, modelId: 'unplaced', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => addStreamingModel('unplaced'), publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
        });
        await waitFor(() => useViewerStore.getState().models.get('unplaced')?.metadataLoadState === 'lazy', 'the index is installed');
        assert.deepEqual(cameraPose().target, { x: 0, y: 0, z: 0 }, 'nobody knows better yet');
        if (moves) camera.setPosition(1, 2, 3);
        await draw();
        if (moves) {
          assert.deepEqual([cameraPose().position, cameraPose().target], [{ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0 }]);
          return;
        }
        assert.deepEqual(cameraPose().target, { x: 80_005, y: 5, z: 5 });
        assert.equal(layer()!.hasTile!(1), true, 'and the tile is loaded');
        // The second tile gets its place as well, but the view stays.
        camera.setPosition(95_020, 5, 5);
        await draw();
        assert.equal(layer()!.hasTile!(2), true);
        assert.deepEqual(cameraPose().target, { x: 80_005, y: 5, z: 5 });
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

for (const [count, missing] of [[96, false], [97, true]] as const) {
  it(`${missing ? 'tells' : 'has nothing to tell'} the model when ${count} tiles are in view and 96 have a place (#14618)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture('crowded.ifc', 33);
      serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }), unplacedAt: Array<number>(count).fill(0) });
      const { renderer, layer } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      const says = () => useViewerStore.getState().models.get('crowded')?.streamingPartsMissing;
      try {
        await loadUnboundedIfc({
          file: fixture.file, modelId: 'crowded', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => addStreamingModel('crowded'), publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
        });
        await waitFor(() => useViewerStore.getState().models.get('crowded')?.metadataLoadState === 'lazy', 'the index is installed');
        assert.equal(says(), undefined);
        layer()!.onCameraFrame!([17, 15, 17], 1, 800);
        await waitFor(() => layer()!.hasTile!(96) && says() !== undefined, 'the view is at rest');
        for (let i = 0; i < 50; i++) await setImmediate();
        assert.equal(says(), missing);
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

const NOT_FOUND = { name: 'NotFoundError', error: 'A requested file or directory could not be found at the time an operation was processed.' };
const FULL = { name: 'QuotaExceededError', error: 'The operation failed because it would cause the application to exceed its storage quota.' };
for (const [when, failing, failure, code, says] of [
  ['the browser drops the files while a saved index is opened', 'checkWarm', NOT_FOUND, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['the browser drops the files of a saved model before its first tile is read', 'readCachedTile', { name: 'InvalidStateError', error: 'getSize failed' }, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['the browser drops the files while the model is indexed', 'finalizeCold', NOT_FOUND, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['the browser drops the files of an open model', 'tiles', { name: 'InvalidStateError', error: 'getSize failed' }, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['a search by GlobalId is the first to miss the files', 'lookupGuid', NOT_FOUND, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['the properties of an element are the first to miss the files', 'lookupEntityRels', NOT_FOUND, 'unbounded_storage_lost', /can no longer read the working files.*Load the file again/],
  ['the disk is full while the model is indexed', 'finalizeCold', FULL, 'unbounded_storage_full', /storage is full/],
  ['another tab has the file open', 'beginCold', { name: 'NoModificationAllowedError', error: 'An attempt was made to modify an object where modifications are not allowed.' }, 'unbounded_already_open', /already open in this browser.*Close it there first/],
] as const) {
  it(`ends the model with a plain message and a Retry when ${when} (#14704)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture('dropped.ifc', 33, "#1=IFCWALL('0000000000000000000001',$,$,$,$,$,$,$,$);");
      const open = failing === 'readCachedTile' ? 'warm' : 'cold';
      serveStreamingIndex({
        ...fixture, open, lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }),
        fails: kind => (kind === (failing === 'tiles' ? 'readCachedTile' : failing) ? failure : undefined),
      });
      const { renderer, layer } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      const errors: { message: string; code: string; retry: unknown }[] = [];
      const model = () => useViewerStore.getState().models.get('dropped');
      try {
        await loadUnboundedIfc({
          file: fixture.file, modelId: 'dropped', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => addStreamingModel('dropped'),
          publish: () => {}, settle: () => {}, onError: (message, errorCode, retry) => { errors.push({ message, code: errorCode, retry }); },
        });
        if (failing === 'tiles') {
          await waitFor(() => model()?.metadataLoadState === 'lazy', 'the index is installed');
          layer()!.onCameraFrame!([5, 5, 5], 1, 800);
        }
        if (failing === 'lookupGuid' || failing === 'lookupEntityRels') {
          await waitFor(() => model()?.metadataLoadState === 'lazy', 'the index is installed');
          const store = model()!.ifcDataStore as unknown as UnboundedDataStore;
          await assert.rejects(failing === 'lookupGuid' ? store.findByGlobalIdAsync('0000000000000000000001') : store.getPropertiesAsync(1), { name: failure.name });
        }
        await waitFor(() => errors.length > 0, 'the failure is reported');
        assert.deepEqual(errors.map(e => e.code), [code]);
        assert.match(errors[0]!.message, says);
        // `undefined` is the loader's own Retry, `null` would be none.
        assert.equal(errors[0]!.retry, undefined);
        assert.equal(model()?.loadState, 'error');
        assert.equal(model()?.loadError, errors[0]!.message);
        assert.equal(layer(), null, 'no part of the model stays in the view');
      } finally {
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

it('ends the model when a search finds its files gone while no 3D view is mounted (#14797)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture('no-view.ifc', 33, "#1=IFCWALL('0000000000000000000001',$,$,$,$,$,$,$,$);");
    let release!: () => void;
    serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }),
      release: new Promise(resolve => { release = resolve; }), fails: kind => (kind === 'lookupGuid' ? NOT_FOUND : undefined) });
    const { renderer, layer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    const codes: string[] = [];
    const model = () => useViewerStore.getState().models.get('no-view');
    try {
      await loadUnboundedIfc({
        file: fixture.file, modelId: 'no-view', signal: new AbortController().signal, isCurrent: () => true,
        begin: () => addStreamingModel('no-view'), publish: () => {}, settle: () => {}, onError: (_message, code) => { codes.push(code); },
      });
      setGlobalRendererRef(null);
      assert.equal(layer(), null, 'the view is gone before the index is there');
      release();
      await waitFor(() => model()?.metadataLoadState === 'lazy', 'the index is installed');
      const store = model()!.ifcDataStore as unknown as UnboundedDataStore;
      await assert.rejects(store.findByGlobalIdAsync('0000000000000000000001'), { name: 'NotFoundError' });
      for (let i = 0; i < 20; i++) await setImmediate();
      assert.deepEqual([codes, model()?.loadState], [['unbounded_storage_lost'], 'error']);
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

it('leaves a new model alone when lookups of the one it replaced fail late (#14797)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture('replaced.ifc', 33, "#1=IFCWALL('0000000000000000000001',$,$,$,$,$,$,$,$);");
    serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }) });
    const late: (() => void)[] = [];
    const Served = globalThis.Worker as unknown as new () => { postMessage(msg: { id?: number; kind?: string }): void; onmessage?: (event: MessageEvent) => void };
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Served {
      override postMessage(msg: { id?: number; kind?: string }) {
        if (msg.kind !== 'lookupGuid' && msg.kind !== 'lookupEntityRels') super.postMessage(msg);
        else late.push(() => this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: false, ...NOT_FOUND } })));
      }
    } });
    const { renderer, layer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    const errors: string[] = [];
    const model = () => useViewerStore.getState().models.get('same-id');
    try {
      await loadUnboundedIfc({
        file: fixture.file, modelId: 'same-id', signal: new AbortController().signal, isCurrent: () => true,
        begin: () => addStreamingModel('same-id'), publish: () => {}, settle: () => {}, onError: message => { errors.push(message); },
      });
      await waitFor(() => model()?.metadataLoadState === 'lazy', 'the index is installed');
      const store = model()!.ifcDataStore as unknown as UnboundedDataStore;
      const lookups = Promise.allSettled([store.findByGlobalIdAsync('0000000000000000000001'), store.getPropertiesAsync(1)]);
      await waitFor(() => late.length === 2, 'both lookups wait');
      addStreamingModel('same-id');
      assert.equal(layer(), null, 'the replaced model has left the view');
      for (const answer of late) answer();
      assert.deepEqual((await lookups).map(result => result.status), ['rejected', 'rejected']);
      for (let i = 0; i < 20; i++) await setImmediate();
      assert.deepEqual([errors, model()?.loadState], [[], 'streaming-geometry']);
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

it('ends an open model with one message and a Retry when its storage worker is lost, also while nothing waits for it (#14653)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture('lost-worker.ifc', 33);
    serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }) });
    const workers: { onerror?: (event: { message: string }) => void }[] = [];
    const Served = globalThis.Worker;
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Served {
      constructor(url: URL) { super(url); workers.push(this as never); }
    } });
    const { renderer, layer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    const errors: { message: string; code: string; retry: unknown }[] = [];
    const model = () => useViewerStore.getState().models.get('lost');
    try {
      await loadUnboundedIfc({
        file: fixture.file, modelId: 'lost', signal: new AbortController().signal, isCurrent: () => true,
        begin: () => addStreamingModel('lost'),
        publish: () => {}, settle: () => {}, onError: (message, code, retry) => { errors.push({ message, code, retry }); },
      });
      await waitFor(() => model()?.metadataLoadState === 'lazy', 'the index is installed');
      const started = workers.length;
      workers[0]!.onerror?.({ message: 'gone' }); // The session starts its storage worker first.
      await waitFor(() => errors.length > 0, 'the loss is reported');
      for (let i = 0; i < 20; i++) await setImmediate();
      assert.deepEqual(errors.map(({ code, retry }) => [code, retry]), [['unbounded_storage_lost', undefined]]);
      assert.match(errors[0]!.message, /can no longer read the working files.*Load the file again/);
      assert.equal(model()?.loadState, 'error');
      assert.equal(model()?.loadError, errors[0]!.message);
      assert.equal(layer(), null, 'no part of the model stays in the view');
      assert.equal(workers.length, started, 'a crashed worker is not replaced');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

const GIB = 1024 ** 3;
for (const [why, storageApi, handles, code, retry, says] of [
  ['has no file storage', undefined, true, 'unbounded_storage_unsupported', null, /cannot store the working files/],
  ['has no direct file access', { quota: 80 * GIB, usage: 0 }, false, 'unbounded_storage_unsupported', null, /cannot store the working files/],
  ['does not say how much room there is', {}, true, 'unbounded_storage_check_failed', undefined, /could not be checked.*Try again/],
  ['gives the site too little room', { quota: 0.9 * GIB, usage: 0.7 * GIB }, true, 'unbounded_storage_too_small', undefined, /needs 512 MiB .* only use 205 MiB/],
] as const) {
  it(`names the reason under its own code when the browser ${why} (#14704)`, async () => {
    withWebGPU();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: storageApi && { getDirectory: async () => ({}), estimate: async () => storageApi } });
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
      onmessage?: (event: MessageEvent) => void;
      postMessage({ id }: { id: number }) { this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: handles } })); }
      terminate() {}
    } });
    setGlobalRendererRef({ current: readyRenderer });
    const run = harness();
    await run.load;
    assert.deepEqual(run.errors.map(e => [e.code, e.retry]), [[code, retry]]);
    assert.match(run.errors[0]!.message, says);
    assert.equal(run.settled(), 1);
    assert.equal(run.begun(), 0);
  });
}

for (const [who, room, code, says] of [
  ['another tab indexes', 0.9 * GIB, 'unbounded_already_open', /already open in this browser/],
  ['another tab indexes', 80 * GIB, 'unbounded_already_open', /already open in this browser/],
  ['nobody has', 0.9 * GIB, 'unbounded_storage_too_small', /needs 512 MiB/],
] as const) {
  it(`refuses a file that ${who} open, with ${room / GIB} GiB of room, before the open model goes (#14916)`, async () => {
    withWebGPU();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}), estimate: async () => ({ quota: room, usage: 0.7 * GIB }) } });
    const opfs = new MemoryOpfs(), other = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
    if (who !== 'nobody has') await other.beginCold('any key: the storage in memory has one folder');
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends MemoryStorageWorker { constructor() { super(opfs); } } });
    setGlobalRendererRef({ current: readyRenderer });
    const run = harness();
    await run.load;
    other.dispose();
    assert.deepEqual(run.errors.map(e => [e.code, e.retry]), [[code, undefined]]);
    assert.match(run.errors[0]!.message, says);
    assert.deepEqual([run.settled(), run.begun()], [1, 0], 'the open model stays');
  });
}

it('loads a file again that this tab has open, and refuses one that another tab took meanwhile without showing it (#14916)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture('again.ifc', 33);
    const { renderer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    let shown = 0;
    const load = async (id: string, file = fixture.file) => {
      const errors: string[] = [];
      await loadUnboundedIfc({
        file, modelId: id, signal: new AbortController().signal, isCurrent: () => true,
        begin: () => { useViewerStore.getState().clearAllModels(); addStreamingModel(id); },
        publish: () => { shown++; }, settle: () => {}, onError: (_message, code) => { errors.push(code); },
      });
      return errors;
    };
    /** Workers that have a file open, and its key. As in the browser, one that was ended frees it a little later. */
    const holders = new Map<object, string | undefined>();
    type Request = { id?: number; kind?: string; key?: string };
    const serve = (inUse: (request: Request, worker: object) => boolean, served = fixture) => {
      serveStreamingIndex({ ...served, open: 'warm', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }) });
      const Served = globalThis.Worker as unknown as new () => { onmessage?: (event: MessageEvent) => void; postMessage(msg: Request): void; terminate(): void };
      Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Served {
        override postMessage(msg: Request) {
          if (inUse(msg, this)) return queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, hit: false, inUse: true } })));
          if (msg.kind === 'checkWarm') holders.set(this, msg.key);
          super.postMessage(msg);
        }
        override terminate() { setTimeout(() => holders.delete(this), 150); super.terminate(); }
      } });
    };
    try {
      serve(({ kind }) => kind === 'checkWarm');
      assert.deepEqual([await load('taken'), shown], [['unbounded_already_open'], 0], 'nothing of it was drawn');
      serve(({ kind }) => kind === 'isInUse');
      assert.deepEqual([await load('retry'), useViewerStore.getState().models.has('taken'), shown], [['unbounded_already_open'], true, 0], 'refused before the reset');
      const locked = ({ kind, key }: Request, worker: object) =>
        (kind === 'isInUse' || kind === 'checkWarm') && [...holders].some(([holder, held]) => holder !== worker && held === key);
      serve(locked);
      assert.deepEqual([await load('first'), shown], [[], 1]);
      assert.deepEqual([await load('second'), shown], [[], 2], 'it replaces the one this tab has open, once that is closed');

      const other = await makeWarmFixture('other.ifc', 34), key = await streamingFileKey(fixture.file);
      serve(locked, other);
      assert.deepEqual([await load('other', other.file), shown], [[], 3]);
      holders.set({}, key); // another tab takes the first file, which this tab has just closed
      serve(locked);
      assert.deepEqual([await load('third'), [...useViewerStore.getState().models.keys()], shown], [['unbounded_already_open'], ['other'], 3], 'the open model stays');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

for (const [what, code, says, ask] of [
  ['never ends', 'unbounded_storage_check_failed', /could not be checked/, ({ onmessage }) => onmessage?.(new MessageEvent('message', { data: { alive: 30_000 } }))],
  ['fails', 'unbounded_storage_check_failed', /could not be checked/, ({ onmessage }) => onmessage?.(new MessageEvent('message', { data: { id: 1, ok: false, error: 'busy', name: 'NoModificationAllowedError' } }))],
  ['finds no room', 'unbounded_storage_full', /storage is full/, ({ onmessage }, id) => onmessage?.(new MessageEvent('message', { data: { id, ok: false, ...FULL } }))],
  ['has no worker', 'unbounded_storage_check_failed', /could not be checked/, ({ onerror }) => onerror?.(new ErrorEvent('error', { message: 'not loaded' }))],
  ['cannot be sent', 'unbounded_storage_check_failed', /could not be checked/, () => { throw new DOMException('not cloned', 'DataCloneError'); }],
] satisfies Array<[string, string, RegExp, (worker: { onmessage?: (event: MessageEvent) => void; onerror?: (event: ErrorEvent) => void }, id: number) => void]>) it(`offers a Retry when the first test of the storage ${what} (#14704)`, async () => {
  withWebGPU();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 80 * GIB, usage: 0 }) } });
  let asked = 0, stopped = 0;
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    onerror?: (event: ErrorEvent) => void;
    postMessage({ id }: { id: number }) { asked++; ask(this, id); }
    terminate() { stopped++; }
  } });
  setGlobalRendererRef({ current: readyRenderer });
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const run = harness();
    let ended = false;
    void run.load.finally(() => { ended = true; });
    for (let seconds = 0; !ended && seconds < 60; await setImmediate()) if (asked) { mock.timers.tick(5000); seconds += 5; }
    assert.deepEqual(run.errors.map(e => [e.code, e.retry]), [[code, undefined]]);
    assert.match(run.errors[0]!.message, says);
    // Only for want of space is the file looked up as well: it may be open already (#14916).
    assert.deepEqual([asked, stopped, run.settled(), run.begun()], [what === 'finds no room' ? 2 : 1, 1, 1, 0]);
  } finally {
    mock.timers.reset();
  }
});

for (const missing of ['OPFS worker', 'IFC scanner worker']) it(`never loads a file whole because the script of the ${missing} is missing (#14928)`, async (t) => {
  const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  t.after(__resetStaleDeploymentForTests);
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture('missing-script.ifc');
    serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }) });
    const Served = globalThis.Worker as unknown as new () => { postMessage(msg: { id?: number }): void; onerror?: (event: Event) => void };
    // The storage worker numbers its requests, the scanner does not. A browser fires a plain event for a 404.
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Served {
      override postMessage(msg: { id?: number }) {
        if ((msg.id !== undefined) === (missing === 'OPFS worker')) queueMicrotask(() => this.onerror?.(new Event('error')));
        else super.postMessage(msg);
      }
    } });
    setGlobalRendererRef({ current: makeStubRenderer(device).renderer });
    const errors: string[] = [];
    try {
      // The error card shows it, and a newer version is looked for. Never the ordinary load.
      await assert.rejects(loadUnboundedIfc({
        file: fixture.file, modelId: 'missing-script', signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
        begin: () => addStreamingModel('missing-script'), publish: () => {}, settle: () => {}, onError: message => { errors.push(message); },
      }), { message: translate('viewerShell.missingFile.message') });
      assert.deepEqual([errors, getToasts(), site.mock.callCount()], [[], [], 1]);
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});

it('never loads a file whole when the missing script is known before the browser fails to say how much room there is (#14928)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  t.after(__resetStaleDeploymentForTests);
  withWebGPU();
  setGlobalRendererRef({ current: readyRenderer });
  let asked = 0;
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}), estimate: () => { asked++; return new Promise(() => {}); } } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onerror?: (event: Event) => void;
    constructor() { queueMicrotask(() => this.onerror?.(new Event('error'))); }
    postMessage() {}
    terminate() {}
  } });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const run = harness(undefined, true);
    const ended = assert.rejects(run.load, { message: translate('viewerShell.missingFile.message') });
    for (let i = 0; !asked && i < 1000; i++) await setImmediate();
    assert.ok(asked);
    mock.timers.tick(30_000);
    await ended;
    assert.deepEqual([run.errors, getToasts(), run.begun()], [[], [], 0]);
  } finally {
    mock.timers.reset();
  }
});

for (const [why, prepare, says] of [
  ['the WebGPU view is missing', () => { Reflect.deleteProperty(navigator, 'gpu'); setGlobalRendererRef(null); }, /streams .*WebGPU 3D view.*whole file is loaded/],
  ['the storage cannot be used', () => serveRoom(undefined), /streams .*browser storage, which cannot be used.*whole file is loaded/],
  ['it is open already', async () => {
    const opfs = new MemoryOpfs();
    // Not through a client: that would count as this tab.
    const other = new MemoryStorageWorker(opfs), opened = new Promise<void>((done) => { other.onmessage = ({ data }) => { if (data.id === 1) done(); }; });
    other.postMessage({ id: 1, kind: 'beginCold', key: 'any key: the storage in memory has one folder', requiredBytes: 0 }, []);
    await opened;
    serveRoom({ quota: 80 * GIB, usage: 0 }, opfs);
  }, /streams .*already open in this tab or in another one.*whole file is loaded/],
  ['the storage is too small', () => serveRoom({ quota: 0.9 * GIB, usage: 0.7 * GIB }), /needs far less memory.*takes 512 MiB .* only use 205 MiB.*whole file is loaded/],
] as const) it(`says why a large file is loaded whole when ${why} (#14928)`, async () => {
  withWebGPU();
  setGlobalRendererRef({ current: readyRenderer });
  await prepare();
  const run = harness(undefined, true);
  assert.equal(await run.load, 'fallback');
  assert.deepEqual(run.errors, []);
  assert.equal(getToasts().length, 1);
  assert.match(getToasts()[0]!.message, says);
});

function serveRoom(room: { quota: number; usage: number } | undefined, opfs = new MemoryOpfs()) {
  Object.defineProperty(navigator, 'storage', { configurable: true, value: room && { getDirectory: async () => ({}), estimate: async () => room } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends MemoryStorageWorker { constructor() { super(opfs); } } });
}

for (const [what, value, code, retry, says] of [
  ['has no workers', undefined, 'unbounded_storage_unsupported', null, /cannot store the working files/],
  ['does not let one start', class { constructor() { throw new DOMException('blocked', 'SecurityError'); } }, 'unbounded_storage_check_failed', undefined, /could not be checked.*Try again/],
] as const) it(`names the storage when the browser ${what} (#14797)`, async () => {
  withWebGPU();
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value });
  setGlobalRendererRef({ current: readyRenderer });
  const run = harness();
  await run.load;
  assert.deepEqual(run.errors.map(e => [e.code, e.retry]), [[code, retry]]);
  assert.match(run.errors[0]!.message, says);
  assert.deepEqual([run.settled(), run.begun()], [1, 0]);
});

for (const [answer, persist] of [['refuses', async () => false], ['has not answered yet', () => new Promise<boolean>(() => {})]] as const) {
  it(`opens a 2 GiB file when the browser ${answer} to keep its storage (#14704)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture('two-gib.ifc', 33);
      // The scan never ends: only the start of the load matters here.
      serveStreamingIndex({ ...fixture, open: 'cold', lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }), release: new Promise(() => {}) });
      let asked = 0;
      Object.defineProperty(navigator, 'storage', { configurable: true, value: {
        getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * GIB, usage: 0 }), persist: () => { asked++; return persist(); },
      } });
      Object.defineProperty(fixture.file, 'size', { value: 2 * GIB });
      const { renderer } = makeStubRenderer(device);
      setGlobalRendererRef({ current: renderer });
      const abort = new AbortController();
      const errors: string[] = [];
      let failed = false;
      const load = loadUnboundedIfc({
        file: fixture.file, modelId: 'two-gib', signal: abort.signal, isCurrent: () => !abort.signal.aborted,
        begin: () => addStreamingModel('two-gib'), publish: () => {}, settle: () => {}, onError: message => { errors.push(message); },
      }).catch(() => { failed = true; });
      const model = () => useViewerStore.getState().models.get('two-gib');
      try {
        await waitFor(() => failed || errors.length > 0 || asked > 0 && model() !== undefined, 'the load starts');
        assert.deepEqual([failed, asked, errors], [false, 1, []]);
        assert.ok(model());
      } finally {
        abort.abort();
        await load;
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}

/** Two projects: metres, then `second` as the prefix of the metre. Both texts have one length. */
const twoProjects = (second: '.MILLI.' | '$') => ["ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
  ...[['1', '$'], ['2', second.padEnd(7)]].flatMap(([p, prefix]) => [
    `#${p}=IFCPROJECT('p${p}',$,'P',$,$,$,$,(),#${p}0);`, `#${p}0=IFCUNITASSIGNMENT((#${p}1));`,
    `#${p}1=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);`]), 'ENDSEC;END-ISO-10303-21;'].join('\n');

/** Stream a file of two projects as model `mixed`, from a cold scan or a saved index. */
async function withTwoProjects(
  open: 'cold' | 'warm', second: '.MILLI.' | '$', gates: { scout?: Promise<void>; release?: Promise<void>; lengthScale?: number },
  check: (streamed: { file: File; units: () => unknown; warnings: () => string[] }) => Promise<void>,
) {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
    const fixture = await makeWarmFixture(`mixed-${open}.ifc`, 21, twoProjects(second));
    const nodes = [1, 2].map((expressId) => (
      { expressId, kind: tree.SPATIAL_PROJECT, elevation: Number.NaN, name: 'P', parentId: 0, containedCount: 0 }));
    serveStreamingIndex({ ...fixture, lengthScale: 1, ...gates, open, nodes, spatialTree: tree.serializeSpatialTree({ nodes }), projectIds: [1, 2] });
    const { renderer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    const reset = () => {
      useViewerStore.getState().clearAllModels();
      for (const { id } of getToasts()) dismiss(id);
    };
    reset();
    try {
      await loadUnboundedIfc({
        file: fixture.file, modelId: 'mixed', signal: new AbortController().signal, isCurrent: () => true,
        begin: () => addStreamingModel('mixed'),
        publish: () => {}, settle: () => {}, onError: (message) => { assert.fail(message); },
      });
      await check({
        file: fixture.file,
        units: () => useViewerStore.getState().models.get('mixed')?.mixedProjectUnits,
        warnings: () => getToasts().map(({ message }) => message).filter((message) => /different length units/.test(message)),
      });
    } finally {
      reset();
    }
  });
}

const METRE_AND_MILLIMETRE = [{ kind: 'length', units: ['m', 'mm'], drawn: 'm' }];

for (const open of ['cold', 'warm'] as const) {
  it(`warns when a ${open} streaming open holds projects in metres and millimetres (#14566)`, () =>
    withTwoProjects(open, '.MILLI.', {}, async ({ units, warnings }) => {
      await waitFor(() => Array.isArray(units()) && warnings().length > 0, 'the projects are compared');
      assert.match(warnings()[0]!, /\(m, mm\).*in one unit \(m\)/);
      assert.deepEqual(units(), METRE_AND_MILLIMETRE);
    }));

  it(`names the unit a ${open} streaming open is drawn in, not the first project's (#14566)`, () =>
    withTwoProjects(open, '.MILLI.', { lengthScale: 0.001 }, async ({ units, warnings }) => {
      await waitFor(() => Array.isArray(units()) && warnings().length > 0, 'the projects are compared');
      assert.match(warnings()[0]!, /\(m, mm\).*in one unit \(mm\)/);
      assert.deepEqual(units(), [{ kind: 'length', units: ['m', 'mm'], drawn: 'mm' }]);
    }));

  it(`stays quiet when a ${open} streaming open holds two metre projects (#14566)`, () =>
    withTwoProjects(open, '$', {}, async ({ units, warnings }) => {
      // The comparison stores its result, empty or not.
      await waitFor(() => Array.isArray(units()), 'the projects are compared');
      assert.deepEqual(units(), []);
      assert.deepEqual(warnings(), []);
    }));
}

for (const [how, replace] of [
  ['closed and opened again', () => { useViewerStore.getState().removeModel('mixed'); addStreamingModel('mixed'); }],
  ['replaced in place', () => addStreamingModel('mixed')],
] as const) {
  it(`a slow read says nothing about a model that was ${how} under the same id (#14566)`, async () => {
    let release!: () => void, answer!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    await withTwoProjects('cold', '.MILLI.', { release: released }, async ({ file, units, warnings }) => {
      const slice = file.slice.bind(file);
      let asked = 0, served = 0;
      Object.defineProperty(file, 'slice', { value: (start?: number, end?: number) => ({
        arrayBuffer: async () => {
          asked++;
          await answered;
          const bytes = await slice(start, end).arrayBuffer();
          served++;
          return bytes;
        },
      }) });
      release();
      await waitFor(() => asked > 0, 'the projects are being read');
      replace();
      useViewerStore.getState().updateModel('mixed', { mixedProjectUnits: [] });
      answer();
      // Until the old loader has read all it wants.
      for (let quiet = 0; quiet < 20;) {
        const before = asked;
        await setImmediate();
        quiet = asked === before && served === asked ? quiet + 1 : 0;
      }
      assert.ok(served > 1, 'premise: the old loader read on after the replacement');
      assert.deepEqual(units(), [], 'the new model keeps its own report');
      assert.deepEqual(warnings(), []);
    });
  });
}

it('drops the warning when a stale saved index is rebuilt from a file whose projects now agree (#14566)', async () => {
  let scout!: () => void, release!: () => void;
  const gates = {
    scout: new Promise<void>((resolve) => { scout = resolve; }), release: new Promise<void>((resolve) => { release = resolve; }),
  };
  await withTwoProjects('warm', '.MILLI.', gates, async ({ file, units, warnings }) => {
    await waitFor(() => warnings().length > 0, 'the saved index warns');
    assert.deepEqual(units(), METRE_AND_MILLIMETRE);
    // The file on disk changes; the rebuild reads the new content.
    const changed = new Blob([new Uint8Array(55), twoProjects('$')]);
    assert.equal(changed.size, file.size);
    Object.defineProperty(file, 'slice', { value: (start?: number, end?: number) => changed.slice(start, end) });
    scout();
    await waitFor(() => useViewerStore.getState().models.get('mixed')?.cacheState === 'none', 'the rebuild has started');
    assert.equal(units(), undefined, 'the old result does not outlive its index');
    assert.deepEqual(warnings(), []);
    release();
    await waitFor(() => Array.isArray(units()), 'the new projects are compared');
    assert.deepEqual(units(), []);
    assert.deepEqual(warnings(), []);
  });
});

/** Serve an index with `tiles`, or the usual one with product 1 alone. The mesher finds every object far from the origin, and can't read `unreadable`. */
async function serveUnreadable({ unreadable, tiles, ...index }: Parameters<typeof serveStreamingIndex>[0] & { unreadable: number; tiles?: readonly UnboundedTileMeta[] }) {
  const { hashStripeSample } = await import('../../lib/unbounded/unbounded-stripe-hash.js');
  const stripeHashes = [hashStripeSample(new Uint8Array(await index.file.arrayBuffer()))], { warmPayload } = index, total = tiles?.reduce((sum, tile) => sum + tile.productCount, 0);
  serveStreamingIndex({ ...index, warmPayload: !tiles ? warmPayload : {
    ...warmPayload, tilesMetaBuf: serializeTilesMeta(tiles), manifest: { ...warmPayload.manifest, stripeHashes, tileCount: tiles.length, totalProducts: total! },
  } });
  const far = 1_000_000, Base = globalThis.Worker;
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Base {
    override postMessage(msg: { id?: number; kind?: string; tileId?: number; task?: { tileId: number; productIds: Uint32Array } }) {
      const reply = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      if (msg.kind === 'readTileProducts') {
        const { sampleProductId, productCount } = tiles?.[msg.tileId! - 1] ?? { sampleProductId: 1, productCount: 1 };
        reply({ id: msg.id, ok: true, productIds: Uint32Array.from({ length: productCount }, (_, i) => sampleProductId + i) });
      } else if (msg.kind === 'mesh') {
        const { tileId, productIds } = msg.task!, drawn = productIds.filter(id => id !== unreadable);
        reply({ kind: 'tile', heapBytes: 0, result: {
          missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: productIds.filter(id => id === unreadable),
          buffer: encodeTilePayload({
            tileId, originYup: [0, 0, 0], boundsMin: [far, 0, 0], boundsMax: [far + 1, 1, 1],
            productIds: drawn, productColors: new Uint32Array(drawn.length), opaquePages: [], transparentPages: [],
            prototypes: [], instancedGroups: [], flatTriangles: drawn.length, instanceCount: 0,
          }),
        } });
      } else super.postMessage(msg);
    }
  } });
}

for (const open of ['cold', 'warm'] as const) {
  it(`says in the model info how many objects cannot be shown, on a ${open} open, and again after the GPU was lost (#14800)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async (device) => {
      const tree = await import('../../lib/unbounded/unbounded-spatial-tree.js');
      const fixture = await makeWarmFixture(`unshown-${open}.ifc`, 100);
      // The saved index has ten tiles without a position. The search for them rests after eight that are out of view.
      const tiles = open === 'cold' ? undefined : Array.from({ length: 10 }, (_, i): UnboundedTileMeta => (
        { tileId: i + 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: 1 + 4 * i, productCount: 4, rgba8: 0, unplaced: true }));
      await serveUnreadable({ ...fixture, open, lengthScale: 1, nodes: [], spatialTree: tree.serializeSpatialTree({ nodes: [] }), unreadable: 1, tiles });
      const { renderer, layer, emitDeviceLost, setDevice } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      const panel = render(createElement(LoadedModelInfo));
      const says = () => [...panel.querySelectorAll('[data-unshown-objects] p')].map(line => line.textContent!.split(/ of this file| is not known/)[0]);
      let x = 0;
      const look = async () => {
        layer()!.onCameraFrame!([x++, 0, 0], 1, 800);
        await new Promise(resolve => setTimeout(resolve, 150));
      };
      const unread = 'So far, 1 object', all = open === 'cold' ? [unread] : [unread, 'The position of 8 objects'];
      try {
        await loadUnboundedIfc({
          file: fixture.file, modelId: 'info', signal: new AbortController().signal, isCurrent: () => true,
          // The counts are left over from an index of the file before it changed.
          begin: () => { addStreamingModel('info'); useViewerStore.getState().updateModel('info', { streamingUnshown: { undrawable: 7, unplaced: 7, uncertain: true } }); },
          publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
        });
        await waitFor(() => useViewerStore.getState().models.get('info')?.metadataLoadState === 'lazy', 'the index is installed');
        assert.deepEqual(says(), []);
        await look();
        await waitFor(() => says().length === all.length, 'the notice appears');
        assert.deepEqual(says(), all);
        emitDeviceLost();
        setDevice({ ...device, label: 'recovered' } as GPUDevice);
        markGlobalRendererConfigured(renderer);
        assert.ok(layer(), 'the new device has a layer');
        await look();
        assert.deepEqual(says(), all, 'the same objects are found again, and count once');
        await look();
        await waitFor(() => says().length === 1, 'the search finds the rest');
        assert.deepEqual(says(), [unread]);
      } finally {
        useViewerStore.getState().clearAllModels();
      }
      await waitFor(() => panel.querySelector('[data-unshown-objects]') === null, 'it goes away with the model');
    });
  });
}

it('opens the model on a cold scan and warns the user when repeated records could not be resolved (#14979)', async () => {
  withWebGPU();
  await withFakeGpuGlobals(async (device) => {
    const fixture = await makeWarmFixture('unresolved-dups.ifc', 100);
    const empty = new Uint32Array();
    const preamble = new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;");
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 ** 3, usage: 0 }), persist: async () => true },
    });
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage(msg: { id?: number; kind?: string }) {
          queueMicrotask(() => {
            if (msg.kind === 'probeSyncAccessHandle') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, supported: true } }));
            else if (msg.kind === 'checkWarm') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, hit: false } }));
            else if (msg.kind === 'beginCold') this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true, folder: 'm_test' } }));
            else if (msg.kind === 'scout') {
              this.onmessage?.(new MessageEvent('message', { data: {
                kind: 'scoutDone',
                scout: {
                  schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
                  blocks: fixture.blocks, preamble, firstProductIds: empty, repMapIds: empty,
                  voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
                  matKeys: empty, matVals: empty, typeKeys: empty, typeVals: empty,
                  window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
                },
              } }));
            } else if (msg.kind === 'scanFull') {
              this.onmessage?.(new MessageEvent('message', { data: { kind: 'scanBatch', batch: {}, bytesScanned: fixture.file.size, totalEntities: 1 } }));
              this.onmessage?.(new MessageEvent('message', { data: {
                kind: 'scanComplete',
                result: {
                  totalEntities: 1, oversizedIdCount: 0, truncatedRecordCount: 0, totalProducts: 0,
                  stripeHashes: ['0123456789abcdef'], knownRepMapIds: empty,
                  blocks: fixture.blocks, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1],
                  spatialTree: { nodes: [], truncated: false }, unresolvedDuplicates: true,
                },
              } }));
            } else this.onmessage?.(new MessageEvent('message', { data: { id: msg.id, ok: true } }));
          });
        }
        terminate() {}
      },
    });
    const { renderer } = makeStubRenderer(device);
    markGlobalRendererConfigured(renderer);
    setGlobalRendererRef({ current: renderer });
    useViewerStore.getState().clearAllModels();
    try {
      const outcome = await loadUnboundedIfc({
        file: fixture.file, modelId: 'unresolved-dups', signal: new AbortController().signal, isCurrent: () => true,
        begin: () => addStreamingModel('unresolved-dups'),
        publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
      });
      assert.equal(outcome, 'handled');
      await waitFor(() => useViewerStore.getState().models.get('unresolved-dups')?.metadataLoadState === 'lazy', 'index installed');
      const notice = translate('unboundedStreaming.warning.unresolvedDuplicates');
      assert.ok(getToasts().some(item => item.message === notice), 'user sees unresolved duplicates notice');
    } finally {
      useViewerStore.getState().clearAllModels();
    }
  });
});
