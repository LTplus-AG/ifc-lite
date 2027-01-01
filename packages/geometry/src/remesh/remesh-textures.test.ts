/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The re-mesh worker loads the raster decoder before it meshes a target with
 * an `IfcBlobTexture` (#16045). The real worker handler runs here; the engine
 * is scripted and decodes only once `initExtras` has resolved, like the core
 * bundle in a browser.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemeshRequest, RemeshResult } from './remesh-core.js';
import type { RemeshWorkerInbound, RemeshWorkerOutbound } from './remesh-protocol.js';

const engine = vi.hoisted(() => ({
  calls: [] as string[],
  textured: true,
  decoderReady: false,
  load: (): Promise<void> => Promise.resolve(),
}));

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: async () => {},
  initSync: () => {},
  initExtras: () => {
    engine.calls.push('load');
    return engine.load().then(() => { engine.decoderReady = true; });
  },
  IfcAPI: class {
    setMergeLayers(on: boolean) { engine.calls.push(`mergeLayers=${on}`); }
    setTessellationQuality() {}
    setSkipSmallCuts() {}
    setRectParamFastPath() {}
    setComputeGeometryHashes() {}
    buildPrePassOnce() {
      engine.calls.push('prepass');
      return {
        jobs: Uint32Array.of(7, 0, 10), totalJobs: 1, unitScale: 1, needsShift: false,
        voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
        ...(engine.textured ? { hasBlobTexture: true } : {}),
      };
    }
    processGeometryBatch() {
      engine.calls.push(engine.decoderReady ? 'batch with decoder' : 'batch without decoder');
      return { length: 0, diagnostics: { totalCsgFailures: 0 }, free: () => {} };
    }
    clearPrePassCache() { engine.calls.push('clear'); }
    free() {}
  },
}));

const CONFIG = { mergeLayers: false, tessellationQuality: null, skipSmallCuts: false, rectParamFastPath: true };
const REQUEST: RemeshRequest = {
  buffer: new Uint8Array(8), targets: Uint32Array.of(7), frame: { x: 0, y: 0, z: 0, needsShift: false },
  styleIds: new Uint32Array(), styleColors: new Uint8Array(),
};

/** The worker module on its own realm: `send` posts, `answer` resolves with the reply to one request. */
async function startWorker() {
  const waiting = new Map<number, (result: RemeshResult) => void>();
  let ready!: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; });
  const realm = {
    onmessage: null as ((event: MessageEvent<RemeshWorkerInbound>) => void) | null,
    postMessage(message: RemeshWorkerOutbound) {
      if (message.type === 'ready') ready();
      if (message.type === 'result') waiting.get(message.requestId)?.(message.result);
    },
  };
  vi.stubGlobal('self', realm);
  vi.resetModules();
  await import('./remesh.worker.js');
  const send = (data: RemeshWorkerInbound) => realm.onmessage!({ data } as MessageEvent<RemeshWorkerInbound>);
  let nextId = 0;
  const remesh = (request: RemeshRequest = REQUEST) => new Promise<RemeshResult>((resolve) => {
    waiting.set(++nextId, resolve);
    send({ type: 'remesh', requestId: nextId, request });
  });
  send({ type: 'init', config: CONFIG });
  await started;
  engine.calls.length = 0;
  return { send, remesh };
}

describe('re-meshing an element with an IfcBlobTexture (#16045)', () => {
  beforeEach(() => {
    engine.textured = true;
    engine.decoderReady = false;
    engine.load = () => Promise.resolve();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('meshes only after the decoder is loaded, holds no cache meanwhile, and loads it once', async () => {
    const worker = await startWorker();
    await worker.remesh();
    expect(engine.calls).toEqual(['prepass', 'clear', 'load', 'prepass', 'batch with decoder', 'clear']);

    engine.calls.length = 0;
    await worker.remesh();
    expect(engine.calls).toEqual(['prepass', 'batch with decoder', 'clear']);
  });

  it('keeps later messages waiting behind the load, in order', async () => {
    let finish!: () => void;
    engine.load = () => new Promise((resolve) => { finish = resolve; });
    const worker = await startWorker();
    const answer = worker.remesh();
    worker.send({ type: 'config', config: { ...CONFIG, mergeLayers: true } });
    await vi.waitFor(() => expect(engine.calls).toContain('load'));
    expect(engine.calls).toEqual(['prepass', 'clear', 'load']);
    finish();
    await answer;
    await vi.waitFor(() => expect(engine.calls.at(-1)).toBe('mergeLayers=true'));
    expect(engine.calls.slice(3)).toEqual(['prepass', 'batch with decoder', 'clear', 'mergeLayers=true']);
  });

  it('loads the decoder for `with-meshes`, whose meshes are drawn', async () => {
    const worker = await startWorker();
    await worker.remesh({ ...REQUEST, geometryEvidence: 'with-meshes' });
    expect(engine.calls).toEqual(['prepass', 'clear', 'load', 'prepass', 'batch with decoder', 'clear']);
  });

  it.each(['only', 'source-meshes'] as const)('never loads the decoder for a `%s` comparison', async (geometryEvidence) => {
    const worker = await startWorker();
    await worker.remesh({ ...REQUEST, geometryEvidence });
    expect(engine.calls).toEqual(['prepass', 'batch without decoder', 'clear']);
  });

  it('never loads the decoder for an element without such a texture', async () => {
    const worker = await startWorker();
    engine.textured = false;
    await worker.remesh();
    expect(engine.calls).toEqual(['prepass', 'batch without decoder', 'clear']);
  });

  it('still answers with the element when the decoder cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    engine.load = () => Promise.reject(new Error('offline'));
    const worker = await startWorker();
    await worker.remesh();
    expect(engine.calls).toEqual(['prepass', 'clear', 'load', 'prepass', 'batch without decoder', 'clear']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('stops waiting before the client would give up on the worker, once for all edits', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let finish!: () => void;
    engine.load = () => new Promise((resolve) => { finish = resolve; });
    const worker = await startWorker();
    vi.useFakeTimers();
    const answer = worker.remesh();
    const queued = worker.remesh();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(engine.calls).toEqual(['prepass', 'clear', 'load']);
    await vi.advanceTimersByTimeAsync(1);
    await answer;
    expect(engine.calls.slice(3, 6)).toEqual(['prepass', 'batch without decoder', 'clear']);

    await vi.advanceTimersByTimeAsync(1);
    await queued;
    expect(engine.calls.slice(6)).toEqual(['prepass', 'clear', 'prepass', 'batch without decoder', 'clear']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/did not load within 10000 ms/);

    finish();
    await vi.advanceTimersByTimeAsync(0);
    engine.calls.length = 0;
    await worker.remesh();
    expect(engine.calls).toEqual(['prepass', 'batch with decoder', 'clear']);
  });
});
