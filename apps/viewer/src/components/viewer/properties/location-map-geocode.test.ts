/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { geocodeSearch } from './location-map-geocode.js';

// #14678 — the open globe and the Location map share this search entry point.
it('resolves exact latitude, longitude pairs even without a geocoder', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  for (const [query, lat, lon] of [
    [' 47.3769, +8.5417 ', 47.3769, 8.5417],
    ['40.7128,-74.0060', 40.7128, -74.006],
    ['-23.5, 133.25', -23.5, 133.25],
    ['0, 0', 0, 0],
    ['90, -180', 90, -180],
    ['-90, 180', -90, 180],
  ] as const) {
    assert.deepEqual(await geocodeSearch(query), [{ lat, lon, display_name: query.trim() }]);
  }
  assert.equal(network.mock.callCount(), 0);
});

it('rejects coordinates beyond either axis locally without swapping or wrapping', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  for (const query of ['90.1, 12', '-91, 0', '0, -180.01', '47, 181', '   ']) {
    assert.deepEqual(await geocodeSearch(query), []);
  }
  assert.equal(network.mock.callCount(), 0);
});

it('keeps addresses with commas searchable and discards only unusable pins', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url.searchParams.get('q') ?? '');
    return Response.json([
      { lat: '40.7', lon: '-74', display_name: 'New York' },
      null,
      { lat: '40.7N', lon: '0', display_name: 'Partial number' },
      { lat: ' ', lon: '10', display_name: 'Missing latitude' },
      { lat: '1', lon: '-181', display_name: 'Outside globe' },
      { lat: '0', lon: '0', display_name: '  ' },
      { lat: '0', lon: '0.5', display_name: 'Equator' },
    ]);
  });
  const address = '12 Broadway, New York & vicinity';
  assert.deepEqual(await geocodeSearch(address), [
    { lat: 40.7, lon: -74, display_name: 'New York' },
    { lat: 0, lon: 0.5, display_name: 'Equator' },
  ]);
  assert.deepEqual(requests, [address]);
});

it('leaves the map usable when place search fails', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  assert.deepEqual(await geocodeSearch('Zürich'), []);
});
