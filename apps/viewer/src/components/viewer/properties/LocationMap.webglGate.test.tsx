/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13645: only MapLibre's own context refusal may latch the session "WebGL
 * unsupported" gate; any other constructor error, even from inside its GPU
 * setup, degrades this mount as `map_load_failed`, leaves the gate open, hands
 * back the context it took and releases what `remove()` would have, because
 * the next mount retries. Mounts the real `LocationMap` and maplibre-gl.
 * `getContext` is stubbed so the pre-flight probe passes, and the map's own
 * canvas either gets a context or is refused one, which makes MapLibre throw
 * its real `GPUInitializationError`.
 */

import '@/test/setup-dom.js';
import { StrictMode } from 'react';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as maplibre from 'maplibre-gl';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry';
import { posthog } from '@/lib/analytics';
import { scrubEvent } from '@/lib/analytics-scrub';
import { cleanup, render, waitFor } from '@/test/render.js';
import { getMapWebglVerdict, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { useViewerStore } from '@/store';
import { LocationMap } from './LocationMap.js';

// UTM 32N, central Europe: resolves without fetching a projection definition.
const conversion: MapConversion = { id: 50, sourceCRS: 10, targetCRS: 51,
  eastings: 500000, northings: 5500000, orthogonalHeight: 0 };
const crs: ProjectedCRS = { id: 51, name: 'EPSG:32632', mapUnitScale: 1 };

const originalStore = useViewerStore.getState();
/** Errors thrown from DOM handlers during the current test. */
let uncaught: unknown[] = [];
const onUncaught = (event: ErrorEvent) => { uncaught.push(event.error); };

beforeEach(() => {
  uncaught = [];
  window.addEventListener('error', onUncaught);
  mock.method(console, 'warn', () => {});
});

afterEach(() => {
  window.removeEventListener('error', onUncaught);
  cleanup();
  mock.restoreAll();
  resetMapWebglSupportForTests();
  useViewerStore.setState(originalStore, true);
});

/** Let queued tasks run, such as the `webglcontextlost` a released context fires. */
const settleTasks = () => new Promise<void>((done) => { setTimeout(done, 10); });

/**
 * Give the probe a WebGL2 context. The map's canvas gets one too, unless
 * `refuseMapCanvas`. Counts the contexts created and released on map canvases.
 * Losing a context fires `webglcontextlost` on its canvas a task later, as a
 * browser does.
 */
function stubWebgl2({ refuseMapCanvas, reacquireThrows = false }: { refuseMapCanvas: boolean; reacquireThrows?: boolean }) {
  const counts = { created: 0, released: 0 };
  const contexts = new WeakMap<HTMLCanvasElement, object>();
  const probeContext = { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => {} } : null) };
  mock.method(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, kind: string) {
    if (kind !== 'webgl2') return null;
    if (!this.classList.contains('maplibregl-canvas')) return probeContext;
    if (refuseMapCanvas) return null;
    const existing = contexts.get(this);
    if (existing && reacquireThrows) throw new Error('GPU process gone');
    if (existing) return existing;
    counts.created += 1;
    const canvas = this;
    let lost = false;
    const loseContext = { loseContext: () => {
      counts.released += 1;
      lost = true;
      setTimeout(() => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })), 0);
    } };
    const gl = {
      getExtension: (name: string) => (name === 'WEBGL_lose_context' ? loseContext : null),
      isContextLost: () => lost,
    };
    contexts.set(this, gl);
    return gl;
  });
  return counts;
}

/**
 * What the location map sent to error tracking: one entry per capture.
 * `.filed()` is how the analytics scrub files each one (kind, shared
 * fingerprint, severity), through the real `scrubEvent`.
 */
function trackCaptures() {
  const capture = mock.method(posthog, 'captureException', () => undefined);
  const props = (call: { arguments: readonly unknown[] }): Record<string, unknown> => {
    const value: unknown = call.arguments[1];
    return value && typeof value === 'object' ? { ...value } : {};
  };
  const list = () => capture.mock.calls.map((call) => ({ reason: props(call).map_unavailable_reason, error: call.arguments[0] }));
  const filed = () => capture.mock.calls.map((call) => {
    const error = call.arguments[0];
    const event = scrubEvent({ event: '$exception', properties: {
      ...props(call),
      $exception_list: [{ type: error instanceof Error ? error.name : 'Error', value: error instanceof Error ? error.message : String(error) }],
      $exception_level: 'error',
    } });
    const out: Record<string, unknown> = event?.properties ?? {};
    return { kind: out.error_kind ?? null, fingerprint: out.$exception_fingerprint ?? null, level: out.$exception_level };
  });
  return Object.assign(list, { filed });
}

