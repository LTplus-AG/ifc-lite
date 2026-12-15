/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemeshClient } from './remesh-client.js';
import { WASM_PANIC_STASH_KEY } from '../wasm-panic-forward.js';
import type { RemeshConfig } from './remesh-core.js';
import type { RemeshWorkerInbound, RemeshWorkerOutbound } from './remesh-protocol.js';

const faults = vi.hoisted(() => ({ init: false, ordinary: false, instances: 0, request: true, config: false, cleanup: false, clear: false, omitLocation: false, message: 'unreachable' }));
const LOCATION = 'rust/geometry/src/example.rs:42:9';
vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: async () => { if (faults.init) trap(); },
  initSync: () => { if (faults.init) trap(); },
  IfcAPI: class {
    private poisoned = false;
    constructor() { faults.instances++; }
    setMergeLayers() { if (faults.config) trap(); }
    setTessellationQuality() {}
    setSkipSmallCuts() {}
    setRectParamFastPath() {}
    buildPrePassOnce() {
      if (this.poisoned) throw new WebAssembly.RuntimeError('poisoned API reused');
      if (faults.ordinary) throw new Error('malformed buffer');
      if (faults.request) trap();
      return { jobs: new Uint32Array(), styleIds: new Uint32Array(), styleColors: new Uint8Array() };
    }
    clearPrePassCache() {
      if (!faults.clear) return;
      this.poisoned = true;
      (self as unknown as Record<string, unknown>)[WASM_PANIC_STASH_KEY] = {
        location: 'clear-cache.rs:98:1', at: Date.now(),
      };
      throw new WebAssembly.RuntimeError('clear cache unreachable');
    }
    free() {
      if (!faults.cleanup) return;
      (self as unknown as Record<string, unknown>)[WASM_PANIC_STASH_KEY] = {
        location: 'cleanup.rs:99:1', at: Date.now(),
      };
      throw new WebAssembly.RuntimeError('cleanup unreachable');
    }
  },
}));

function trap(): never {
  if (!faults.omitLocation) {
    (self as unknown as Record<string, unknown>)[WASM_PANIC_STASH_KEY] = {
      location: LOCATION, at: Date.now(),
    };
  }
  throw new WebAssembly.RuntimeError(faults.message);
}

const CONFIG: RemeshConfig = {
  mergeLayers: false, tessellationQuality: null, skipSmallCuts: false, rectParamFastPath: true,
};
const mainRealm = globalThis as Record<string, unknown>;

