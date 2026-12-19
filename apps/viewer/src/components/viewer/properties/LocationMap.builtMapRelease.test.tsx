/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13713: a map that was fully built and then failed during our own setup
 * (its controls, marker or listeners) is released, not dropped. The unmount
 * cleanup only reaches a map already handed to `mapRef`, so before the fix such
 * a map kept its WebGL context and MapLibre's window, document and worker-pool
 * listeners for the rest of the session. Mounts the real `LocationMap` and
 * maplibre-gl, with `getContext` stubbed so the map gets a context.
 */

import '@/test/setup-dom.js';
import { act, StrictMode } from 'react';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as maplibre from 'maplibre-gl';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry';
import { posthog } from '@/lib/analytics';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { getMapWebglVerdict, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { useViewerStore } from '@/store';
import { LocationMap, type PickedPosition } from './LocationMap.js';

// UTM 32N, central Europe: resolves without fetching a projection definition.
const conversion: MapConversion = { id: 50, sourceCRS: 10, targetCRS: 51, eastings: 500000, northings: 5500000, orthogonalHeight: 0 };
const crs: ProjectedCRS = { id: 51, name: 'EPSG:32632', mapUnitScale: 1 };

const originalStore = useViewerStore.getState();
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

/**
 * A real MapLibre map with a stand-in WebGL2 context and optional setup
 * and painter failures.
 */
function stubMap(error?: Error, { painterDestroyThrows = false, modelLoadStarts = false } = {}) {
  const counts = { constructed: 0, released: 0, paintersDestroyed: 0 };
  let loseFromGpu: (() => void) | undefined;
  let restoreFromGpu: (() => void) | undefined;
  const probeContext = { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => {} } : null) };
  mock.method(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, kind: string) {
    if (kind !== 'webgl2') return null;
    if (!this.classList.contains('maplibregl-canvas')) return probeContext;
    restoreFromGpu = () => this.dispatchEvent(new Event('webglcontextrestored'));
    let lost = false;
    const dispatchLoss = () => {
      lost = true;
      this.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    };
    loseFromGpu = dispatchLoss;
    // Like a browser, the loss is announced asynchronously on the canvas, so a
    // listener still attached then would re-enter the map's teardown.
    const loseContext = { loseContext: () => {
      if (lost) return;
      counts.released += 1;
      lost = true;
      setTimeout(dispatchLoss, 0);
    } };
    return { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? loseContext : null), isContextLost: () => lost };
  });
  mock.method(maplibre.Map.prototype, '_setupPainter', function (this: maplibre.Map) {
    counts.constructed += 1;
    Reflect.set(this, 'painter', { destroy: () => {
      counts.paintersDestroyed += 1;
      if (painterDestroyThrows) throw new TypeError('painter teardown failed');
    }, context: { gl: this.getCanvas().getContext('webgl2') } });
  });
  // No sizing or style fetch: the map only has to get far enough to take its controls.
  mock.method(maplibre.Map.prototype, 'resize', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, '_resizeInternal', () => undefined);
  mock.method(maplibre.Map.prototype, 'setStyle', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, 'addControl', function (this: maplibre.Map) {
    if (modelLoadStarts) useViewerStore.setState({ loading: true });
    if (error) throw error;
    return this;
  });
  return {
    counts,
    loseFromGpu: () => {
      assert.ok(loseFromGpu, 'the map acquired a context');
      loseFromGpu();
    },
    restoreFromGpu: () => {
      assert.ok(restoreFromGpu, 'the map acquired a context');
      restoreFromGpu();
    },
  };
}

/** Net listeners MapLibre left on `window` and `document`, by type, and on its worker pool. */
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
    online: globalNet('online'), blur: globalNet('blur'), mousemove: globalNet('mousemove'), mouseup: globalNet('mouseup'),
    restart: ofType('restart', on.mock.calls) - ofType('restart', off.mock.calls),
  });
}

async function mountUntilFallback() {
  const ui = render(<StrictMode><LocationMap mapConversion={conversion} projectedCRS={crs} /></StrictMode>);
  await waitFor(() => (ui.textContent ?? '').includes(resolve('properties.locationMap.mapLoadFailed')), 'the map degrades to its fallback');
  await new Promise<void>((done) => { setTimeout(done, 10); });
  return ui;
}

it('starts at world scale and applies a map click for a new CRS (#14151)', async () => {
  stubMap();
  mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const addMarker = mock.method(maplibre.Marker.prototype, 'addTo', function (this: maplibre.Marker) { return this; });
  const instance: { map?: maplibre.Map } = {};
  mock.method(maplibre.Map.prototype, 'addControl', function (this: maplibre.Map) {
    instance.map = this;
    return this;
  });
  const applied: PickedPosition[] = [];
  const ui = render(<LocationMap mapConversion={{ ...conversion, eastings: 0, northings: 0 }}
    projectedCRS={crs} editable startPicking onApplyPosition={(position) => applied.push(position)} />);

  await waitFor(() => !!instance.map, 'the world map opens without a resolved origin');
  const liveMap = instance.map;
  assert.ok(liveMap);
  assert.equal(liveMap.getZoom(), 0);
  assert.equal(addMarker.mock.callCount(), 0, 'the draft does not create an origin marker');
  const lon = 8.5417;
  act(() => { liveMap.fire('click', { lngLat: new maplibre.LngLat(lon + 360, 47.3769) }); });
  const applyButton = () => Array.from(ui.querySelectorAll('button'))
    .find(button => button.textContent?.includes(resolve('properties.locationMap.applyToEastingsNorthings')));
  await waitFor(() => applyButton()?.disabled === false, 'the picked point has valid projected coordinates');
  const apply = applyButton();
  assert.ok(apply);
  click(apply);
  assert.equal(applied.length, 1);
  assert.ok(applied[0].easting > 400_000 && applied[0].northing > 5_000_000);
});

