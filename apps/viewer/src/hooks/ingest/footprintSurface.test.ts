/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English buildings without a height, measured on the Environment Agency's surface model over its own terrain. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import * as siteContext from '@ifc-lite/site-context';
import type { CityModelData, FootprintMassingOptions } from '@ifc-lite/site-context';
import de from '@/i18n/locales/de';
import { registerLocale, setLocale } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { shownIssue } from '@/lib/site-context/shown-issue';
import { datumGrid, LONDON } from '@/test/datum-grid';
import { decodeFootprintContext } from './footprintContextDecode';
import type { TerrainGroundGrid } from './terrainGroundGrid';

const { decodeContextSnapshotGlb, encodeContextSnapshotGlb, freezeContextSnapshot } = siteContext;
const ENGLAND_TERRAIN_DATASET_ID = 'ea-lidar-composite-dtm-1m-cog';

/** The viewport links this line to the official record, see `SiteContextAttribution`. */
const ENGLAND_SURFACE_CREDIT = '© Environment Agency copyright and/or database right 2022. All rights reserved. Lidar surface model (first return), surveyed 2016 to 2022';
const GROUND = 5;
const SURFACE_URL = 'https://data.source.coop/rebalance-earth/ea-dem/FZ_DSM/DEFLATE/TQ37nw_FZ_DSM_1m.tif';
/** The 200 m around the site, as the terrain that the viewer has loaded: samples lie half a metre off whole metres. */
const terrain: TerrainGroundGrid = {
  minE: 530_524.5000001, minN: 178_288.5, maxE: 530_724.4999999, maxN: 178_488.5, cols: 2, rows: 2, heights: [GROUND, GROUND, GROUND, GROUND],
  verticalCrs: 'EPSG:5701', sourceDatasetId: ENGLAND_TERRAIN_DATASET_ID,
};

/** Two outlines of about 14 m by 22 m without a height, or one with the given height. */
function buildings(height: number | null, [lon, lat]: readonly [number, number] = LONDON.wgs84): CityModelData {
  const [w, h] = [0.0002, 0.0002];
  return {
    version: '2.0', complete: true, diagnostics: [],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: [{ id: 'first', at: lon, height: null }, { id: 'second', at: lon + 0.0005, height }].slice(height === null ? 0 : 1).map(({ id, at, height: stated }) => ({
      id, object_type: 'Building', parents: [], children: [], origin: [at, lat, 0], attributes: {
        source_wkb_hex: '00', source_height: stated, source_min_height: null, polygons: [[[[at, lat], [at + w, lat], [at + w, lat + h], [at, lat + h], [at, lat]]]],
      },
      mesh: {
        positions: [0, 0, 0, w, 0, 0, 0, h, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
      },
    })),
  };
}

const extrude: NonNullable<FootprintMassingOptions['extrude']> = json => JSON.stringify((JSON.parse(json) as Array<{ id: string; rings: number[][][]; height: { kind: string; height_m: number } }>).map(({ id, rings, height }) => ({
  id, origin: [...rings[0][0], 0], positions: [0, 0, 0, 1, 0, 0, 0, 1, height.height_m], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
  parts: [{ name: 'wall', first_index: 0, index_count: 3 }], estimated: height.kind === 'estimated', height_provenance: height.kind === 'estimated' ? 'estimated-massing' : 'source-attribute-relative', height_m: height.height_m, min_height_m: 0,
})));

/**
 * The tile that the terrain reader of the package is tested with, moved 5 km south to the tile of the
 * site. Its height is `row % 256 / 2 + column % 256 / 4`, so 62 m in the middle of the first building.
 */
const TILE = (() => {
  const file = new Uint8Array(readFileSync(new URL('../../../../../packages/site-context/test/fixtures/england-dtm-tile.tif', import.meta.url)));
  const data = new DataView(file.buffer);
  const northernEdge = 250;
  assert.equal(data.getFloat64(northernEdge, true), 185_000, 'the tile states its northern edge here');
  data.setFloat64(northernEdge, 180_000, true);
  return file;
})();
const ROOF = 62;

interface Case { height?: number | null; mode?: FootprintMassingOptions['mode']; ground?: TerrainGroundGrid; serve?: (init?: RequestInit) => Response; signal?: AbortSignal }
async function load(t: TestContext, { height = null, mode = 'estimated', ground = terrain, serve = () => new Response(null, { status: 503 }), signal }: Case = {}) {
  t.mock.method(globalThis, 'fetch', async () => new Response(datumGrid(LONDON)));
  const requests: string[] = [];
  const [lon, lat] = LONDON.wgs84;
  const snapshot = await decodeFootprintContext([lon - 0.002, lat - 0.002, lon + 0.002, lat + 0.002], 'EPSG:27700', '', mode, ground, {
    readPublicFootprints: async () => ({ model: buildings(height), release: 'test', transport: { requests: 1, bytes: 1 } }),
    extrude, ...(signal ? { signal } : {}),
    fetch: async (url, init) => { requests.push(url); return serve(init); },
  });
  const about = (id: string) => (snapshot.layers[0].features.find(feature => feature.sourceObjectId === id)!.attributes.FootprintPreview as { Attributes: Record<string, unknown> }).Attributes;
  return { snapshot, requests, about, said: (code: string) => snapshot.layers[0].issues.find(issue => issue.code === code)?.message };
}

const partial = (init?: RequestInit) => {
  if (init?.method === 'HEAD') return new Response(null, { headers: { etag: '"dsm"', 'content-length': String(TILE.length) } });
  const [start, end] = (/^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '') ?? []).slice(1).map(Number);
  const body = TILE.slice(start, end + 1);
  return new Response(body, { status: 206, headers: { etag: '"dsm"', 'content-length': String(body.length), 'content-range': `bytes ${start}-${start + body.length - 1}/${TILE.length}` } });
};

