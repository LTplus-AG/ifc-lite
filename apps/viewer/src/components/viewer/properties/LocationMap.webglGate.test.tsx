/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13645: only MapLibre's own context refusal may latch the session "WebGL
 * unsupported" gate; any other constructor error, even from inside its GPU
 * setup, degrades this mount as `map_load_failed`, leaves the gate open and
 * hands back the context it took. Mounts the real `LocationMap` and maplibre-gl. `getContext`
 * is stubbed so the pre-flight probe passes, and the map's own canvas either
 * gets a context or is refused one, which makes MapLibre throw its real
 * `GPUInitializationError`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as maplibre from 'maplibre-gl';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry';
import { cleanup, render, waitFor } from '@/test/render.js';
import { getMapWebglVerdict, resetMapWebglSupportForTests, takeMapWebglReportSlot } from '@/lib/geo/map-webgl-support.js';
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
});

afterEach(() => {
  window.removeEventListener('error', onUncaught);
  cleanup();
  mock.restoreAll();
  resetMapWebglSupportForTests();
  useViewerStore.setState(originalStore, true);
});

/**
 * Give the probe a WebGL2 context. The map's canvas gets one too, unless
 * `refuseMapCanvas`; returns how many contexts on the map's canvas were released.
 * Losing a context fires `webglcontextlost` on its canvas, as a browser does.
 */
function stubWebgl2({ refuseMapCanvas }: { refuseMapCanvas: boolean }): () => number {
  let released = 0;
  mock.method(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, kind: string) {
    if (kind !== 'webgl2') return null;
    const mapCanvas = this.classList.contains('maplibregl-canvas');
    if (mapCanvas && refuseMapCanvas) return null;
    const loseContext = { loseContext: () => {
      if (!mapCanvas) return;
      released += 1;
      this.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    } };
    return { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? loseContext : null) };
  });
  return () => released;
}

async function mountUntilFallback(key: 'properties.locationMap.mapLoadFailed' | 'properties.locationMap.graphicsUnavailable') {
  const ui = render(<LocationMap mapConversion={conversion} projectedCRS={crs} />);
  await waitFor(() => ui.textContent?.includes(resolve(key)) === true, `the map degrades to ${key}`);
}

/**
 * Make the constructor take its context and then throw a plain bug: inside
 * `_setupPainter`, as a painter that cannot start would (MapLibre then takes
 * its canvas back out), or later in the constructor, once the painter exists.
 * The stand-in context cannot drive a real `Painter`, so the stub builds a
 * painter-like object in its place, as real MapLibre builds one there.
 */
function failAfterTakingContext(where: 'inside _setupPainter' | 'after _setupPainter', { modelLoadStarts = false } = {}) {
  const bug = new TypeError("Cannot read properties of undefined (reading 'style')");
  let paintersDestroyed = 0;
  const fail = () => {
    // The map only mounts once loads settle, so a load can only overlap a failure by starting mid-construction.
    if (modelLoadStarts) useViewerStore.setState({ loading: true });
    throw bug;
  };
  mock.method(maplibre.Map.prototype, '_setupPainter', function (this: maplibre.Map) {
    this.getCanvas().getContext('webgl2');
    if (where === 'inside _setupPainter') fail();
    Reflect.set(this, 'painter', { destroy: () => { paintersDestroyed += 1; } });
  });
  mock.method(maplibre.Map.prototype, 'resize', fail);
  const warn = mock.method(console, 'warn', () => {});
  return {
    reported: () => warn.mock.calls.some((call) =>
      call.arguments[0] === '[location-map] map initialisation failed:' && call.arguments[1] === bug),
    paintersDestroyed: () => paintersDestroyed,
  };
}

it('a constructor error outside GPU setup does not latch the WebGL gate and hands back its context', async () => {
  const releasedContexts = stubWebgl2({ refuseMapCanvas: false });
  const failure = failAfterTakingContext('after _setupPainter');

  await mountUntilFallback('properties.locationMap.mapLoadFailed');

  assert.ok(failure.reported(), 'the error is reported unchanged');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'the session gate is not latched');
  assert.equal(releasedContexts(), 1, 'the context the failed map took is handed back, since the next mount retries');
  assert.equal(failure.paintersDestroyed(), 1, 'MapLibre\'s own context-lost teardown frees the half-built map\'s painter');
  assert.deepEqual(uncaught, [], 'that teardown throws nothing from a DOM handler');
  assert.equal(takeMapWebglReportSlot(), true, 'the WebGL report slot is left for a later device failure');
});

it('a failed map hands back its context only once an in-flight model load settles', async () => {
  const releasedContexts = stubWebgl2({ refuseMapCanvas: false });
  const failure = failAfterTakingContext('after _setupPainter', { modelLoadStarts: true });

  await mountUntilFallback('properties.locationMap.mapLoadFailed');
  assert.equal(releasedContexts(), 0, 'no GPU flush while a model is loading');

  useViewerStore.setState({ loading: false });
  await waitFor(() => releasedContexts() === 1, 'the context is released after the load');
  assert.equal(failure.paintersDestroyed(), 1, 'MapLibre\'s teardown runs with the deferred release');
  assert.deepEqual(uncaught, []);
});

it('a bug inside GPU setup does not latch either, and its context still comes back', async () => {
  const releasedContexts = stubWebgl2({ refuseMapCanvas: false });
  const failure = failAfterTakingContext('inside _setupPainter');

  await mountUntilFallback('properties.locationMap.mapLoadFailed');

  assert.ok(failure.reported(), 'the error is reported unchanged');
  assert.deepEqual(getMapWebglVerdict(), { supported: true }, 'a bug is not relabelled a device verdict');
  assert.equal(releasedContexts(), 1, 'the context is handed back from the canvas MapLibre already took back out');
  assert.deepEqual(uncaught, []);
});

it('a genuine context refusal from the constructor still latches the WebGL gate', async () => {
  stubWebgl2({ refuseMapCanvas: true });

  await mountUntilFallback('properties.locationMap.graphicsUnavailable');

  assert.deepEqual(getMapWebglVerdict(), { supported: false, reason: 'map_construction_failed' }, 'the session gate is latched');
});