it('a map that fails after it is built is released: its context, painter and listeners come back (#13713)', async () => {
  const error = new TypeError('control failed');
  const { counts } = stubMap(error);
  const capture = mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();

  const ui = await mountUntilFallback();

  assert.equal(counts.released, 1, 'the built map hands back its WebGL context');
  assert.equal(counts.paintersDestroyed, 1, 'its painter is destroyed');
  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 }, 'it leaves no MapLibre listeners behind');
  assert.equal(ui.querySelector('.maplibregl-canvas'), null, 'its canvas is gone from the container');
  assert.deepEqual(capture.mock.calls.map((call) => call.arguments[0]), [error], 'the error is reported once, unchanged');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the session gate is not latched');
  assert.deepEqual(uncaught, [], 'the release throws nothing from a DOM handler');
});

it('a built map whose painter teardown throws is still fully released (#13713)', async () => {
  const { counts } = stubMap(new TypeError('control failed'), { painterDestroyThrows: true });
  mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();

  const ui = await mountUntilFallback();

  assert.equal(counts.paintersDestroyed, 1, 'its teardown reached the painter, which threw');
  assert.equal(counts.released, 1, 'its WebGL context is still handed back, once');
  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 }, 'and the rest of the teardown still runs: no MapLibre listener is left');
  assert.equal(ui.querySelector('.maplibregl-canvas'), null, 'its canvas is gone from the container');
  assert.deepEqual(uncaught, [], 'nothing throws from a DOM handler');
});

it('unmount releases the context and listeners even when the painter throws (#13809)', async () => {
  const { counts } = stubMap(undefined, { painterDestroyThrows: true });
  // The marker's projection needs a sized map. Teardown only needs the map itself.
  mock.method(maplibre.Marker.prototype, 'addTo', function (this: maplibre.Marker) { return this; });
  const capture = mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();
  const ui = render(<StrictMode><LocationMap mapConversion={conversion} projectedCRS={crs} /></StrictMode>);
  await waitFor(() => counts.constructed === 1, 'the map acquires a context');
  assert.deepEqual(capture.mock.calls.map((call) => call.arguments[0]), [], 'map setup succeeds');
  assert.ok(ui.querySelector('.maplibregl-canvas'), 'the map stays mounted');

  cleanup();

  assert.equal(counts.paintersDestroyed, 1, 'unmount reached the throwing painter');
  assert.equal(counts.released, 1, 'the context is lost once');
  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 });
});

it('GPU loss during deferred release contains the painter throw and preserves the setup error (#13809)', async () => {
  const error = new TypeError('control failed');
  const { counts, loseFromGpu } = stubMap(error, { painterDestroyThrows: true, modelLoadStarts: true });
  const capture = mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();

  try {
    await mountUntilFallback();
    assert.equal(counts.paintersDestroyed, 0, 'a model load is holding the release');
    loseFromGpu();
    assert.equal(counts.paintersDestroyed, 1, 'MapLibre handled the GPU loss while release was deferred');
  } finally {
    act(() => useViewerStore.setState({ loading: false }));
    await waitFor(() => counts.paintersDestroyed === 2, 'the deferred release reaches the painter');
  }

  assert.deepEqual(uncaught, [], 'the painter throw stays inside the context-lost handler');
  assert.deepEqual(capture.mock.calls.map((call) => call.arguments[0]), [error], 'the backstop reports the original error once');
  assert.equal(counts.released, 0, 'a context already lost by the GPU is not lost again');
  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 });
});

it('deferred release cleans up a throwing replacement painter after GPU restoration (#13809)', async () => {
  const error = new TypeError('control failed');
  const { counts, loseFromGpu, restoreFromGpu } = stubMap(error, { painterDestroyThrows: true, modelLoadStarts: true });
  const capture = mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();

  try {
    await mountUntilFallback();
    loseFromGpu();
    restoreFromGpu();
    assert.equal(counts.constructed, 2, 'MapLibre reinstalled a painter before release');
    assert.equal(counts.paintersDestroyed, 1, 'only the lost painter has been destroyed');
    assert.equal(counts.released, 0, 'the restored context is still live during the model load');
  } finally {
    act(() => useViewerStore.setState({ loading: false }));
    await waitFor(() => counts.paintersDestroyed === 2, 'the deferred release reaches the replacement painter');
  }

  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 }, 'remove detaches the listeners after destroying the replacement painter');
  assert.equal(counts.released, 1, 'the restored context is released once');
  assert.deepEqual(uncaught, []);
  assert.deepEqual(capture.mock.calls.map((call) => call.arguments[0]), [error]);
});

/** `MAP_CONSTRUCTION_ATTEMPTS` (#13699), spelled out so this file still loads, and fails, without the cap. */
const SESSION_CONSTRUCTION_CAP = 3;

it('built maps that fail count against the session cap, so remounts stop building them (#13713)', async () => {
  const { counts } = stubMap(new TypeError('control failed'));
  mock.method(posthog, 'captureException', () => undefined);

  for (let mount = 0; mount < SESSION_CONSTRUCTION_CAP + 2; mount += 1) {
    await mountUntilFallback();
    cleanup();
  }

  assert.equal(counts.constructed, SESSION_CONSTRUCTION_CAP, 'no map is built after the cap');
  assert.equal(counts.released, SESSION_CONSTRUCTION_CAP, 'and each one built is released');
  assert.deepEqual(uncaught, []);
});
