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
import { StrictMode } from 'react';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as maplibre from 'maplibre-gl';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry';
import { posthog } from '@/lib/analytics';
import { cleanup, render, waitFor } from '@/test/render.js';
import { getMapWebglVerdict, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { useViewerStore } from '@/store';
import { LocationMap } from './LocationMap.js';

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
 * A map that builds fully, with a painter-like object holding a stand-in
 * WebGL2 context, and then fails when we add its first control. Counts the
 * maps built, the contexts released and the painters destroyed;
 * `painterDestroyThrows` makes the painter's `destroy()` throw.
 */
function buildThenFailOnControls(error: Error, { painterDestroyThrows = false } = {}) {
  const counts = { constructed: 0, released: 0, paintersDestroyed: 0 };
  const probeContext = { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => {} } : null) };
  mock.method(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, kind: string) {
    if (kind !== 'webgl2') return null;
    if (!this.classList.contains('maplibregl-canvas')) return probeContext;
    let lost = false;
    // Like a browser, the loss is announced asynchronously on the canvas, so a
    // listener still attached then would re-enter the map's teardown.
    const loseContext = { loseContext: () => {
      counts.released += 1;
      lost = true;
      setTimeout(() => this.dispatchEvent(new Event('webglcontextlost', { cancelable: true })), 0);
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
  mock.method(maplibre.Map.prototype, 'setStyle', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, 'addControl', () => { throw error; });
  return counts;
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

it('a map that fails after it is built is released: its context, painter and listeners come back (#13713)', async () => {
  const error = new TypeError('control failed');
  const counts = buildThenFailOnControls(error);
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
  const counts = buildThenFailOnControls(new TypeError('control failed'), { painterDestroyThrows: true });
  mock.method(posthog, 'captureException', () => undefined);
  const live = trackMapListeners();

  const ui = await mountUntilFallback();

  assert.equal(counts.paintersDestroyed, 1, 'its teardown reached the painter, which threw');
  assert.equal(counts.released, 1, 'its WebGL context is still handed back, once');
  assert.deepEqual(live(), { online: 0, blur: 0, mousemove: 0, mouseup: 0, restart: 0 }, 'and the rest of the teardown still runs: no MapLibre listener is left');
  assert.equal(ui.querySelector('.maplibregl-canvas'), null, 'its canvas is gone from the container');
  assert.deepEqual(uncaught, [], 'nothing throws from a DOM handler');
});

/** `MAP_CONSTRUCTION_ATTEMPTS` (#13699), spelled out so this file still loads, and fails, without the cap. */
const SESSION_CONSTRUCTION_CAP = 3;

it('built maps that fail count against the session cap, so remounts stop building them (#13713)', async () => {
  const counts = buildThenFailOnControls(new TypeError('control failed'));
  mock.method(posthog, 'captureException', () => undefined);

  for (let mount = 0; mount < SESSION_CONSTRUCTION_CAP + 2; mount += 1) {
    await mountUntilFallback();
    cleanup();
  }

  assert.equal(counts.constructed, SESSION_CONSTRUCTION_CAP, 'no map is built after the cap');
  assert.equal(counts.released, SESSION_CONSTRUCTION_CAP, 'and each one built is released');
  assert.deepEqual(uncaught, []);
});
