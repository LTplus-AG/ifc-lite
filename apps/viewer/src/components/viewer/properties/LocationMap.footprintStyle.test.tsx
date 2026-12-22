/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The building footprint survives a basemap switch. MapLibre fires `style.load`
 * before tiles arrive, and `isStyleLoaded()` stays false until they do. Uses the
 * real MapLibre style with a worker that never answers, so tiles stay pending.
 */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as maplibre from 'maplibre-gl';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { FOOTPRINT_SOURCE } from './location-map-footprint.js';
import { LocationMap } from './LocationMap.js';

const conversion: MapConversion = { id: 50, sourceCRS: 10, targetCRS: 51, eastings: 500000, northings: 5500000, orthogonalHeight: 0 };
const crs: ProjectedCRS = { id: 51, name: 'EPSG:32632', mapUnitScale: 1 };
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 20 } };
const coordinateInfo: CoordinateInfo = {
  originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false,
};

const originalStore = useViewerStore.getState();
const originals = (['Worker', 'MessageChannel'] as const)
  .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

afterEach(() => {
  cleanup();
  mock.restoreAll();
  for (const [name, original] of originals) {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  }
  resetMapWebglSupportForTests();
  useViewerStore.setState(originalStore, true);
});

class SilentWorker extends EventTarget {
  postMessage(): void {}
  terminate(): void {}
}

/** MapLibre keeps its real channel open for good, which would keep the test process alive. */
class SilentChannel {
  readonly port1 = {};
  readonly port2 = { postMessage: () => {} };
}

/** A basemap whose tiles never arrive. */
const basemap = (url: string): maplibre.StyleSpecification => ({
  version: 8,
  sources: { base: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
  layers: [{ id: url.includes('dark') ? 'dark' : 'light', type: 'line', source: 'base' }],
});

it('draws the footprint again after a basemap switch while tiles still load', async () => {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: SilentWorker });
  Object.defineProperty(globalThis, 'MessageChannel', { configurable: true, writable: true, value: SilentChannel });
  mock.method(HTMLCanvasElement.prototype, 'getContext', (kind: string) => (kind === 'webgl2' ? { getExtension: () => null } : null));
  mock.method(maplibre.Map.prototype, '_setupPainter', function (this: maplibre.Map) {
    Reflect.set(this, 'painter', { destroy: () => {}, context: { gl: this.getCanvas().getContext('webgl2') } });
  });
  // Only drawing is stubbed; the style and its events are MapLibre's own.
  mock.method(maplibre.Map.prototype, 'resize', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Map.prototype, '_resizeInternal', () => undefined);
  mock.method(maplibre.Map.prototype, '_render', function (this: maplibre.Map) { return this; });
  mock.method(maplibre.Marker.prototype, 'addTo', function (this: maplibre.Marker) { return this; });
  const instance: { map?: maplibre.Map } = {};
  mock.method(maplibre.Map.prototype, 'addControl', function (this: maplibre.Map) { instance.map = this; return this; });
  // The style arrives after the call returns, as from the network.
  const setStyle = maplibre.Map.prototype.setStyle;
  mock.method(maplibre.Map.prototype, 'setStyle', function (this: maplibre.Map, url: string | null) {
    if (url === null) return setStyle.call(this, null); // teardown
    setTimeout(() => setStyle.call(this, basemap(url)), 0);
    return this;
  });

  const ui = render(<LocationMap mapConversion={conversion} projectedCRS={crs} coordinateInfo={coordinateInfo} />);
  await waitFor(() => !!instance.map?.getStyle(), 'the first basemap style loads');
  const { map } = instance;
  assert.ok(map);
  const styleId = () => map.getStyle().layers[0].id;
  const first = styleId();

  const toggle = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.toggleStyle')}"]`);
  assert.ok(toggle);
  click(toggle);
  await waitFor(() => styleId() !== first, 'the other basemap style loads');
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });

  assert.equal(map.isStyleLoaded(), false, 'tiles are still loading');
  assert.ok(map.getSource(FOOTPRINT_SOURCE), 'the footprint is on the new basemap');
});