afterEach(() => {
  delete mainRealm[WASM_PANIC_STASH_KEY];
  faults.init = false;
  faults.ordinary = false;
  faults.instances = 0;
  faults.request = true;
  faults.config = false;
  faults.cleanup = false;
  faults.clear = false;
  faults.omitLocation = false;
  faults.message = 'unreachable';
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Run the actual worker handler against a separate realm object. Only the
 * wasm boundary is fault-injected; message construction and client routing
 * are production code. Regression diagnostic coverage for #6555. */
async function harness() {
  const sent: RemeshWorkerOutbound[] = [];
  const clientListeners = new Set<(event: MessageEvent<RemeshWorkerOutbound>) => void>();
  const clientWorker = {
    addEventListener(type: string, listener: (event: MessageEvent<RemeshWorkerOutbound>) => void) {
      if (type === 'message') clientListeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: MessageEvent<RemeshWorkerOutbound>) => void) {
      if (type === 'message') clientListeners.delete(listener);
    },
    terminate: vi.fn(),
    postMessage(message: RemeshWorkerInbound) {
      workerRealm.onmessage?.({ data: message } as MessageEvent<RemeshWorkerInbound>);
    },
  };
  const workerRealm = {
    onmessage: null as ((event: MessageEvent<RemeshWorkerInbound>) => void) | null,
    postMessage(message: RemeshWorkerOutbound) {
      sent.push(message);
      for (const listener of clientListeners) listener({ data: message } as MessageEvent<RemeshWorkerOutbound>);
    },
  };
  vi.stubGlobal('self', workerRealm);
  await import('./remesh.worker.js');
  return {
    sent, workerRealm,
    start: () => RemeshClient.create(CONFIG, {
      createWorker: () => clientWorker as unknown as Worker,
    }),
  };
}

describe('remesh panic attribution (#6555)', () => {
  it('preserves the Rust source location across an initialization trap', async () => {
    faults.init = true;
    const h = await harness();
    await expect(h.start()).rejects.toThrow('unreachable');
    expect(h.sent.at(-1)).toMatchObject({ type: 'init-error', wasmPanicLocation: LOCATION });
    expect(mainRealm[WASM_PANIC_STASH_KEY]).toMatchObject({ location: LOCATION });
    expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
  });

  it.each(['remesh', 'style-wire'] as const)('forwards and consumes a %s panic before rejecting', async (type) => {
    const h = await harness();
    const client = await h.start();
    try {
      const pending = type === 'style-wire'
        ? client.styleWire(new Uint8Array(8))
        : client.remesh({
          buffer: new Uint8Array(8), targets: Uint32Array.of(1),
          frame: { x: 0, y: 0, z: 0, needsShift: false },
          styleIds: new Uint32Array(), styleColors: new Uint8Array(),
        });
      await expect(pending).rejects.toThrow('unreachable');
      expect(h.sent.at(-1)).toMatchObject({ type: 'error', wasmPanicLocation: LOCATION });
      expect(mainRealm[WASM_PANIC_STASH_KEY]).toMatchObject({ location: LOCATION });
      expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it.each(['remesh', 'style-wire'] as const)('preserves the primary %s trap when cache cleanup also traps', async (type) => {
    faults.clear = true;
    faults.cleanup = true;
    const h = await harness();
    const client = await h.start();
    try {
      const pending = type === 'style-wire'
        ? client.styleWire(new Uint8Array(8))
        : client.remesh({
          buffer: new Uint8Array(8), targets: Uint32Array.of(1),
          frame: { x: 0, y: 0, z: 0, needsShift: false },
          styleIds: new Uint32Array(), styleColors: new Uint8Array(),
        });
      await expect(pending).rejects.toThrow('Re-mesh failed: unreachable');
      expect(h.sent.at(-1)).toMatchObject({ wasmPanicLocation: LOCATION });
      expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it('drains a suppressed config failure and its cleanup before a later bare trap', async () => {
    const h = await harness();
    const client = await h.start();
    try {
      faults.config = true;
      faults.cleanup = true;
      client.setConfig(CONFIG);
      for (let i = 0; i < 30; i++) await Promise.resolve();
      expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
      faults.config = false;
      faults.omitLocation = true;
      await expect(client.styleWire(new Uint8Array(8))).rejects.toThrow('unreachable');
      expect(mainRealm[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it.each(['remesh', 'style-wire'] as const)('rebuilds after an ordinary %s failure whose cleanup trapped (#6555)', async (type) => {
    const h = await harness();
    const client = await h.start();
    const send = () => type === 'style-wire'
      ? client.styleWire(new Uint8Array(8))
      : client.remesh({
        buffer: new Uint8Array(8), targets: Uint32Array.of(1),
        frame: { x: 0, y: 0, z: 0, needsShift: false },
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      });
    try {
      faults.ordinary = true;
      faults.clear = true;
      await expect(send()).rejects.toThrow('Re-mesh failed: malformed buffer');
      expect(mainRealm[WASM_PANIC_STASH_KEY]).toBeUndefined();
      faults.ordinary = false;
      faults.clear = false;
      faults.request = false;
      const result = await send();
      expect(result).toMatchObject(type === 'style-wire'
        ? { styleIds: new Uint32Array(), styleColors: new Uint8Array() }
        : { meshes: [], csgFailures: 0 });
      expect(faults.instances).toBe(2);
      expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it('reports a cache-cleanup trap when the operation itself succeeded', async () => {
    faults.request = false;
    faults.clear = true;
    const h = await harness();
    const client = await h.start();
    try {
      await expect(client.styleWire(new Uint8Array(8))).rejects.toThrow('clear cache unreachable');
      expect(h.sent.at(-1)).toMatchObject({ wasmPanicLocation: 'clear-cache.rs:98:1' });
    } finally {
      client.dispose();
    }
  });

  it('keeps the original config panic when freeing the new handle also traps', async () => {
    faults.config = true;
    faults.cleanup = true;
    const h = await harness();
    await expect(h.start()).rejects.toThrow('unreachable');
    expect(h.sent.at(-1)).toMatchObject({ type: 'init-error', wasmPanicLocation: LOCATION });
    expect((h.workerRealm as Record<string, unknown>)[WASM_PANIC_STASH_KEY]).toBeUndefined();
  });

  it('does not reuse a cleanup panic for a later bare request trap', async () => {
    faults.cleanup = true;
    const h = await harness();
    const client = await h.start();
    try {
      await expect(client.styleWire(new Uint8Array(8))).rejects.toThrow('unreachable');
      expect(h.sent.at(-1)).toMatchObject({ wasmPanicLocation: LOCATION });
      delete mainRealm[WASM_PANIC_STASH_KEY];
      faults.omitLocation = true;
      await expect(client.styleWire(new Uint8Array(8))).rejects.toThrow('unreachable');
      expect(h.sent.at(-1)?.type).toBe('error');
      expect(h.sent.at(-1)).not.toHaveProperty('wasmPanicLocation', 'cleanup.rs:99:1');
      expect(mainRealm[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it('does not attribute a non-trap request error to a leftover Rust panic', async () => {
    faults.message = 'network is unreachable';
    const h = await harness();
    const client = await h.start();
    try {
      await expect(client.styleWire(new Uint8Array(8))).rejects.toThrow('network is unreachable');
      expect(mainRealm[WASM_PANIC_STASH_KEY]).toBeUndefined();
    } finally {
      client.dispose();
    }
  });
});

// Sibling of the realm checks in ../realm-host-events.test.ts (#13378); it lives here for this harness,
// whose successful style-wire reply carries real buffers on its transfer list.
describe('remesh worker posts', () => {
  it('hands each post and its transfer list to self.postMessage, with self as receiver', async () => {
    faults.request = false;
    const h = await harness();
    const postMessage = vi.spyOn(h.workerRealm, 'postMessage');
    const client = await h.start();
    try {
      await client.styleWire(new Uint8Array(8));
      const calls: unknown[][] = postMessage.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual([{ type: 'ready' }, []]);
      const reply = h.sent[1];
      if (reply?.type !== 'style-wire') throw new Error(`expected a style-wire reply, got ${reply?.type}`);
      const { styleIds, styleColors, materialElementIds, materialColorCounts, materialColors } = reply.wire;
      const expected = [styleIds, styleColors, materialElementIds, materialColorCounts, materialColors].map((view) => view.buffer);
      const [message, transfer] = calls[1];
      expect(message).toBe(reply);
      if (!Array.isArray(transfer)) throw new Error('style-wire reply posted without a transfer list');
      expect(transfer).toHaveLength(expected.length);
      expected.forEach((buffer, i) => expect(transfer[i]).toBe(buffer));
      for (const receiver of postMessage.mock.contexts) expect(receiver).toBe(h.workerRealm);
    } finally {
      client.dispose();
    }
  });

  it('answers on the realm it was loaded into, after a second worker realm takes over self', async () => {
    const realm = () => {
      const posted: unknown[] = [];
      return {
        posted,
        onmessage: null as ((event: MessageEvent<RemeshWorkerInbound>) => void) | null,
        postMessage(message: unknown) { posted.push(message); },
      };
    };
    const first = realm();
    vi.stubGlobal('self', first);
    await import('./remesh.worker.js');
    const second = realm();
    vi.stubGlobal('self', second);
    vi.resetModules();
    await import('./remesh.worker.js');

    first.onmessage?.({ data: { type: 'init', config: CONFIG } } as MessageEvent<RemeshWorkerInbound>);
    await vi.waitFor(() => expect(first.posted.length + second.posted.length).toBe(1));
    expect(first.posted).toEqual([{ type: 'ready' }]);
    expect(second.posted).toEqual([]);
  });
});
