/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Source lifecycle across worker messages (#14144). A worker is reused across
 * loads and rebuilds its IfcAPI after traps and prewarm, so the installed file
 * must follow the load: reinstalled onto a fresh API, dropped at stream end and
 * on a different load, and replaced by a private copy after a SAB refusal.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => {
  const created: Array<{ sourceBytes?: number; sourceShared?: boolean }> = [];
  const control = { failNextConstruct: false };
  const installed: Uint8Array[] = [];
  const releases = vi.fn();
  // Contents installed at the moment each batch ran, so ordering is pinned.
  const batchSources: number[][] = [];
  const batches = vi.fn((): { length: number; geometryHashCount: number; free: () => void } => ({ length: 0, geometryHashCount: 0, free: releases }));
  class MockIfcAPI {
    state: { sourceBytes?: number; sourceShared?: boolean } = {};
    constructor() {
      if (control.failNextConstruct) { control.failNextConstruct = false; throw new Error('engine instantiation failed'); }
      created.push(this.state);
    }
    setSourceBytes(bytes: Uint8Array) {
      this.state.sourceBytes = bytes.byteLength;
      this.state.sourceShared = bytes.buffer instanceof SharedArrayBuffer;
      installed.push(bytes);
    }
    processGeometryBatchFromSource = (...args: unknown[]) => {
      batchSources.push(Array.from(installed.at(-1) ?? []));
      return (batches as (...a: unknown[]) => ReturnType<typeof batches>)(...args);
    };
    scanEntityIndexShardFromSource() {
      return { ids: new Uint32Array(), starts: new Uint32Array(), lengths: new Uint32Array(), classes: new Uint8Array(), handoff: 0 };
    }
    free() {}
  }
  return { created, control, installed, batches, batchSources, releases, MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: async () => undefined,
  initSync: () => undefined,
  setGeometryProgressCallback: () => undefined,
  IfcAPI: wasm.MockIfcAPI,
}));

const posted: Array<{ type: string }> = [];
let originalSelf: unknown;
let originalPostMessage: unknown;
let originalOnMessage: unknown;
let importCounter = 0;
const wasmModule = {} as WebAssembly.Module;

async function send(data: unknown): Promise<void> {
  (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  // A macrotask boundary drains every queued microtask the handler chained.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function patterned(byteLength: number, seed = 3): SharedArrayBuffer {
  const buffer = new SharedArrayBuffer(byteLength);
  new Uint8Array(buffer).forEach((_, i, bytes) => { bytes[i] = (i * 7 + seed) & 0xff; });
  return buffer;
}

function streamStart(sharedBuffer: ArrayBufferLike, sourceSessionId?: string) {
  return {
    type: 'stream-start', sharedBuffer, sourceSessionId,
    unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
  };
}

function scanShard(sharedBuffer: SharedArrayBuffer, sourceSessionId: string) {
  return { type: 'scan-shard', sharedBuffer, sourceSessionId, shardIndex: 0, rangeStart: 0, rangeEnd: sharedBuffer.byteLength };
}

beforeEach(async () => {
  wasm.created.length = 0;
  wasm.installed.length = 0;
  wasm.batchSources.length = 0;
  wasm.control.failNextConstruct = false;
  wasm.batches.mockReset();
  wasm.batches.mockImplementation(() => ({ length: 0, geometryHashCount: 0, free: wasm.releases }));
  wasm.releases.mockClear();
  posted.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const g = globalThis as Record<string, unknown>;
  originalSelf = g.self;
  originalPostMessage = g.postMessage;
  originalOnMessage = g.onmessage;
  g.self = globalThis;
  g.postMessage = (message: { type: string }) => { posted.push(message); };
  importCounter += 1;
  await import('./geometry.worker.js?source-lifecycle=' + importCounter);
});

afterEach(() => {
  vi.restoreAllMocks();
  const g = globalThis as Record<string, unknown>;
  if (originalSelf === undefined) delete g.self; else g.self = originalSelf;
  if (originalPostMessage === undefined) delete g.postMessage; else g.postMessage = originalPostMessage;
  // Importing the worker binds globalThis.onmessage (self aliases globalThis).
  if (originalOnMessage === undefined) delete g.onmessage; else g.onmessage = originalOnMessage;
});

it('#14144: a fresh IfcAPI receives the installed source again', async () => {
  await send({ type: 'init', wasmModule });
  await send(scanShard(new SharedArrayBuffer(64), 'file'));
  expect(wasm.created[0].sourceBytes).toBe(64);

  await send({ type: 'init', wasmModule });
  expect(wasm.created).toHaveLength(2);
  expect(wasm.created[1].sourceBytes).toBe(64);
});

it('#14144: stream end forgets the source so a later API starts empty', async () => {
  const file = new SharedArrayBuffer(64);
  await send({ type: 'init', wasmModule });
  await send(scanShard(file, 'file'));
  await send(streamStart(file, 'file'));
  // The same load keeps its source through stream-start: a fresh API still gets it.
  await send({ type: 'init', wasmModule });
  expect(wasm.created).toHaveLength(2);
  expect(wasm.created[1].sourceBytes).toBe(64);

  await send({ type: 'stream-end' });
  await send({ type: 'init', wasmModule });
  expect(wasm.created).toHaveLength(3);
  expect(wasm.created[2].sourceBytes).toBeUndefined();
});

it('#14144: a different load on a reused worker meshes from its own bytes', async () => {
  await send({ type: 'init', wasmModule });
  await send(scanShard(patterned(64, 1), 'first'));
  expect(wasm.installed.at(-1)?.byteLength).toBe(64);

  const second = patterned(32, 101);
  await send(streamStart(second, 'second'));
  await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 2) });

  expect(wasm.batches).toHaveBeenCalledTimes(1);
  // The batch itself ran against the second file's bytes, not installed after it.
  expect(wasm.batchSources).toEqual([Array.from(new Uint8Array(second))]);
  expect(wasm.installed.at(-1)?.byteLength).toBe(32);
  expect(wasm.created).toHaveLength(1);
});

