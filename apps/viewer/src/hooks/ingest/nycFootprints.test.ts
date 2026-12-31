/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { decodeContextSnapshotGlb, encodeContextSnapshotGlb } from '@ifc-lite/site-context';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import { resolve } from '@/i18n/registry';
import { shownIssue } from '@/lib/site-context/shown-issue';
import { inspectFootprintGroundState } from '@/lib/site-context/site-context-snapshot';
import { decodeFootprintContext } from './footprintContextDecode';

// NYC OTI, Building Footprints, 2026-12-30. Two rows from the 113 intersecting
// this grid box, https://data.cityofnewyork.us/d/5zhs-2jue (NYC Open Data terms).
const bounds: [number, number, number, number] = [-73.9872, 40.747, -73.9836, 40.75];
const crs = 'EPSG:32618';
const courtyard = {
  doitt_id: '611951',
  feature_code: '2100',
  height_roof: '183.21',
  the_geom: { type: 'MultiPolygon', coordinates: [[
    [
      [-73.986050189142, 40.749234642134], [-73.98593350198, 40.749395785244], [-73.985916703066, 40.749418984735],
      [-73.985912792042, 40.749424387294], [-73.985950068794, 40.74943999942], [-73.98597941519, 40.749452289502],
      [-73.985957758887, 40.749482197179], [-73.985950020935, 40.749492882543], [-73.985906772217, 40.749552609639],
      [-73.985856344818, 40.749531491091], [-73.985810817116, 40.749594364239], [-73.985760321752, 40.749664096811],
      [-73.985726465446, 40.749710851406], [-73.985725994035, 40.749711503314], [-73.985475598693, 40.749606635986],
      [-73.985583836288, 40.749457162848], [-73.985620860962, 40.749406033129], [-73.985729972024, 40.749255352379],
      [-73.985815993169, 40.749136559211], [-73.986050189142, 40.749234642134],
    ],
    [
      [-73.985712351583, 40.749503698109], [-73.985791132191, 40.749535547051], [-73.985877173445, 40.749412453927],
      [-73.985798392942, 40.749380605044], [-73.985712351583, 40.749503698109],
    ],
  ]] },
};
const tower = {
  doitt_id: '778052',
  feature_code: '2100',
  height_roof: '1238.79032716',
  the_geom: { type: 'MultiPolygon', coordinates: [[
    [
      [-73.98608527878, 40.748921498021], [-73.98482339139, 40.74839078918], [-73.984909832216, 40.748271913883],
      [-73.985031089296, 40.74810515772], [-73.985157291953, 40.747931600537], [-73.98648794223, 40.748491226399],
      [-73.986469871701, 40.748516078254], [-73.986682947706, 40.748605687253], [-73.98655560005, 40.748780826345],
      [-73.98635802669, 40.748697735913], [-73.986345130771, 40.748715469858], [-73.98632962892, 40.748708950154],
      [-73.986312563843, 40.748732419825], [-73.986154048034, 40.748950418863], [-73.98608527878, 40.748921498021],
    ],
  ]] },
};

const grid = {
  minE: 585000, maxE: 586000, minN: 4511000, maxN: 4512000,
  cols: 2, rows: 2, heights: [17, 17, 17, 17], verticalCrs: 'EPSG:3855',
};
const unexpectedFallback = async (): Promise<never> => assert.fail('unexpected worldwide fallback');

test('NYC requests only the gridded area and suppresses 3D when terrain fails', async () => {
  const requests: Array<[string, RequestInit | undefined]> = [];
  const snapshot = await decodeFootprintContext(bounds, crs, '', 'source-heights', undefined, {
    fetch: async (url, init) => { requests.push([url, init]); return Response.json([tower, courtyard]); },
    readPublicFootprints: unexpectedFallback,
    readTerrainGround: async () => { throw new Error('missing terrain'); },
  });
  assert.equal(requests.length, 1);
  const [url, init] = requests[0];
  const { origin, pathname, searchParams } = new URL(url);
  assert.equal(origin + pathname, 'https://data.cityofnewyork.us/resource/5zhs-2jue.json');
  assert.equal(searchParams.get('$select'), 'doitt_id,feature_code,height_roof,the_geom');
  assert.match(searchParams.get('$where')!, /intersects.*-73\.9872 40\.747, -73\.9836 40\.747, -73\.9836 40\.75/);
  assert.equal(searchParams.get('$limit'), '4001');
  assert.equal(init?.credentials, 'omit');
  assert.equal(init?.redirect, 'error');
  assert.equal(init?.referrerPolicy, 'no-referrer');
  assert.equal(init?.cache, 'no-store');
  assert.equal(snapshot.sources[0].providerId, 'nyc-oti');
  assert.equal(snapshot.frame.verticalCrs, null);
  assert.equal(inspectFootprintGroundState(snapshot.layers[0]).status, 'ground-unavailable');
  assert.deepEqual(snapshot.layers[0].features.map(feature => feature.mesh), [null, null]);
});

