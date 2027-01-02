/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { buildRegionalCoverageSummary, regionalHeightCandidates } from './regional-coverage';
import { DEFAULT_ADAPTERS } from './worldwide-adapters';
import { regionalCoverageSummary } from './regional-coverage-summary';

test('the coverage list names only what the viewer can load', () => {
  const summary = buildRegionalCoverageSummary();
  assert.deepEqual(regionalCoverageSummary(), summary, 'lightweight UI summary matches WORLDWIDE_CONTEXT_CATALOG');
  assert.deepEqual(Object.fromEntries(summary.map(entry => [entry.id, entry.layers])), {
    switzerland: ['terrain', 'buildings', 'parcel'],
    netherlands: ['terrain', 'buildings'],
    england: ['terrain'],
    france: ['terrain', 'buildings'],
    austria: ['terrain'],
    berlin: ['terrain', 'buildings'],
    helsinki: ['terrain'],
    vienna: ['terrain', 'buildings'],
    nyc: ['terrain'],
    global: ['terrain', 'buildings'],
  });
});

test('global coverage keeps EPSG:3855 with both worldwide services and with each alone', () => {
  for (const [label, services, layers] of [
    ['both', { elevation: true, footprints: true }, ['terrain', 'buildings']],
    ['elevation only', { elevation: true, footprints: false }, ['terrain']],
    ['footprints only', { elevation: false, footprints: true }, ['buildings']],
  ] as const) {
    const summary = buildRegionalCoverageSummary(services);
    assert.deepEqual(regionalCoverageSummary(services), summary, label);
    const global = summary.find(entry => entry.id === 'global');
    assert.deepEqual(global && { layers: global.layers, heights: global.heights }, { layers: [...layers], heights: ['EPSG:3855'] }, label);
  }
  const neither = buildRegionalCoverageSummary({ elevation: false, footprints: false });
  assert.deepEqual(regionalCoverageSummary({ elevation: false, footprints: false }), neither, 'neither');
  assert.equal(neither.find(entry => entry.id === 'global'), undefined, 'neither');
});

test('an entry named after a country is offered all over it, not only in its best-known city', () => {
  const systems = Object.fromEntries(buildRegionalCoverageSummary().map(entry => [entry.id, entry]));
  for (const [id, city, lon, lat] of [
    ['netherlands', 'Groningen', 6.5665, 53.2194], ['netherlands', 'Middelburg', 3.6136, 51.4988],
    ['england', 'Manchester', -2.2426, 53.4808], ['england', 'Plymouth', -4.1427, 50.3755],
    ['france', 'Marseille', 5.3698, 43.2965], ['france', 'Brest', -4.4861, 48.3904],
    ['austria', 'Bregenz', 9.7471, 47.503], ['austria', 'Graz', 15.4395, 47.0707],
  ] as const) {
    const { crs, heights } = systems[id];
    assert.ok(heights.length && heights.every(height => regionalHeightCandidates(around(lon, lat), crs).includes(height)), city);
  }
});

test('Vienna is listed with the heights in which both its terrain and its buildings can be used', () => {
  const systems = Object.fromEntries(buildRegionalCoverageSummary().map(entry => [entry.id, entry]));
  assert.deepEqual([systems.vienna.heights, systems.austria.heights], [['EPSG:8881', 'EPSG:5778'], ['EPSG:5778', 'EPSG:9274']]);
  const served = (layer: 'terrain' | 'buildings') => ['EPSG:8881', 'EPSG:5778', 'EPSG:9274'].filter(height => WORLDWIDE_CONTEXT_CATALOG.datasets.some(dataset =>
    DEFAULT_ADAPTERS.includes(dataset.adapterId) && ['bev', 'stadt-wien'].includes(dataset.providerId) && dataset.layers.includes(layer) && dataset.frame.verticalCrs === height));
  assert.deepEqual(served('buildings'), systems.vienna.heights);
  assert.deepEqual(served('terrain'), ['EPSG:8881', 'EPSG:5778', 'EPSG:9274']);
});

const around = (lon: number, lat: number): [number, number, number, number] => [lon - 0.003, lat - 0.003, lon + 0.003, lat + 0.003];

