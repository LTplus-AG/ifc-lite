/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Cartesian3, Cartographic, Ray } from 'cesium';
import { act } from 'react';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { probeMapWebglSupport, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { resetCesiumStub, StubViewer, stubViewers } from '@/test/cesium-stub';
import { stubTerrainTiles, type TerrainTiles } from '@/test/terrain-tiles';
import { PlacementGlobe } from './PlacementGlobe';

const text = (key: Parameters<typeof resolve>[0]) => document.body.textContent?.includes(resolve(key)) ?? false;
let tiles: TerrainTiles | undefined;
/** The signal of every terrain request, in order. */
let requests: AbortSignal[] = [];
let clickGlobe: (event: { position: unknown }) => void;

beforeEach(() => {
  resetCesiumStub();
  resetMapWebglSupportForTests();
  probeMapWebglSupport(() => ({ getContext: () => ({ getExtension: () => null }) }) as never);
  useViewerStore.setState({ cesiumDataSource: 'osm-map', cesiumIonToken: '' });
  // The terrain service takes every request and never answers.
  tiles = stubTerrainTiles(100, { answer: new Promise<void>(() => {}) });
  const silent = globalThis.fetch;
  requests = [];
  globalThis.fetch = (input, init) => { requests.push(init!.signal!); return silent(input, init); };
});
afterEach(async () => {
  cleanup();
  tiles?.restore();
  resetMapWebglSupportForTests();
  resetCesiumStub();
  await settle();
});

/** The open globe, seen from 300 m above `at`; `photorealistic` tiles leave it without a surface of its own. */
async function openGlobe(at: { lon: number; lat: number }, photorealistic = false) {
  const camera = { setView() {}, positionCartographic: new Cartographic(0, 0, 300),
    pickEllipsoid: () => Cartesian3.fromDegrees(at.lon, at.lat),
    getPickRay: () => {
      const origin = Cartesian3.fromDegrees(at.lon, at.lat, 300);
      return new Ray(origin, Cartesian3.negate(Cartesian3.normalize(origin, new Cartesian3()), new Cartesian3()));
    } };
  Object.assign(StubViewer.prototype, {
    camera, entities: { add: () => ({ id: 'pin' }) },
    screenSpaceEventHandler: { removeInputAction() {}, setInputAction(action: typeof clickGlobe) { clickGlobe = action; } },
  });
  const appliedHeights: number[] = [];
  render(<PlacementGlobe modelId="m" crs={{ id: 2, name: 'EPSG:2154', mapUnitScale: 1 }} lengthUnitScale={1}
    conversion={{ id: 3, sourceCRS: 1, targetCRS: 2, eastings: 0, northings: 0, orthogonalHeight: 0 }}
    onApply={site => appliedHeights.push(site.draft.orthogonalHeight)} />);
  await waitFor(() => text('properties.globe.ready'), 'the globe is ready');
  Object.assign(stubViewers[0].scene, { pick: () => undefined });
  Object.assign(stubViewers[0].scene.globe, { show: !photorealistic, pick: () => undefined });
  return appliedHeights;
}
const clickAt = () => act(async () => { clickGlobe({ position: {} }); });

test('#14679 closing the globe stops the ground height read of its pin', async () => {
  await openGlobe({ lon: 2.31, lat: 48.86 });
  await clickAt();
  await waitFor(() => requests.length === 1, 'the ground height is asked for');
  assert.equal(requests[0].aborted, false);
  const close = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === resolve('common.close'));
  assert.ok(close);
  click(close);
  await settle();
  assert.equal(requests[0].aborted, true);
  assert.equal(requests.length, 1, 'and nothing more is asked for');
});

test('#14679 a new pin stops the reads of the one before, on photorealistic tiles too', async () => {
  for (const photorealistic of [false, true]) {
    await openGlobe({ lon: 2.32, lat: 48.86 }, photorealistic);
    requests.length = 0;
    await clickAt();
    await waitFor(() => requests.length === 1, 'the ground height is asked for');
    await clickAt();
    await waitFor(() => requests.length === 2, 'and again for the second pin');
    assert.deepEqual(requests.map(signal => signal.aborted), [true, false]);
    cleanup();
    resetCesiumStub();
  }
});

test('#14679 a failed read at the refined pin cannot save a sea-level placement', async () => {
  tiles?.restore();
  tiles = stubTerrainTiles(100, { zoom: 17 });
  const serve = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = (input, init) => ++reads === 1 ? serve(input, init) : Promise.resolve(new Response(null, { status: 503 }));
  const applied = await openGlobe({ lon: 2.34, lat: 48.86 }, true);
  await clickAt();
  await waitFor(() => text('properties.georef.groundUnavailable'), 'the refined pin needs its own terrain height');
  assert.deepEqual(tiles.zooms, [17], 'the initial terrain tile was served');
  assert.ok(reads > 1, 'the contact point was sampled separately');
  const apply = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === resolve('properties.globe.apply'));
  assert.ok(apply?.disabled, 'no draft can be applied');
  assert.equal(text('properties.globe.noTerrain'), false, 'no zero-height preview');

  tiles.restore();
  tiles = stubTerrainTiles(36, { zoom: 17 });
  await clickAt();
  await waitFor(() => !apply.disabled, 'the same pick can be retried when terrain is available');
  click(apply);
  assert.deepEqual(applied, [36], 'only the refined height is applied, never zero or the initial 100 m');
});

test('#14679 one time limit covers a whole pick, both of its reads', async (t: TestContext) => {
  const limits: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const limit = new AbortController();
    limits.push(limit);
    return limit.signal;
  });
  await openGlobe({ lon: 2.33, lat: 48.86 }, true);
  await clickAt();
  await waitFor(() => requests.length === 1, 'the ground under the click is asked for');
  // Every limit that has started by now runs out.
  await act(async () => { for (const limit of limits) limit.abort(new DOMException('Timeout', 'TimeoutError')); });
  await waitFor(() => text('properties.georef.groundUnavailable'), 'the failed terrain read is explained');
  assert.equal(requests.length, 1, 'the second read does not start a new wait');
});