const GLOBAL_LISTENER_TYPES = ['online', 'blur', 'mousemove', 'mouseup'] as const;

/**
 * Count the listeners a map leaves on `window` and `document`, by type, and on
 * MapLibre's worker pool (`restart`): registrations minus removals since the
 * call. These are what `remove()` releases and a dropped map would keep.
 */
function trackMapListeners() {
  const targets = [window, document].map((target) => ({
    add: mock.method(target, 'addEventListener'),
    remove: mock.method(target, 'removeEventListener'),
  }));
  const on = mock.method(maplibre.Evented.prototype, 'on');
  const off = mock.method(maplibre.Evented.prototype, 'off');
  const ofType = (type: string, calls: ReadonlyArray<{ arguments: readonly unknown[] }>) =>
    calls.filter((call) => call.arguments[0] === type).length;
  const globalNet = (type: string) => targets.reduce((net, { add, remove }) =>
    net + ofType(type, add.mock.calls) - ofType(type, remove.mock.calls), 0);
  return () => ({
    ...Object.fromEntries(GLOBAL_LISTENER_TYPES.map((type) => [type, globalNet(type)])),
    restart: ofType('restart', on.mock.calls) - ofType('restart', off.mock.calls),
  });
}

const FALLBACKS = ['properties.locationMap.mapLoadFailed', 'properties.locationMap.graphicsUnavailable'] as const;

async function mountUntilFallback(key: (typeof FALLBACKS)[number]) {
  const ui = render(<StrictMode><LocationMap mapConversion={conversion} projectedCRS={crs} /></StrictMode>);
  const shown = () => FALLBACKS.find((fallback) => ui.textContent?.includes(resolve(fallback)));
  await waitFor(() => shown() !== undefined, 'the map degrades to a fallback');
  assert.equal(shown(), key, 'the fallback shown');
}

/**
 * Make the constructor take its context and then throw `error`: inside
 * `_setupPainter`, as a painter that cannot start would (MapLibre then takes
 * its canvas back out), or later in the constructor, once the painter, the
 * input handlers and the window listeners exist. The stand-in context cannot
 * drive a real `Painter`, so the stub builds a painter-like object in its
 * place, as real MapLibre builds one there.
 */
function failAfterTakingContext(
  where: 'inside _setupPainter' | 'after _setupPainter',
  { modelLoadStarts = false, painterDestroyThrows = false, error = new TypeError("Cannot read properties of undefined (reading 'style')") }:
    { modelLoadStarts?: boolean; painterDestroyThrows?: boolean; error?: Error } = {},
) {
  let paintersDestroyed = 0;
  const fail = () => {
    // The map only mounts once loads settle, so a load can only overlap a failure by starting mid-construction.
    if (modelLoadStarts) useViewerStore.setState({ loading: true });
    throw error;
  };
  const setupPainter = mock.method(maplibre.Map.prototype, '_setupPainter', function (this: maplibre.Map) {
    const gl = this.getCanvas().getContext('webgl2');
    if (where === 'inside _setupPainter') fail();
    Reflect.set(this, 'painter', { destroy: () => {
      paintersDestroyed += 1;
      if (painterDestroyThrows) throw new TypeError('painter teardown failed');
    }, context: { gl } });
  });
  mock.method(maplibre.Map.prototype, 'resize', fail);
  return { error, paintersDestroyed: () => paintersDestroyed, constructions: () => setupPainter.mock.callCount() };
}

it('a constructor error outside GPU setup does not latch the WebGL gate and releases the half-built map', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const failure = failAfterTakingContext('after _setupPainter');

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  await settleTasks();

  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error: failure.error }], 'the error is reported unchanged, as map_load_failed');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the session gate is not latched');
  assert.equal(contexts.released, 1, 'the context the failed map took is handed back, since the next mount retries');
  assert.equal(failure.paintersDestroyed(), 1, 'the half-built map\'s painter is freed');
  assert.deepEqual(uncaught, [], 'that teardown throws nothing from a DOM handler');
});