it('#14144: a refused SAB view is reinstalled from a private copy before the retry', async () => {
  wasm.batches.mockImplementation(() => {
    if (wasm.installed.at(-1)?.buffer instanceof SharedArrayBuffer) throw new TypeError('shared view refused');
    return { length: 0, geometryHashCount: 0, free: wasm.releases };
  });
  await send({ type: 'init', wasmModule });
  const file = patterned(32);
  await send(streamStart(file));
  await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 2) });

  expect(wasm.installed).toHaveLength(2);
  expect(wasm.installed[0].buffer).toBeInstanceOf(SharedArrayBuffer);
  expect(wasm.installed[1].buffer).toBeInstanceOf(ArrayBuffer);
  // The private copy carries the file's bytes, not a blank allocation.
  expect(Array.from(wasm.installed[1])).toEqual(Array.from(new Uint8Array(file)));
  expect(wasm.batches).toHaveBeenCalledTimes(2);
  expect(wasm.releases).toHaveBeenCalledTimes(1);
  expect(wasm.created).toHaveLength(1);
  expect(posted.map(({ type }) => type)).not.toContain('error');
});

it('#14144 (fault injection): an API rebuilt during the copy retry is given the copy, not the refused SAB view', async () => {
  // The SAB fallback hands the copy to prepass.invalidate(). While the API
  // survives, that is redundant: the retry's install(api, localBytes) passes
  // the copy itself. It matters only if the retry must rebuild the API, which
  // installs prepass.bytes. Today nothing reaches that: wasm init is cached,
  // IfcAPI::new() is infallible, and traps skip the fallback. So an ordinary
  // construction failure after a trap split is injected here, to guard the
  // invariant against a future fallible ensureInit().
  wasm.batches.mockImplementationOnce(() => {
    throw Object.assign(new Error('unreachable'), { name: 'RuntimeError' });
  });
  await send({ type: 'init', wasmModule });
  const file = patterned(32);
  await send(streamStart(file));
  wasm.control.failNextConstruct = true;
  await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 2, 2, 2, 2) });

  expect(wasm.created).toHaveLength(2);
  expect(wasm.created[1].sourceShared).toBe(false);
  expect(wasm.installed.at(-1)?.buffer).toBeInstanceOf(ArrayBuffer);
  expect(Array.from(wasm.installed.at(-1)!)).toEqual(Array.from(new Uint8Array(file)));
});
