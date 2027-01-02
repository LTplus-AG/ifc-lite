/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 3DBAG area pages to one buildings layer, through the real WASM decoder with only the network
 * replaced: each page keeps its own quantized frame, whatever is missing is reported, and one
 * decoder handle per page is freed.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeContextSnapshotGlb } from '@ifc-lite/site-context';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import { assertIssuesTranslated } from '@/test/translated-issues';
import { decodeThreeDBagArea } from './threeDBagAreaDecode';

const wasmPath = fileURLToPath(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const skip = existsSync(wasmPath) ? false : 'Run pnpm build to supply the real WASM engine.';
if (!skip) initSync({ module: readFileSync(wasmPath) });

const bounds: [number, number, number, number] = [120_600, 487_100, 120_800, 487_300];
const ITEMS = 'https://archive.3dbag.nl/v20250903/api/features/collections/pand/items';
const FIRST = 'NL.IMBAG.Pand.0363100012168595';
const SECOND = 'NL.IMBAG.Pand.0363100012168597';
const THIRD = 'NL.IMBAG.Pand.0363100012168600';

type Surface = number[][];
const TRIANGLE: Surface = [[0, 1, 2]];
/** Vertices 0, 1 and 3 lie on one line, so this surface has no area. */
const LINE: Surface = [[0, 1, 3]];

/** Each building's own distance east of the page's `translate`, in metres. */
const EAST: Record<string, number> = { [FIRST]: 0, [SECOND]: 30, [THIRD]: 60 };

/** One building with one part; the vertices are millimetres from the page's `translate`. */
function building(id: string, surfaces: Surface[] = [TRIANGLE], lod = '2.2') {
  const x = EAST[id] * 1000;
  return {
    id, type: 'CityJSONFeature',
    vertices: [[x, 0, 0], [x + 10_000, 0, 0], [x, 10_000, 0], [x + 20_000, 0, 0]],
    CityObjects: {
      [id]: { type: 'Building', children: [`${id}-0`], geometry: [] },
      [`${id}-0`]: { type: 'BuildingPart', parents: [id], geometry: [{ type: 'MultiSurface', lod, boundaries: surfaces }] },
    },
  };
}

function page(features: ReturnType<typeof building>[], options: { matched?: number; next?: number; translate?: number[] } = {}) {
  return {
    type: 'FeatureCollection', numberReturned: features.length, numberMatched: options.matched ?? features.length, features,
    metadata: {
      type: 'CityJSON', version: '2.0', metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' },
      transform: { scale: [0.001, 0.001, 0.001], translate: options.translate ?? [120_600, 487_100, 0] },
    },
    links: options.next ? [{ rel: 'next', href: `${ITEMS}?bbox=${bounds.join(',')}&limit=100&offset=${options.next}` }] : [],
  };
}

/** Answer the area query with `pages` in order, and count the freed decoder handles. */
function serve(t: TestContext, ...pages: ReturnType<typeof page>[]) {
  const requested: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    requested.push(new URL(String(input)));
    const reply = pages[requested.length - 1];
    assert.ok(reply, `unexpected request ${requested.length}`);
    return Response.json(reply);
  });
  return { requested, freed: t.mock.method(IfcAPI.prototype, 'free').mock };
}

test('two pages with different frames become one layer in RD New and NAP', { skip }, async t => {
  const { requested, freed } = serve(t,
    page([building(SECOND), building(FIRST)], { matched: 3, next: 101 }),
    page([building(THIRD)], { matched: 3, translate: [120_699.125, 487_199, 3] }));
  const snapshot = await decodeThreeDBagArea(bounds);

  assert.deepEqual(requested.map(url => [url.origin + url.pathname, url.searchParams.get('bbox')]),
    [[ITEMS, bounds.join(',')], [ITEMS, bounds.join(',')]]);
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:28992', 'EPSG:5709']);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['buildings']);
  const [layer] = snapshot.layers;
  assert.deepEqual(layer.features.map(feature => feature.id),
    [FIRST, `${FIRST}-0`, SECOND, `${SECOND}-0`, THIRD, `${THIRD}-0`]);
  const drawn = layer.features.filter(feature => feature.mesh);
  const spans = drawn.map(({ id, origin, mesh }) => {
    assert.ok(mesh);
    const along = [0, 1, 2].map(axis => mesh.positions.filter((_, i) => i % 3 === axis).map(value => origin[axis] + value));
    return [id, ...along.map(values => [Math.min(...values), Math.max(...values)])];
  });
  assert.deepEqual(spans, [
    [`${FIRST}-0`, [120_600, 120_610], [487_100, 487_110], [0, 0]],
    [`${SECOND}-0`, [120_630, 120_640], [487_100, 487_110], [0, 0]],
    [`${THIRD}-0`, [120_759.125, 120_769.125], [487_199, 487_209], [3, 3]],
  ], 'every building keeps its own quantized vertices, read in metres');
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.coverage, { status: 'complete', requestedExtent: bounds, receivedExtent: bounds, reasons: [] });
  assert.equal(freed.callCount(), 2, 'one decoder handle per page');
  assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 0);
});