it('failed mounts that retry leave no MapLibre listeners behind, and are reported once', async () => {
  stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const live = trackMapListeners();
  const failure = failAfterTakingContext('after _setupPainter');

  for (let mount = 0; mount < 3; mount += 1) {
    await mountUntilFallback('properties.locationMap.mapLoadFailed');
    cleanup();
  }
  await settleTasks();

  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 },
    'each failed map releases its window, document and worker-pool listeners');
  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error: failure.error }], 'three failures, one report');
  assert.deepEqual(uncaught, []);
});

/** `MAP_CONSTRUCTION_ATTEMPTS` (#13699), spelled out so this file still loads, and fails, without the cap. */
const SESSION_CONSTRUCTION_CAP = 3;

it('failures before a painter exists, which keep a half-built map, stop retrying at the session cap (#13699)', async () => {
  stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const live = trackMapListeners();
  const failure = failAfterTakingContext('inside _setupPainter');

  for (let mount = 0; mount < SESSION_CONSTRUCTION_CAP + 2; mount += 1) {
    await mountUntilFallback('properties.locationMap.mapLoadFailed');
    cleanup();
  }
  await settleTasks();

  assert.equal(failure.constructions(), SESSION_CONSTRUCTION_CAP, 'no construction after the cap');
  assert.equal(live().restart, SESSION_CONSTRUCTION_CAP, 'at most one kept worker-pool listener per allowed attempt');
  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error: failure.error }], 'still one report');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the cap is not a device verdict');
});

it('a painter teardown that throws while its release runs reaches no DOM handler, and loses the context once (#13699)', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  failAfterTakingContext('after _setupPainter', { painterDestroyThrows: true });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  await settleTasks();

  assert.equal(contexts.released, 1, 'the context is lost once');
  assert.deepEqual(uncaught, [], 'losing it does not re-enter MapLibre\'s context-lost teardown');
});

it('a teardown that throws after losing the context does not lose it again (#13699)', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  failAfterTakingContext('after _setupPainter');
  mock.method(maplibre.Map.prototype, '_cleanupContainer', () => { throw new TypeError('container cleanup failed'); });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  await settleTasks();

  assert.equal(contexts.released, 1, 'remove() lost it; the fallback does not lose it a second time');
  assert.deepEqual(uncaught, []);
});

it('a deferred release that throws stays inside it (#13699)', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false, reacquireThrows: true });
  failAfterTakingContext('inside _setupPainter', { modelLoadStarts: true });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  useViewerStore.setState({ loading: false });
  await new Promise<void>((done) => { setTimeout(done, 120); });

  assert.equal(contexts.released, 0, 'the context could not be reached, so nothing was released');
  assert.deepEqual(uncaught, [], 'the throw does not escape the settle timer');
});

it('maps mounting together still stop at the session cap (#13699)', async () => {
  stubWebgl2({ refuseMapCanvas: false });
  const failure = failAfterTakingContext('inside _setupPainter');
  const fallback = resolve('properties.locationMap.mapLoadFailed');

  for (let pair = 0; pair < 2; pair += 1) {
    const ui = render(<StrictMode>
      <LocationMap mapConversion={conversion} projectedCRS={crs} />
      <LocationMap mapConversion={conversion} projectedCRS={crs} />
    </StrictMode>);
    await waitFor(() => (ui.textContent ?? '').split(fallback).length - 1 === 2, 'both maps degrade');
    cleanup();
  }

  assert.equal(failure.constructions(), SESSION_CONSTRUCTION_CAP, 'four mounts, three constructions');
});

it('a constructor bug does not use up the report a later device failure needs', async () => {
  stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const failure = failAfterTakingContext('after _setupPainter');
  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  cleanup();

  mock.restoreAll();
  stubWebgl2({ refuseMapCanvas: true });
  const deviceCaptures = trackCaptures();
  await mountUntilFallback('properties.locationMap.graphicsUnavailable');

  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error: failure.error }], 'the bug is reported');
  const device = deviceCaptures();
  assert.equal(device.length, 1, 'the refusal after it is reported too');
  assert.equal(device[0]?.reason, 'map_construction_failed', 'as a device failure');
  assert.equal(device[0]?.error instanceof maplibre.GPUInitializationError, true, 'carrying MapLibre\'s own error');
});