test('a building without a height is measured, says so, and credits the survey', async t => {
  const { snapshot, requests, about, said } = await load(t, { serve: partial });
  assert.ok(requests.length > 0 && requests.every(url => url === SURFACE_URL), 'only the surface of the site is asked');
  assert.equal(said('building-heights-measured'), 'Building heights measured by lidar (Environment Agency): 2. Estimated, for lack of a usable measurement: 0.');
  assert.equal(said('building-heights-not-measured'), undefined);
  assert.ok(snapshot.layers[0].attribution.some(({ text, licence }) => text === ENGLAND_SURFACE_CREDIT && licence === 'Open Government Licence v3.0'));
  assert.equal(about('first').height_provenance, 'measured-surface-model');
  const height = Number(about('first').measured_height_m);
  assert.ok(Math.abs(height - (ROOF - GROUND)) < 1, `${height} m`);
  assert.equal(about('first').ground_elevation_m, GROUND);

  const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
  assert.deepEqual(replay.sources.map(source => [source.providerId, source.rights.export]), [['overture-maps', 'unknown'], ['environment-agency', 'allow']]);
  assert.match(String(replay.sources[0].provenance.rightsClassification), /must stay under ODbL/);
  assert.equal(replay.sources[1].provenance.rightsClassification, undefined, 'each source keeps its own terms');
  await assert.rejects(freezeContextSnapshot(await encodeContextSnapshotGlb(replay)), /does not explicitly allow export/, 'the outlines still decide what may be exported');
  assert.equal(siteContext.ENGLAND_TERRAIN_DATASET_ID, ENGLAND_TERRAIN_DATASET_ID);
});

test('at 500 m the surface is read every metre as at 200 m, and a larger terrain leaves the heights estimated', async t => {
  /** The terrain at 500 m has a sample every 2 m, on odd metres; the largest one spans 1,120 m. */
  const around = (span: number): TerrainGroundGrid => ({ ...terrain, minE: 530_101, minN: 177_901, maxE: 530_101 + span, maxN: 177_901 + span });
  const near = await load(t, { serve: partial });
  const wide = await load(t, { serve: partial, ground: around(1_120) });
  assert.ok(wide.requests.length > 0 && wide.requests.every(url => url === SURFACE_URL));
  for (const id of ['first', 'second']) {
    assert.equal(wide.about(id).height_provenance, 'measured-surface-model');
    assert.deepEqual([wide.about(id).measured_height_m, wide.about(id).measured_height_samples], [near.about(id).measured_height_m, near.about(id).measured_height_samples]);
  }

  const tooWide = await load(t, { serve: partial, ground: around(1_122) });
  assert.deepEqual(tooWide.requests, []);
  assert.deepEqual(['first', 'second'].map(id => tooWide.about(id).height_provenance), ['estimated-massing', 'estimated-massing']);
  assert.equal(tooWide.said('building-heights-not-measured'), 'No building height could be measured by lidar, so missing heights are estimated: DSM area exceeds 1,120 m on one axis');
});

test('where the surface cannot be read, every building is estimated as before and the reason is given', async t => {
  const { requests, about, said } = await load(t);
  assert.deepEqual(requests, [SURFACE_URL]);
  assert.deepEqual([about('first'), about('second')].map(attributes => attributes.height_provenance), ['estimated-massing', 'estimated-massing']);
  assert.equal(said('building-heights-not-measured'), 'No building height could be measured by lidar, so missing heights are estimated: TQ37nw_FZ_DSM_1m: HTTP 503');
  registerLocale('de', de);
  setLocale('de');
  try {
    assert.match(shownIssue({ code: 'building-heights-not-measured', severity: 'warning', message: said('building-heights-not-measured') ?? '' }, resolve), /^Keine Gebäudehöhe konnte per Lidar gemessen werden/);
  } finally {
    setLocale('en');
  }
});

test('a cancelled load ends, and is not taken for a missing surface', async t => {
  const run = new AbortController();
  const reason = new Error('cancelled by the user');
  await assert.rejects(load(t, { signal: run.signal, serve: () => { run.abort(reason); throw reason; } }), reason);
});

for (const [what, options] of [
  ['when the source states every height', { height: 12 }],
  ['for source heights only', { mode: 'source-heights' }],
  ['for flat outlines', { mode: 'planar' }],
  ['on terrain of another source', { ground: { ...terrain, sourceDatasetId: 'other' } }],
  ['on terrain that names no source', { ground: { ...terrain, sourceDatasetId: undefined } }],
  ['on terrain in other heights', { ground: { ...terrain, verticalCrs: 'EPSG:3855' } }],
] satisfies Array<[string, Case]>) {
  test(`no surface is requested ${what}`, async t => {
    const { requests, said } = await load(t, { ...options, serve: partial });
    assert.deepEqual(requests, []);
    assert.equal(said('building-heights-measured'), undefined);
    assert.equal(said('building-heights-not-measured'), undefined);
  });
}

test('no surface is requested outside England', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('not asked'); });
  const requests: string[] = [];
  const model = buildings(null, [9, 50]);
  const snapshot = await decodeFootprintContext([8.99, 49.99, 9.01, 50.01], 'EPSG:32632', '', 'estimated', { ...terrain, minE: 499_000, maxE: 501_000, minN: 5_530_000, maxN: 5_550_000 }, {
    readPublicFootprints: async () => ({ model, release: 'test', transport: { requests: 1, bytes: 1 } }), extrude,
    fetch: async url => { requests.push(url); return new Response(null, { status: 503 }); },
  });
  assert.deepEqual(requests, []);
  assert.equal(snapshot.sources.length, 1);
});
