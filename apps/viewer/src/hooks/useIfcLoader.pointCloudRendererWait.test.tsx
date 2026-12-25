/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A point cloud opened while the 3D view is still starting (#14247), through the real
 * `loadFile`. The decoder is a Web Worker, so "goes on" is proven by the next step: the
 * spatial preflight rejecting a truncated E57.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { resolve } from '@/i18n/registry';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { ended, failingRenderer, hungRenderer, movableClock, replaceView } from '@/test/hung-renderer';
import { deferred } from '@/test/race.js';
import { scanTestRenderer } from '@/test/scan-federation';
import { useIfcLoader } from './useIfcLoader.js';

const gpuProperty = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const LIMIT = { timeout: 20_000 };
let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root;

function Probe(): null { loader = useIfcLoader(); return null; }

function truncatedE57(): File {
  const bytes = new Uint8Array(64);
  bytes.set(new TextEncoder().encode('ASTM-E57'), 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 1, true);
  view.setBigUint64(16, 8_973_321_216n, true); // filePhysicalLength
  view.setBigUint64(24, 8_973_317_660n, true); // xmlPhysicalOffset, far past the 64 bytes
  view.setBigUint64(32, 3312n, true);          // xmlLogicalLength
  view.setBigUint64(40, 1024n, true);          // pageSize
  return new File([bytes], 'scan.e57');
}

const state = () => useViewerStore.getState();
const load = (kind: 'primary' | 'federated' = 'federated') =>
  act(async () => { await ended(loader!.loadFile(truncatedE57(), { kind, modelId: 'scan' })); });
const reset = () => {
  setGlobalRendererRef(null);
  state().resetViewerState();
  state().clearAllModels();
};
/** Runs `then` once the loader is waiting on `renderer`. */
function whenAwaited(renderer: Renderer, then: () => void) {
  const whenReady = renderer.whenReady.bind(renderer);
  renderer.whenReady = () => { setTimeout(then, 20); return whenReady(); };
}

beforeEach(async () => {
  reset();
  mock.method(console, 'error', () => undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  reset();
  mock.restoreAll();
  if (gpuProperty) Object.defineProperty(navigator, 'gpu', gpuProperty);
  else Reflect.deleteProperty(navigator, 'gpu');
});

it('refuses when a registered renderer never finishes starting', LIMIT, async (t) => {
  const clock = movableClock(t);
  const renderer = hungRenderer(t);
  setGlobalRendererRef({ current: renderer });
  whenAwaited(renderer, () => clock.advance(31_000));
  await load();
  assert.equal(state().error, resolve('pointCloudLoad.error.rendererUnavailable'));
  assert.ok(state().lastLoadRetry, 'a later try can succeed');
  assert.equal(state().loading, false);
});

for (const kind of ['primary', 'federated'] as const) {
  for (const when of ['while the load waits', 'before the load'] as const) {
    it(`#14645 refuses a ${kind} load at once when the start fails ${when}`, LIMIT, async (t) => {
      const clock = movableClock(t);
      const { renderer, refuse, failed } = failingRenderer(t);
      if (when === 'before the load') { refuse(); await failed; }
      else whenAwaited(renderer, refuse);
      const limit = setTimeout(() => clock.advance(31_000), 3000);
      const started = clock.real();
      await load(kind);
      clearTimeout(limit);
      assert.ok(clock.real() - started < 2500, 'it ends with the failed start, not at the time limit');
      await failed;
      assert.equal(state().error, resolve('pointCloudLoad.error.rendererUnavailable'));
      assert.ok(state().lastLoadRetry, 'a later try can succeed');
      assert.equal(state().loading, false);
    });
  }

  it(`#14645 a ${kind} load goes on with the view that replaces one that failed in the background`, LIMIT, async (t) => {
    const first = hungRenderer(t);
    setGlobalRendererRef({ current: first });
    const { renderer: next } = scanTestRenderer();
    next.whenReady = async () => {};
    whenAwaited(first, () => replaceView(first, next));
    await load(kind);
    assert.match(state().error ?? '', /file is invalid/i, 'the load reached the spatial preflight');
  });

  it(`ends a cancelled ${kind} load while the renderer is still starting`, LIMIT, async (t) => {
    const renderer = hungRenderer(t);
    setGlobalRendererRef({ current: renderer });
    let cancelled = false;
    whenAwaited(renderer, () => { state().activeLoadCanceller!(); cancelled = true; });
    await load(kind);
    assert.ok(cancelled);
    assert.equal(state().error, null);
    assert.equal(state().loading, false);
  });
}

it('stays cancelled when the renderer becomes ready right after the Cancel', LIMIT, async () => {
  const { renderer } = scanTestRenderer();
  renderer.whenReady = () => new Promise(done => {
    setTimeout(() => { state().activeLoadCanceller!(); done(); }, 20);
  });
  setGlobalRendererRef({ current: renderer });
  await load();
  assert.equal(state().error, null, 'a cancelled load must not reach the spatial preflight');
  assert.equal(state().progress, null);
  assert.equal(state().loading, false);
});

it('#14229 writes no progress when the renderer is ready only after the load was cancelled', LIMIT, async () => {
  const { renderer } = scanTestRenderer();
  const waiting = deferred(), ready = deferred();
  renderer.whenReady = () => { waiting.resolve(); return ready.promise; };
  setGlobalRendererRef({ current: renderer });
  const phases: Array<string | undefined> = [];
  await act(async () => {
    const cancelled = ended(loader!.loadFile(truncatedE57(), { kind: 'primary', modelId: 'scan' }));
    await Promise.race([waiting.promise, cancelled]);
    assert.ok(waiting.settled(), 'the load must be waiting for the renderer');
    state().activeLoadCanceller!();
    const unsubscribe = useViewerStore.subscribe((now, before) => {
      if (now.progress !== before.progress) phases.push(now.progress?.phase);
    });
    ready.resolve();
    await cancelled.finally(unsubscribe);
  });
  assert.deepEqual(phases, []);
  assert.equal(state().progress, null);
  assert.equal(state().error, null);
  assert.equal(state().loading, false);
});

// Wait for two polls, so an incidental GPU read before the lazy import cannot trigger the test.
function duringMountWait(action: () => void) {
  const gpu = {};
  let firstTurn = true;
  let scheduled = false;
  Object.defineProperty(navigator, 'gpu', { configurable: true, get() {
    if (firstTurn) queueMicrotask(() => { firstTurn = false; });
    else if (!scheduled) { scheduled = true; setTimeout(action, 0); }
    return gpu;
  } });
}

it('refuses with Retry if WebGPU is available but the viewport never mounts', LIMIT, async (t) => {
  const clock = movableClock(t);
  duringMountWait(() => clock.advance(31_000));
  await load();
  assert.equal(state().error, resolve('pointCloudLoad.error.rendererUnavailable'));
  assert.ok(state().lastLoadRetry);
  assert.equal(state().loading, false);
});

it('ends without a refusal when cancelled before the viewport mounts', LIMIT, async () => {
  let cancelled = false;
  duringMountWait(() => { state().activeLoadCanceller!(); cancelled = true; });
  await load();
  assert.ok(cancelled);
  assert.equal(state().error, null);
  assert.equal(state().loading, false);
});

it('waits for a viewport that mounts after the load starts', LIMIT, async () => {
  const { renderer } = scanTestRenderer();
  renderer.whenReady = async () => {};
  duringMountWait(() => setGlobalRendererRef({ current: renderer }));
  await load();
  assert.match(state().error ?? '', /file is invalid/i, 'the load reached the spatial preflight');
});

it('goes on as soon as a starting renderer is ready', LIMIT, async () => {
  const { renderer } = scanTestRenderer();
  renderer.whenReady = () => new Promise(done => { setTimeout(done, 50); });
  setGlobalRendererRef({ current: renderer });
  await load();
  assert.match(state().error ?? '', /file is invalid/i, 'the load reached the spatial preflight');
});

it('refuses without a Retry when the browser has no WebGPU', LIMIT, async () => {
  Reflect.deleteProperty(navigator, 'gpu');
  await load();
  assert.equal(state().error, resolve('pointCloudLoad.error.webgpu'));
  assert.equal(state().lastLoadRetry, null);
  assert.equal(state().loading, false);
});

for (const [name, message] of [['RendererDeviceLostError', /graphics device was lost/], ['RendererDestroyedError', /reinitialised/]] as const) {
  it(`keeps its own message when the wait fails with ${name}`, LIMIT, async () => {
    const { renderer } = scanTestRenderer();
    renderer.whenReady = () => Promise.reject(Object.assign(new Error(name), { name }));
    setGlobalRendererRef({ current: renderer });
    await load();
    assert.match(state().error ?? '', message);
  });
}