it('a failed map hands back its context only once an in-flight model load settles', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  const failure = failAfterTakingContext('after _setupPainter', { modelLoadStarts: true });
  const observersCut = mock.method(ResizeObserver.prototype, 'disconnect');

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  assert.equal(contexts.released, 0, 'no GPU flush while a model is loading');
  assert.equal(observersCut.mock.callCount(), 1, 'the half-built map stops watching its purged container meanwhile');

  useViewerStore.setState({ loading: false });
  await waitFor(() => contexts.released === 1, 'the context is released after the load');
  await settleTasks();
  assert.equal(failure.paintersDestroyed(), 1, 'the half-built map is torn down with the deferred release');
  assert.deepEqual(uncaught, []);
});

it('a bug inside GPU setup does not latch either, and its context still comes back', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const failure = failAfterTakingContext('inside _setupPainter');

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  await settleTasks();

  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error: failure.error }], 'the error is reported unchanged');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'a bug is not relabelled a device verdict');
  assert.equal(contexts.released, 1, 'the context is handed back from the canvas MapLibre already took back out');
  assert.deepEqual(uncaught, []);
});

it('a failure before the map asks for a context makes cleanup take none', async () => {
  const contexts = stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const error = new TypeError('canvas sizing failed');
  mock.method(maplibre.Map.prototype, '_resizeCanvas', () => { throw error; });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  await settleTasks();

  assert.equal(contexts.created, 0, 'no context is created for a map canvas that never had one');
  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error }], 'the error is reported unchanged');
  assert.deepEqual(uncaught, [], 'no context-lost teardown runs on a map without a painter');
});

for (const [shape, error] of [
  ['named like MapLibre\'s refusal', Object.assign(new Error('boom'), { name: 'GPUInitializationError' })],
  ['worded like MapLibre\'s refusal', new Error('WebGL2 is required to display this map.')],
] as const) {
  it(`a foreign error ${shape} is not a device verdict, and its context comes back`, async () => {
    const contexts = stubWebgl2({ refuseMapCanvas: false });
    const captures = trackCaptures();
    failAfterTakingContext('after _setupPainter', { error });

    await mountUntilFallback('properties.locationMap.mapLoadFailed');
    await settleTasks();

    assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the session gate is not latched');
    assert.deepEqual(captures(), [{ reason: 'map_load_failed', error }], 'reported as map_load_failed');
    assert.deepEqual(captures.filed(), [{ kind: 'unknown', fingerprint: null, level: 'error' }],
      'filed as an error of its own, not under the benign shared webgl_unavailable fingerprint (#13699)');
    assert.equal(contexts.released, 1, 'the context it took is handed back');
  });
}

it('an error after the map is built reaches the backstop, which reports it without latching', async () => {
  stubWebgl2({ refuseMapCanvas: false });
  const captures = trackCaptures();
  const error = new TypeError('control failed');
  mock.method(maplibre.Map.prototype, '_setupPainter', function (this: maplibre.Map) {
    Reflect.set(this, 'painter', { destroy: () => {}, context: { gl: this.getCanvas().getContext('webgl2') } });
  });
  // No sizing or style fetch: the map only has to get far enough to take its controls.
  mock.method(maplibre.Map.prototype, 'resize', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, 'setStyle', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, 'addControl', () => { throw error; });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');

  assert.deepEqual(captures(), [{ reason: 'map_load_failed', error }], 'the error is reported unchanged, as map_load_failed');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the session gate is not latched');
});

it('a genuine context refusal from the constructor still latches the WebGL gate', async () => {
  stubWebgl2({ refuseMapCanvas: true });
  const captures = trackCaptures();

  await mountUntilFallback('properties.locationMap.graphicsUnavailable');

  assert.deepEqual(getMapWebglVerdict(), { supported: false, reason: 'map_construction_failed' }, 'the session gate is latched');
  assert.equal(captures().length, 1, 'the device failure is reported once');
  assert.deepEqual(captures.filed(), [{ kind: 'webgl_unavailable', fingerprint: 'ifc-lite:webgl_unavailable', level: 'warning' }],
    'a genuine refusal is filed under the benign WebGL family');
});