test('OTI feet, projected corners and courtyard survive the shared 3D pipeline and snapshot replay', async t => {
  if (!existsSync(new URL(import.meta.resolve('@ifc-lite/tiles3d/context_metadata.wasm')))) {
    return t.skip('Build the tiles3d context WASM for real extrusion');
  }
  const seen: Array<{ rings: number[][][]; height: { kind: string; height_m: number } }> = [];
  const { extrudeContextMassing } = await import('@ifc-lite/tiles3d');
  const snapshot = await decodeFootprintContext(bounds, crs, '', 'source-heights', grid, {
    fetch: async () => Response.json([tower, courtyard, { ...tower, doitt_id: '1', height_roof: '0' }]),
    readPublicFootprints: unexpectedFallback,
    extrude: async json => {
      seen.push(...JSON.parse(json));
      return extrudeContextMassing(json);
    },
  });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].rings.length, 2, 'courtyard kept inside the same extrusion');
  // PROJ cs2cs OGC:CRS84 EPSG:32618, first vertex of the tower.
  const [x, y] = seen[0].rings[0][0];
  assert.ok(Math.hypot(x - 585595.2141, y - 4511379.9617) < 0.05);
  const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
  assert.equal(replay.frame.verticalCrs, grid.verticalCrs);
  assert.equal(replay.sources[0].frame.verticalCrs, null);
  assert.equal(replay.sources[0].rights.export, 'unknown');
  const layer = replay.layers[0];
  assert.deepEqual(layer.attribution.map(a => a.datasetId), ['5zhs-2jue']);
  assert.match(layer.attribution[0].text, /5zhs-2jue .*\d{4}-\d{2}-\d{2} .*sha256:[a-f0-9]{12} .*ft → m/);
  const [high, hollow, missing] = layer.features;
  assert.equal(high.sourceObjectId, 'nyc-778052');
  assert.ok(high.mesh && hollow.mesh);
  const elevations = high.mesh.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.abs(high.origin[2] + Math.max(...elevations) - (17 + 1238.79032716 * 0.3048)) < 0.001);
  assert.equal(high.origin[2] + Math.min(...elevations), 14, '3 m foundation below terrain');
  assert.equal(missing.mesh, null, 'zero is unavailable in source-heights mode');
  assert.equal(inspectFootprintGroundState(layer).unplacedCount, 1);
});

test('incomplete, unbounded and unusable city responses fall back as a whole', async () => {
  for (const response of [
    new Response(null, { status: 429 }), Response.json([]), Response.json([tower, tower]),
    Response.json([{ ...tower, height_roof: '0' }]), Response.json([tower, { ...courtyard, feature_code: '1003' }]),
    Response.json([tower, { ...courtyard, the_geom: { type: 'MultiPolygon', coordinates: [[[[40, -74]]]] } }]),
    Response.json(Array(4001).fill(tower)), Response.json([tower], { headers: { 'Content-Length': '9000000' } }),
  ]) {
    await assert.rejects(decodeFootprintContext(bounds, crs, '', 'estimated', grid, {
      fetch: async () => response, readPublicFootprints: async () => { throw new Error('worldwide'); },
    }), /worldwide/);
    assert.ok(response.bodyUsed || !response.body);
  }
});

test('worldwide footprints that stand in for the city say so in the language of the viewer', async t => {
  const outline = tower.the_geom.coordinates[0][0].slice(0, 3).flatMap(([x, y]) => [x - bounds[0], y - bounds[1], 0]);
  const snapshot = await decodeFootprintContext(bounds, crs, '', 'estimated', undefined, {
    fetch: async () => new Response(null, { status: 503 }),
    readTerrainGround: async () => { throw new Error('missing terrain'); },
    readPublicFootprints: async () => ({
      release: 'test', transport: { requests: 1, bytes: 1 },
      model: {
        version: '2.0', complete: true, diagnostics: [],
        metadata: {
          artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown',
          massing: 'disabled', trusted_placement: false, license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors, Overture Maps Foundation',
          terms_url: 'https://docs.overturemaps.org/attribution/',
        },
        features: [{
          id: 'overture-1', object_type: 'Building', parents: [], children: [], origin: [bounds[0], bounds[1], 0],
          attributes: { source_wkb_hex: '00', source_height: null, source_min_height: null },
          mesh: {
            positions: outline, normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
            parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
          },
        }],
      },
    }),
  });
  const { issues, attribution } = snapshot.layers[0];
  assert.deepEqual([snapshot.sources[0].providerId, attribution.some(credit => /New York/.test(credit.text))], ['overture-maps', false]);
  const notice = issues.find(issue => issue.code === 'nyc-buildings-fallback');
  assert.ok(notice);
  assert.match(notice.message, /New York City.*Overture Maps.*whole area/);
  t.after(() => setLocale('en'));
  registerLocale('de', de);
  setLocale('de');
  assert.match(shownIssue(notice, resolve), /^Die Gebäudedaten der Stadt New York konnten nicht verwendet werden/);
});

test('no city request for Flat 2D, New Jersey, or a box straddling the Hudson boundary', async () => {
  let requests = 0;
  const deps = {
    fetch: async () => { requests++; return Response.json([]); },
    readPublicFootprints: async () => { throw new Error('worldwide'); },
  };
  await assert.rejects(decodeFootprintContext(bounds, crs, '', 'planar', undefined, deps), /worldwide/);
  for (const west of [-74.04, -74.02]) {
    await assert.rejects(decodeFootprintContext([west, 40.747, west + 0.01, 40.75], crs, '', 'estimated', grid, deps), /worldwide/);
  }
  assert.equal(requests, 0);
});

test('cancellation while reading the city never triggers another provider', async () => {
  const controller = new AbortController();
  await assert.rejects(decodeFootprintContext(bounds, crs, '', 'estimated', grid, {
    signal: controller.signal, readPublicFootprints: unexpectedFallback,
    fetch: async () => { controller.abort(new Error('cancelled')); return Response.json([tower]); },
  }), /cancelled/);
});
