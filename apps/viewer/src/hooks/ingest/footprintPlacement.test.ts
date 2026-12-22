/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { CityModelData } from '@ifc-lite/site-context';
import { constantDatumGrid, LONDON, WESTERTOREN } from '@/test/datum-grid';
import { decodeFootprintContext } from './footprintContextDecode';

type Point = typeof WESTERTOREN | typeof LONDON;

/** One small building with its first corner on the point. */
function buildingAt([lon, lat]: readonly [number, number]): CityModelData {
  return {
    version: '2.0', complete: true, diagnostics: [],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: [{
      id: 'building', object_type: 'Building', parents: [], children: [], origin: [lon, lat, 0],
      attributes: { source_wkb_hex: '00', source_height: 12, source_min_height: null },
      mesh: {
        positions: [0, 0, 0, 0.00002, 0, 0, 0, 0.00002, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
      },
    }],
  };
}

function serveGrid(t: TestContext, respond: () => Response): string[] {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return respond();
  });
  return requests;
}

const bounds = ([lon, lat]: readonly [number, number]): [number, number, number, number] => [lon - 0.002, lat - 0.002, lon + 0.002, lat + 0.002];
const footprints = (point: Point) => async () => ({ model: buildingAt(point.wgs84), release: 'test', transport: { requests: 1, bytes: 1 } });

for (const [place, point, file] of [
  ['Amsterdam', WESTERTOREN, 'nl_nsgi_rdtrans2018.tif'],
  ['London', LONDON, 'uk_os_OSTN15_NTv2_OSGBtoETRS.tif'],
] as const) {
  test(`a building in ${place} is placed with the national datum grid`, async t => {
    const requests = serveGrid(t, () => new Response(constantDatumGrid(point.shift)));
    const snapshot = await decodeFootprintContext(bounds(point.wgs84), point.crs, '', 'planar', undefined, { readPublicFootprints: footprints(point) });
    const [east, north] = snapshot.layers[0].features[0].origin;
    const distance = Math.hypot(east - point.projected[0], north - point.projected[1]);
    assert.ok(distance < 0.1, `${distance.toFixed(2)} m away`);
    assert.deepEqual(requests, [`https://cdn.proj.org/${file}`]);
  });
}

test('buildings are refused, not drawn beside their place, when the datum grid cannot be loaded', async t => {
  t.mock.method(console, 'warn', () => {});
  serveGrid(t, () => new Response(null, { status: 503 }));
  await assert.rejects(
    decodeFootprintContext(bounds(WESTERTOREN.wgs84), 'EPSG:28992', '', 'planar', undefined, { readPublicFootprints: footprints(WESTERTOREN) }),
    /datum grid that EPSG:28992 needs is not available/,
  );
});

test('the ground under a building is read at the position of the building', async t => {
  serveGrid(t, () => new Response(constantDatumGrid(WESTERTOREN.shift)));
  // Terrain that rises 10 m per pixel to the east, or about 0.85 m per metre.
  const encoded = Uint8ClampedArray.from({ length: 512 * 512 * 4 }, (_, at) => {
    const height = 32_768 + 10 * (Math.floor(at / 4) % 512);
    return [height >> 8, height & 0xff, 0, 255][at % 4];
  });
  const snapshot = await decodeFootprintContext(bounds(WESTERTOREN.wgs84), 'EPSG:28992', '', 'source-heights', undefined, {
    readPublicFootprints: footprints(WESTERTOREN),
    fetch: async url => new Response(new Uint8Array([1]), { status: url.includes('/12/') ? 200 : 404 }),
    decodeTile: async () => encoded,
    extrude: json => JSON.stringify((JSON.parse(json) as { id: string; rings: number[][][] }[]).map(({ id, rings }) => ({
      id, origin: [...rings[0][0], 0], positions: [0, 0, 0, 1, 0, 0, 0, 1, 12], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
      parts: [{ name: 'wall', first_index: 0, index_count: 3 }], estimated: false, height_provenance: 'source-attribute', height_m: 12, min_height_m: 0,
    }))),
  });
  const preview = snapshot.layers[0].features[0].attributes.FootprintPreview as { Attributes: { ground_elevation_m?: number } };
  const pixel = (WESTERTOREN.wgs84[0] + 180) / 360 * 512 * 2 ** 12 - 0.5;
  const ground = preview.Attributes.ground_elevation_m ?? NaN;
  assert.ok(Math.abs(ground - 10 * (pixel % 512)) < 1.5, `${ground} m instead of ${10 * (pixel % 512)} m`);
});
