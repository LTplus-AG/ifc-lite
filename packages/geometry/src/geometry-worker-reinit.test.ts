/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A prewarmed worker (#7036) receives `init` twice: once when it is spawned
 * ahead of the load, and again from the load that leases it (with that load's
 * own toggles after it). The second init must free the first IfcAPI handle,
 * not leak it in the worker's never-shrinking wasm heap, and the new handle
 * must carry the settings replayed onto it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => {
  const created: Array<{ freed: boolean; mergeLayers?: boolean; sourceBytes?: number; sparsePreambleBytes?: number }> = [];
  const installs = vi.fn();
  const releases = vi.fn();
  const batches = vi.fn(() => ({ length: 0, geometryHashCount: 0, free: releases }));
  class MockIfcAPI {
    state: (typeof created)[number] = { freed: false };
    constructor() { created.push(this.state); }
    setMergeLayers(on: boolean) { this.state.mergeLayers = on; }
    setSourceBytes(bytes: Uint8Array) { this.state.sourceBytes = bytes.byteLength; installs(bytes); }
    processGeometryBatchFromSource = batches;
    scanEntityIndexShardFromSource() {
      return { ids: new Uint32Array(), starts: new Uint32Array(), lengths: new Uint32Array(), classes: new Uint8Array(), handoff: 0 };
    }
    sparseBegin(preamble: Uint8Array) { this.state.sparsePreambleBytes = preamble.byteLength; }
    sparseSetInverseEdges() {}
    sparseStats() { return Float64Array.of(0); }
    free() { this.state.freed = true; }
  }
  return { created, MockIfcAPI, installs, batches, releases, init: vi.fn(async () => undefined), initSync: vi.fn() };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasm.init,
  initSync: wasm.initSync,
  setGeometryProgressCallback: () => undefined,
  IfcAPI: wasm.MockIfcAPI,
}));

vi.mock('./worker-sparse-prepass.js', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

let originalSelf: unknown;
let originalPostMessage: unknown;
let importCounter = 0;

async function send(data: unknown): Promise<void> {
  (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(async () => {
  wasm.created.length = 0;
  const g = globalThis as Record<string, unknown>;
  originalSelf = g.self;
  originalPostMessage = g.postMessage;
  g.self = globalThis;
  g.postMessage = () => undefined;
  importCounter += 1;
  await import('./geometry.worker.js?reinit=' + importCounter);
});

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  if (originalSelf === undefined) delete g.self; else g.self = originalSelf;
  if (originalPostMessage === undefined) delete g.postMessage; else g.postMessage = originalPostMessage;
});

describe('geometry.worker.ts re-init on a prewarmed worker (#7036)', () => {
  it('frees the previous IfcAPI and replays this load\'s settings onto the new one', async () => {
    const module = {} as WebAssembly.Module;
    await send({ type: 'init', wasmModule: module });
    await send({ type: 'set-merge-layers', enabled: false });
    await send({ type: 'set-merge-layers', enabled: true }); // the leasing load's toggle, before its init
    await send({ type: 'init', wasmModule: module });
    expect(wasm.created).toHaveLength(2);
    expect(wasm.created[0].freed).toBe(true);
    expect(wasm.created[1].freed).toBe(false);
    expect(wasm.created[1].mergeLayers).toBe(true);
  });
});

it('#11478: a fresh sparse API restores its arena without replaying a cached file', async () => {
  const wasmModule = {} as WebAssembly.Module;
  const sharedBuffer = new SharedArrayBuffer(64);
  const sourceSessionId = 'file';
  await send({ type: 'init', wasmModule });
  await send({ type: 'scan-shard', sharedBuffer, sourceSessionId, shardIndex: 0, rangeStart: 0, rangeEnd: 64 });
  expect(wasm.created[0].sourceBytes).toBe(64);

  await send({
    type: 'set-sparse-source', sharedBuffer, preamble: Uint8Array.of(1, 2, 3), budgetBytes: 64,
    inverseTargets: new Uint32Array(), inverseReferrers: new Uint32Array(),
    indexIds: new Uint32Array(), indexStarts: new Uint32Array(), indexLengths: new Uint32Array(),
  });
  await send({ type: 'init', wasmModule });

  expect(wasm.created).toHaveLength(2);
  expect(wasm.created[1].sparsePreambleBytes).toBe(3);
  expect(wasm.created[1].sourceBytes).toBeUndefined();
});

it('#13010: a missing sparse pre-pass chunk requests a whole-file restart', async () => {
  const postMessage = vi.fn();
  globalThis.postMessage = postMessage;
  await send({ type: 'init', wasmModule: {} as WebAssembly.Module });
  await send({ type: 'prepass-streaming-sparse' });
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
    type: 'prepass-stream',
    event: { type: 'sparse-facts', unsupported: expect.stringContaining('sparse pre-pass module unavailable') },
  }));
  expect(postMessage.mock.calls.map(([message]) => message.type)).not.toContain('error');
});

it('#13916: two private-source chunks share one install and release both collections', async () => {
  wasm.installs.mockClear();
  wasm.batches.mockClear();
  wasm.releases.mockClear();
  const bytes = Uint8Array.of(1, 2, 3, 4);
  await send({ type: 'init', wasmModule: bytes });
  await send({
    type: 'stream-start', sharedBuffer: bytes.buffer,
    unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
  });
  await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 2) });
  await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(2, 2, 4) });
  expect(wasm.initSync).toHaveBeenCalledWith({ module: bytes });
  expect(wasm.installs).toHaveBeenCalledExactlyOnceWith(bytes);
  expect(wasm.batches).toHaveBeenCalledTimes(2);
  expect(wasm.releases).toHaveBeenCalledTimes(2);
});
