/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Requests carry the site's grid cell and the radius, never the exact position (#14487). */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import proj4 from 'proj4';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { endsAtLimit, geographicBox, projectedBox, requestCell, type RequestBox } from './request-boxes';

const RADII = [100, 200, 300, 500];

/** Metres per degree of longitude and latitude on the WGS84 ellipsoid. */
function metresPerDegree(lat: number): [number, number] {
  const a = 6_378_137, e2 = 0.00669438, sin = Math.sin((lat * Math.PI) / 180), w = 1 - e2 * sin * sin;
  return [a / Math.sqrt(w) * Math.cos((lat * Math.PI) / 180), a * (1 - e2) / w ** 1.5].map(radius => (radius * Math.PI) / 180) as [number, number];
}

const LATITUDES = [84, ...Array.from({ length: 656 }, (_, i) => -80 + i * 0.25), 48.8584, 51.5072, 52.3676, 52.52, 60.1699, 63.302, 63.303];
const corners = ([west, south, east, north]: RequestBox): [number, number][] => [[west, south], [west, north], [east, south], [east, north]];

test('the grid cell holds the site and is at least 100 m wide at every latitude', () => {
  for (const lat of LATITUDES) for (const lon of [-180, -73.9857, -0.0005, 0, 5.12345, 24.9384, 180]) {
    const [west, south, east, north] = requestCell(lon, lat);
    assert.ok(west <= lon && lon <= east && south <= lat && lat <= north, `${lon}, ${lat}`);
    const [perLon, perLat] = metresPerDegree(Math.max(Math.abs(south), Math.abs(north)));
    // Only the rounding of the step to 0.0001° makes it wider, and next to ±180° the strip left over there.
    assert.ok((east - west - 0.000101) * perLon < (Math.abs(lon) === 180 ? 202 : 101), `${lon}, ${lat}`);
    assert.ok((east - west) * perLon >= 100 && (north - south) * metresPerDegree(0)[1] >= 100 && perLat >= 100, `${lon}, ${lat}`);
  }
});

test('the cells next to ±180° do not overlap their neighbours', () => {
  for (const lat of LATITUDES) for (const side of [-180, 180]) {
    const cell = requestCell(side, lat);
    const [inner, outer] = side < 0 ? [cell[2], cell[0]] : [cell[0], cell[2]];
    assert.equal(outer, side, `${lat}`);
    for (const part of [0.01, 0.5, 0.99]) assert.deepEqual(requestCell(inner + part * (outer - inner), lat), cell, `${lat}, ${side}`);
    const neighbour = requestCell(inner - Math.sign(side) * 0.0001, lat);
    assert.equal(side < 0 ? neighbour[0] : neighbour[2], inner, `${lat}, ${side}`);
  }
});

test('a box that has to end at ±180° or at the northern or southern limit says so', () => {
  for (const [lon, lat] of [[179.9995, -16.8], [-179.9995, -16.8], [0, 84], [0, -80]]) assert.ok(endsAtLimit(geographicBox(requestCell(lon, lat), 100)), `${lon}, ${lat}`);
  for (const [lon, lat] of [[179.99, -16.8], [-179.99, -16.8], [0, 83.99], [0, -79.99], [0, 0]]) assert.ok(!endsAtLimit(geographicBox(requestCell(lon, lat), 500)), `${lon}, ${lat}`);
});

test('every site of a cell gets the same boxes, whatever the radius, and they hold the radius around it', () => {
  for (const lat of LATITUDES.filter(value => Math.abs(value) < 79)) {
    const cell = requestCell(5.12345, lat);
    const [west, south, east, north] = cell;
    const inside = [0.001, 0.25, 0.5, 0.75, 0.999].flatMap(x => [0.001, 0.5, 0.999].map(y => [west + x * (east - west), south + y * (north - south)]));
    for (const [lon, y] of inside) assert.deepEqual(requestCell(lon, y), cell, `${lon}, ${y}`);
    for (const radius of RADII) {
      const box = geographicBox(cell, radius);
      for (const [lon, y] of corners(cell)) {
        const [perLon, perLat] = metresPerDegree(y);
        const reach = [(lon - box[0]) * perLon, (y - box[1]) * perLat, (box[2] - lon) * perLon, (box[3] - y) * perLat];
        // The sphere the box is measured on is up to 1 cm off over 500 m.
        assert.ok(Math.min(...reach) >= radius - 0.01, `${lat}, ${radius} m: ${reach}`);
      }
    }
  }
});

test('a projected box is the same cell in the metres of the source, widened by the radius', async () => {
  // Sites west and east of the central meridian, where the cell is turned against the metre grid.
  const sites = [['EPSG:25833', 13.4, 52.52], ['EPSG:3879', 24.94, 60.17], ['EPSG:2154', 2.35, 48.86], ['EPSG:2154', -4.49, 48.39], ['EPSG:2154', 7.75, 48.58]] as const;
  for (const [crs, lon, lat] of sites) {
    const cell = requestCell(lon, lat);
    const projection = await resolveProjectionId(crs);
    assert.ok(projection);
    const size = corners(await projectedBox(cell, 0, crs));
    const width = size[3][0] - size[0][0], height = size[3][1] - size[0][1];
    assert.ok(width >= 100 && height >= 100 && width < 125 && height < 125, `${crs}: ${width} x ${height}`);
    for (const radius of RADII) {
      const [west, south, east, north] = await projectedBox(cell, radius, crs);
      assert.deepEqual([east - west, north - south], [width + 2 * radius, height + 2 * radius]);
      for (const corner of corners(cell)) {
        const [x, y]: [number, number] = proj4('EPSG:4326', projection, corner);
        assert.ok(Math.min(x - west, y - south, east - x, north - y) >= radius, `${crs}, ${radius} m`);
      }
    }
  }
});

test('New York request bounds use renderer metres on a US survey foot grid (#16114)', async () => {
  const cell = requestCell(-73.943184956478, 40.715615886299);
  const [west, south, east, north] = await projectedBox(cell, 0, 'EPSG:2263');
  // Independent NAD83 control in packages/geo/src/__fixtures__/operation-controls.json.
  assert.ok(west <= 304800.609601 && east >= 304800.609601);
  assert.ok(south <= 60960.121920 && north >= 60960.121920);
  assert.ok(east - west < 125 && north - south < 125);
});
