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
    // Reaches the free-tile-layer guard on the replacement renderer, NOT "WebGPU is unavailable for local streaming".
    await assert.rejects(load, /free WebGPU tile layer/);
    assert.equal(begun, 1);
    assert.equal(freshExternalLayerChecked, 1);
    assert.deepEqual(errors, []);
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
