/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { FOOTPRINT_PREVIEW_ADAPTER_ID, nearCountry } from '@ifc-lite/site-context';
import { writeArrayBuffer } from 'geotiff';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { requestCell } from './request-boxes';
import type { StreetscapeBounds } from './streetscape-plan';
import { planStreetscapeQueries, streetscapeArea } from './streetscape-queries';
import { clearWorldwideContextPlanCache, resolveWorldwideContextPlan } from './worldwide-context-plan';

const BOX: StreetscapeBounds = [1, 2, 3, 4];

const site = (lon: number, lat: number) => ({ radius: 100, cell: requestCell(lon, lat), project: async () => BOX });

async function servicesAt(lon: number, lat: number): Promise<string[]> {
  const { queries, unplaced } = await planStreetscapeQueries(site(lon, lat));
  assert.deepEqual(unplaced, []);
  return queries.map(query => query.provider);
}

test('a national street service is only asked for sites in or right beside its country (#13883)', async () => {
  for (const [name, lon, lat, services] of [
    ['Maastricht', 5.69, 50.85, ['bag', 'bgt']],
    ['Amsterdam', 4.90, 52.37, ['bag', 'bgt']],
    ['Paris', 2.35, 48.85, ['france']],
    ['Strasbourg', 7.75, 48.58, ['france']],
    ['Menton', 7.50, 43.775, ['france']],
    ['Helsinki', 24.94, 60.17, ['helsinki']],
    ['Berlin', 13.40, 52.52, ['berlin']],
    ['Vienna', 16.37, 48.21, ['vienna']],
    ['Luxembourg', 6.13, 49.61, []],
    ['Turin', 7.69, 45.07, []],
    ['Saarbrücken', 6.99, 49.24, []],
    ['Aachen', 6.08, 50.775, []],
    ['Antwerp', 4.40, 51.22, []],
    ['London', -0.12, 51.50, []],
  ] as const) assert.deepEqual(await servicesAt(lon, lat), services, name);
});

test('a country outline that cuts a grid cell does not tell the services on which side the site is (#14501)', async () => {
  const south = [6.99154, 52.52003] as const, north = [6.99154, 52.52013] as const;
  assert.deepEqual(requestCell(...south), requestCell(...north));
  assert.notEqual(nearCountry('NL', ...south), nearCountry('NL', ...north), 'the outline runs between them');
  assert.deepEqual(await servicesAt(...south), await servicesAt(...north));
});

test('a service that cannot be placed is named, not dropped', async t => {
  t.mock.method(console, 'warn', () => {});
  const fail = async () => { throw new Error('no projection'); };
  const plan = await planStreetscapeQueries({ ...site(4.90, 52.37), project: fail });
  assert.deepEqual(plan, { queries: [], unplaced: ['bag', 'bgt'] });
});

test('the WGS84 area reaches the radius from anywhere in the cell, or says how far it does', () => {
  const cell: StreetscapeBounds = [13.4, 52.52, 13.4015, 52.521];
  const metres = { lat: 111_320, lon: 111_320 * Math.cos((52.5205 * Math.PI) / 180) };
  for (const [provider, radius, limit] of [
    ['berlin', 100, undefined], ['osm', 100, undefined], ['berlin', 200, 180], ['osm', 500, 180],
    ['vienna', 200, undefined], ['vienna', 300, undefined], ['vienna', 500, 430],
  ] as const) {
    const { bounds: [west, south, east, north], limitedRadius } = streetscapeArea(cell, radius, provider);
    assert.equal(limitedRadius, limit, `${provider} at ${radius} m`);
    const reach = limitedRadius ?? radius;
    const [widest, highest] = provider === 'vienna' ? [Infinity, 0.009] : [500, 500 / metres.lat];
    for (const [gap, scale] of [[cell[0] - west, metres.lon], [east - cell[2], metres.lon], [cell[1] - south, metres.lat], [north - cell[3], metres.lat]]) {
      assert.ok(gap * scale >= reach - 0.01, `${radius} m: ${gap * scale} m beyond the cell`);
    }
    assert.ok((east - west) * metres.lat * Math.cos((south * Math.PI) / 180) <= widest && north - south <= highest, 'the reader admits it');
  }
});

test('London asks neither the own host nor a street service for OS buildings (#13880)', async t => {
  const original = useViewerStore.getState().models;
  // The Node runner disables datum grids. A zero-shift grid over London is
  // enough to admit British National Grid.
  const grid = writeArrayBuffer(new Float32Array(8), {
    width: 2, height: 2, SamplesPerPixel: [2],
    ModelPixelScale: [3, 3, 0], ModelTiepoint: [0, 0, 0, -2, 53, 0], GeographicTypeGeoKey: 4326,
  });
  const previousLoaders = configureCrsLoaders({ gridFile: async () => grid });
  const fetched = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  const base = fixtureModel('london');
  try {
    useViewerStore.setState({ models: new Map([[base.id, {
      ...base, geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
      spatialReference: spatialReferenceFromIfc({
        coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: 'EPSG:27700', mapUnitScale: 1 },
        mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 531_250, northings: 180_750,
          orthogonalHeight: 1, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      }),
    }]]) });
    const plan = await resolveWorldwideContextPlan(base.id, 500);
    assert.deepEqual(plan?.streetscape, { queries: [], unplaced: [] });
    assert.equal(plan?.layers.find(layer => layer.kind === 'buildings')?.dataset.adapterId, FOOTPRINT_PREVIEW_ADAPTER_ID);
    assert.equal(fetched.mock.callCount(), 0);
  } finally {
    configureCrsLoaders(previousLoaders);
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});
