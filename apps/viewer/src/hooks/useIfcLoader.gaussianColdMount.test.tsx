/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A capture opened on a cold viewer (#14218): the load itself mounts the viewport,
 * so the renderer registers after the loader first looks for it.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { gaussianPly, gaussianTestRenderer, installInThreadGaussianWorker, setGaussianBuild } from '@/test/gaussian-loader-harness';
import { loadGaussianCapture } from './ingest/gaussianLoad.js';
import { useIfcLoader } from './useIfcLoader.js';
import { retryWebGPU } from './useWebGPU.js';

const gpuProperty = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const capture = () => gaussianPly('capture.ply', [[0, 0, 0], [1, 2, 3]]);
const setGpu = (value: object) => Object.defineProperty(navigator, 'gpu', { configurable: true, value });
let worker: ReturnType<typeof installInThreadGaussianWorker>;
let restoreBuild: () => void;

function reset() {
  setGlobalRendererRef(null);
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  modelIndices(new Map());
}

beforeEach(() => {
  restoreBuild = setGaussianBuild(undefined);
  reset();
  worker = installInThreadGaussianWorker();
});

afterEach(() => {
  reset();
  worker.restore();
  restoreBuild();
  if (gpuProperty) Object.defineProperty(navigator, 'gpu', gpuProperty);
  else Reflect.deleteProperty(navigator, 'gpu');
});

/** A load that hangs fails its test: the timer keeps node from cancelling the whole file instead. */
async function ended<T>(load: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the load never ended')), 10_000); });
  try { return await Promise.race([load, hung]); } finally { clearTimeout(timer); }
}

/** The capture loader on its own, recording every call that reaches the load UI. */
function start(signal = new AbortController().signal, onBegin = () => {}) {
  const codes: string[] = [], messages: string[] = [];
  const calls = { settled: 0, begun: 0 };
  const started = performance.now();
  const outcome = ended(loadGaussianCapture({
    file: capture(), admission: { kind: 'capture', format: 'gaussian-ply', count: 2, shDegree: 0 },
    target: { kind: 'primary' }, modelId: 'cold', signal, isCurrent: () => !signal.aborted,
    begin: () => { calls.begun++; onBegin(); }, settleLoadUi: () => { calls.settled++; },
    showLoadError: (message, code) => { codes.push(code); messages.push(message); },
    finalize: async () => { assert.fail('no capture may be published'); },
  }));
  return { outcome, codes, messages, calls, elapsed: () => performance.now() - started };
}

it('loads a capture whose renderer registers after the load starts', async () => {
  let loader: ReturnType<typeof useIfcLoader> | null = null;
  function Probe() { loader = useIfcLoader(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
  const { renderer } = gaussianTestRenderer();
  const gpu = {};
  // The viewport mounts only once the loader has found no renderer and asks whether one can come.
  let mounted = false;
  Object.defineProperty(navigator, 'gpu', { configurable: true, get() {
    if (!mounted) setTimeout(() => setGlobalRendererRef({ current: renderer as Renderer }), 20);
    mounted = true;
    return gpu;
  } });
  const started = performance.now();
  try {
    await act(async () => { await loader!.loadFile(capture(), { kind: 'federated', modelId: 'cold' }); });
    const state = useViewerStore.getState();
    assert.equal(state.models.get('cold')?.gaussianSplat?.count, 2, String(state.error));
    assert.equal(renderer.gaussianSplats.getStats().assets, 1);
    assert.ok(mounted, 'the loader waited for the viewport');
    assert.ok(performance.now() - started < 20_000, 'the wait ends when the renderer registers, not at its time limit');
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('refuses at once when the browser has no WebGPU', async () => {
  Reflect.deleteProperty(navigator, 'gpu');
  const run = start();
  assert.equal(await run.outcome, 'failed');
  assert.deepEqual(run.codes, ['gaussian_webgpu_unavailable']);
  assert.deepEqual(run.calls, { settled: 1, begun: 0 });
  assert.equal(worker.stats.created, 0);
});

it('stops waiting when the WebGPU probe finds no adapter', async () => {
  setGpu({ requestAdapter: async () => null });
  const run = start();
  setTimeout(() => { void retryWebGPU(); }, 20);
  assert.equal(await run.outcome, 'failed');
  assert.ok(run.elapsed() < 5000, 'the wait ends with the probe, not at its time limit');
  assert.deepEqual(run.codes, ['gaussian_webgpu_unavailable']);
  assert.deepEqual(run.calls, { settled: 1, begun: 0 });
});

it('reports a renderer that never starts as unavailable, not as missing WebGPU', async (t) => {
  setGpu({});
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 10_000)); // each look at the clock passes 10 s
  const run = start();
  assert.equal(await run.outcome, 'failed');
  assert.deepEqual(run.codes, ['gaussian_renderer_initializing']);
  assert.deepEqual(run.calls, { settled: 1, begun: 0 });
});

it('ends a cancelled wait without a refusal', async () => {
  setGpu({});
  const abort = new AbortController();
  const run = start(abort.signal);
  setTimeout(() => abort.abort(), 20);
  assert.equal(await run.outcome, 'cancelled');
  assert.ok(run.elapsed() < 5000, 'the wait ends with the load, not at its time limit');
  assert.deepEqual(run.codes, []);
  assert.deepEqual(run.calls, { settled: 0, begun: 0 });
});

/** A real renderer whose real `init()` hangs: the browser never answers `requestDevice` (#14242). */
function hungRenderer() {
  setGpu({
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({ features: new Set(), limits: {}, info: {}, requestDevice: () => new Promise(() => {}) }),
  });
  const { renderer } = gaussianTestRenderer();
  // The harness stubs readiness because it never runs `init()`; here the renderer's own applies.
  Reflect.deleteProperty(renderer, 'isReady');
  Reflect.deleteProperty(renderer, 'whenReady');
  void renderer.init().catch(() => { /* swallow-ok: teardown may end the hung init */ });
  assert.equal(renderer.getGaussianReadiness().state, 'initializing');
  return renderer as Renderer;
}

/** The real clock, which a test can move forward. */
function movableClock(t: TestContext) {
  const real = performance.now.bind(performance);
  let offset = 0;
  t.mock.method(performance, 'now', () => real() + offset);
  return { advance: (ms: number) => { offset += ms; }, real };
}

it('refuses when a registered renderer never finishes starting', { timeout: 20_000 }, async (t) => {
  const clock = movableClock(t);
  setGlobalRendererRef({ current: hungRenderer() });
  const run = start();
  setTimeout(() => clock.advance(31_000), 50);
  assert.equal(await run.outcome, 'failed');
  assert.deepEqual(run.messages, [resolve('gaussianCapture.error.rendererNotStarted')]);
  assert.deepEqual(run.codes, ['gaussian_renderer_initializing']);
  assert.deepEqual(run.calls, { settled: 1, begun: 0 });
});

it('gives the mount and the start one shared time limit', { timeout: 20_000 }, async (t) => {
  const clock = movableClock(t);
  const renderer = hungRenderer();
  const run = start();
  const startedAt = clock.real();
  // The viewport mounts with one second of the 30 s left.
  setTimeout(() => { clock.advance(29_000); setGlobalRendererRef({ current: renderer }); }, 50);
  assert.equal(await run.outcome, 'failed');
  assert.ok(clock.real() - startedAt < 10_000, 'the start gets what is left, not a fresh limit');
  assert.deepEqual(run.codes, ['gaussian_renderer_initializing']);
});

it('ends on cancel while a registered renderer is still starting', { timeout: 20_000 }, async () => {
  setGlobalRendererRef({ current: hungRenderer() });
  const abort = new AbortController();
  const run = start(abort.signal);
  setTimeout(() => abort.abort(), 50);
  assert.equal(await run.outcome, 'cancelled');
  assert.deepEqual(run.codes, []);
  assert.deepEqual(run.calls, { settled: 0, begun: 0 });
});

it('goes on as soon as a starting renderer is ready', { timeout: 20_000 }, async () => {
  setGpu({});
  const { renderer } = gaussianTestRenderer();
  let ready = false;
  renderer.isReady = () => ready;
  renderer.whenReady = () => new Promise(resolve => setTimeout(() => { ready = true; resolve(); }, 50));
  setGlobalRendererRef({ current: renderer as Renderer });
  const abort = new AbortController();
  const run = start(abort.signal, () => abort.abort()); // passing every refusal is enough here
  assert.equal(await run.outcome, 'cancelled');
  assert.deepEqual(run.calls, { settled: 0, begun: 1 });
  assert.deepEqual(run.codes, []);
});