test('surfaces the decoder refuses, and buildings the service left out, make the layer partial', { skip }, async t => {
  const { freed } = serve(t, page([building(FIRST, [TRIANGLE, LINE])], { matched: 2 }));
  const snapshot = await decodeThreeDBagArea(bounds);
  const [layer] = snapshot.layers;

  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  const said = layer.coverage.reasons.join('\n');
  assert.match(said, /refused 1 source surfaces/);
  assert.match(said, /reported 2 matches .* returned 1 unique parent buildings/);
  assert.deepEqual(layer.issues.filter(issue => issue.code === '3dbag-area-partial').map(issue => issue.message), layer.coverage.reasons);
  // The decoder's own remark on a single surface stays in English.
  assertIssuesTranslated(layer.issues.filter(issue => issue.code === '3dbag-area-partial'));
  assert.equal(freed.callCount(), 1);
  assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 0);
});

test('an area filled up to its metadata limit still fits the snapshot', { skip }, async t => {
  const pages = Array.from({ length: 6 }, (_, number) => page(Array.from({ length: 8 }, (_, i) => {
    const id = `NL.IMBAG.Pand.${String(8 * number + i).padStart(16, '0')}`;
    EAST[id] = 8 * number + i;
    const feature = building(id);
    Object.assign(feature.CityObjects[id], { attributes: { sourceNote: 'x'.repeat(53_000) } });
    return feature;
  }), { matched: 48, next: 101 + 100 * number }));
  serve(t, ...pages);
  const snapshot = await decodeThreeDBagArea(bounds);
  assert.equal(snapshot.layers[0].features.length, 78, '39 buildings with one part each fit');
  assert.match(snapshot.layers[0].coverage.reasons.join(' '), /metadata work budget reached/);
  assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 2_000_000, 'the snapshot can be written');
});

test('an area with too many matches fails immediately when all buildings are required, without starting a decoder', async t => {
  const { requested, freed } = serve(t, page([building(FIRST)], { matched: 2001, next: 101 }));
  await assert.rejects(
    decodeThreeDBagArea(bounds, { requireAll: true }),
    /The 3DBAG buildings of this area cannot be loaded completely\. 3DBAG reported 2001 matches/,
  );
  assert.equal(requested.length, 1);
  assert.equal(freed.callCount(), 0);
});

test('an area without buildings fails with what the service said, without starting a decoder', async t => {
  const { freed } = serve(t, page([], { matched: 0 }));
  await assert.rejects(decodeThreeDBagArea(bounds), /3DBAG returned no buildings in RD New \[120600, 487100, 120800, 487300\]/);
  assert.equal(freed.callCount(), 0);
});

test('buildings without any drawable LoD2.2 surface fail instead of loading an empty layer', { skip }, async t => {
  const flat = serve(t, page([building(FIRST, [LINE])]));
  await assert.rejects(decodeThreeDBagArea(bounds), /no drawable LoD2\.2 geometry/);
  assert.equal(flat.freed.callCount(), 1);
  t.mock.restoreAll();

  const coarse = serve(t, page([building(FIRST, [TRIANGLE], '1.3')]));
  await assert.rejects(decodeThreeDBagArea(bounds), /no drawable LoD2\.2 geometry/);
  assert.equal(coarse.freed.callCount(), 1);
});

test('an unreachable service fails with its status', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(decodeThreeDBagArea(bounds), /3DBAG API returned HTTP 503/);
});

test('the decoder handle is freed when a page cannot be decoded', { skip }, async t => {
  const { freed } = serve(t, page([building(FIRST)]));
  t.mock.method(IfcAPI.prototype, 'parseThreeDBagCityJsonBytes', () => { throw new Error('unreadable page'); });
  await assert.rejects(decodeThreeDBagArea(bounds), /unreadable page/);
  assert.equal(freed.callCount(), 1);
});