test('regionalHeightCandidates lists regional datums first, then EPSG:3855', () => {
  assert.deepEqual(regionalHeightCandidates(around(2.2945, 48.8584), 'EPSG:2154'), ['EPSG:5720', 'EPSG:3855']);
  assert.deepEqual(regionalHeightCandidates(around(4.8922, 52.3731), 'EPSG:28992'), ['EPSG:5709', 'EPSG:3855']);
  assert.deepEqual(regionalHeightCandidates(around(-0.1246, 51.5007), 'EPSG:27700'), ['EPSG:5701', 'EPSG:3855']);
  assert.deepEqual(regionalHeightCandidates([-73.9872, 40.747, -73.9836, 40.75], 'EPSG:32618'), ['EPSG:5703', 'EPSG:3855']);
  // 40.7499 - 40.747 is 0.002899999999996794 in binary, yet the box is 29 steps high and allowed; 28 are too few.
  assert.deepEqual(regionalHeightCandidates([-73.9872, 40.747, -73.9836, 40.7499], 'EPSG:32618'), ['EPSG:5703', 'EPSG:3855'], 'smallest height');
  assert.deepEqual(regionalHeightCandidates([-73.9872, 40.747, -73.9836, 40.7498], 'EPSG:32618'), ['EPSG:3855'], 'too small');
  assert.deepEqual(regionalHeightCandidates([-74.048, 40.717, -74.0444, 40.72], 'EPSG:32618'), ['EPSG:3855'], 'Jersey City');
  // Montréal stays degraded without `montreal-download-transport`, so browser-direct candidates keep EPSG:3855 only.
  assert.deepEqual(regionalHeightCandidates(around(-73.6175, 45.5144), 'EPSG:2950'), ['EPSG:3855']);
  assert.deepEqual(regionalHeightCandidates(around(139.6917, 35.6895), 'EPSG:32654'), ['EPSG:3855']);
});

test('an Austrian project is offered the heights it is likely to have before those of the terrain model', () => {
  // Trieste heights are for cadastre and construction, EVRF2000 for geodesy; Vienna has a system of its own.
  assert.deepEqual(regionalHeightCandidates(around(15.4395, 47.0707), 'EPSG:31256'), ['EPSG:5778', 'EPSG:9274', 'EPSG:3855'], 'Graz');
  assert.deepEqual(regionalHeightCandidates(around(9.7471, 47.503), 'EPSG:31254'), ['EPSG:5778', 'EPSG:9274', 'EPSG:3855'], 'Bregenz');
  assert.deepEqual(regionalHeightCandidates(around(16.3731, 48.2085), 'EPSG:31256'), ['EPSG:5778', 'EPSG:8881', 'EPSG:9274', 'EPSG:3855'], 'Vienna');
  for (const datum of ['EPSG:5778', 'EPSG:8881', 'EPSG:9274']) {
    assert.deepEqual(regionalHeightCandidates(around(16.3731, 48.2085), 'EPSG:31256', datum), [datum], 'a federation keeps the heights of its reference model');
  }
  assert.deepEqual(regionalHeightCandidates(around(15.4395, 47.0707), 'EPSG:31256', 'EPSG:8881'), [], 'Wiener Null ends at the city');
});

test('a neighbouring country is not offered the height reference of a source that reaches past its border', () => {
  for (const [city, lon, lat, crs] of [
    ['Antwerp', 4.4025, 51.2194, 'EPSG:31370'], ['Duisburg', 6.7623, 51.4344, 'EPSG:25832'],
    ['Bratislava', 17.1077, 48.1486, 'EPSG:5514'], ['Lindau', 9.6843, 47.5460, 'EPSG:25832'],
    ['Brussels', 4.3517, 50.8503, 'EPSG:31370'], ['Aachen', 6.0839, 50.7753, 'EPSG:25832'],
  ] as const) assert.deepEqual(regionalHeightCandidates(around(lon, lat), crs), ['EPSG:3855'], city);
  assert.deepEqual(regionalHeightCandidates(around(2.2945, 48.8584), 'EPSG:3949'), ['EPSG:5720', 'EPSG:3855'], 'Paris in Lambert CC49');
});

test('regionalHeightCandidates keeps to the federation datum and to sources covering the whole area', () => {
  assert.deepEqual(regionalHeightCandidates(around(2.2945, 48.8584), 'EPSG:2154', 'EPSG:3855'), ['EPSG:3855']);
  assert.deepEqual(regionalHeightCandidates(around(2.2945, 48.8584), 'EPSG:2154', 'EPSG:5728'), []);
  assert.equal(regionalHeightCandidates([-40, 48.8, 2.3, 48.9], 'EPSG:2154').includes('EPSG:5720'), false, 'area reaches beyond France');
});
