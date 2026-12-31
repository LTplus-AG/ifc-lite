/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The official area sources behind the worldwide panel, one layer per request: IGN (France),
 * Berlin buildings and ground, and the ground of Helsinki, England, the Netherlands and Austria. Only the
 * network is replaced; the source readers and the WASM decoder are the real ones, and the French, Finnish
 * and Dutch answers are recorded ones.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, gunzipSync } from 'node:zlib';
import { encodeContextSnapshotGlb, type ContextSnapshot } from '@ifc-lite/site-context';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import { assertIssuesTranslated } from '@/test/translated-issues';
import { decodeRegionalArea } from './regionalAreaDecode';
import { REGIONAL_AREA_PROVIDERS, type RegionalAreaProvider, type RegionalAreaRequest } from './regionalContextClient';

const wasmPath = fileURLToPath(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const skip = existsSync(wasmPath) ? false : 'Run pnpm build to supply the real WASM engine.';
if (!skip) initSync({ module: readFileSync(wasmPath) });

type Bounds = RegionalAreaRequest['bounds'];
const recorded = (name: string) =>
  Uint8Array.from(readFileSync(new URL(`../../../../../packages/site-context/test/fixtures/${name}`, import.meta.url)));

/** Answer every request with `reply`, and count the requests and the freed decoder handles. */
function serve(t: TestContext, reply: (url: URL) => Response) {
  const requested: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(String(input));
    requested.push(url);
    return reply(url);
  });
  return { requested, freed: t.mock.method(IfcAPI.prototype, 'free').mock };
}

const triangles = (layer: ContextSnapshot['layers'][number]) =>
  layer.features.reduce((sum, feature) => sum + (feature.mesh?.indices.length ?? 0) / 3, 0);

/** Every vertex the layer's triangles use, in source coordinates. */
function drawnPoints(layer: ContextSnapshot['layers'][number]): number[][] {
  return layer.features.flatMap(({ mesh, origin }) => mesh
    ? [...new Set(mesh.indices)].map(index => origin.map((value, axis) => value + mesh.positions[index * 3 + axis]))
    : []);
}
const rounded = (points: number[][]) => points.map(point => point.map(value => value.toFixed(2)).join(',')).sort();
const range = (points: number[][], axis: number) => [Math.min(...points.map(p => p[axis])), Math.max(...points.map(p => p[axis]))];

/** What the worker does next with a snapshot: it must be a file the loader can read. */
const assertEncodes = async (snapshot: ContextSnapshot) => assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 0);

// ---- IGN, France -----------------------------------------------------------

const PARIS: Bounds = [653_080, 6_861_880, 653_340, 6_862_140];
const ignTerrain = (data = recorded('france-paris/terrain.bil')) =>
  new Response(data, { headers: { 'Content-Type': 'image/x-bil;bits=32' } });

test('IGN buildings load at their Lambert-93 positions, and say which ones have no height', async t => {
  const { requested, freed } = serve(t, () =>
    new Response(recorded('france-paris/buildings.json'), { headers: { 'Content-Type': 'application/json' } }));
  const snapshot = await decodeRegionalArea({ provider: 'ign-france', layer: 'buildings', bounds: PARIS });

  assert.deepEqual(requested.map(url => url.pathname), ['/wfs/ows'], 'the ground is not asked for');
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:2154', 'EPSG:5720']);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['buildings']);
  const [layer] = snapshot.layers;
  assert.equal(layer.features.length, 200);
  assert.equal(layer.features.filter(feature => !feature.mesh).length, 4);
  // Whole footprints are kept, so a building may reach past the 130 m half-width.
  for (const { origin } of layer.features) {
    assert.ok(Math.abs(origin[0] - 653_210) < 200 && Math.abs(origin[1] - 6_862_010) < 200, `${origin} is at the site`);
  }
  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  assert.deepEqual(layer.issues.map(issue => [issue.code, issue.count]), [['ign-buildings-missing-height', 4]]);
  assertIssuesTranslated(layer.issues);
  assert.equal(freed.callCount(), 0, 'this source needs no WASM decoder');
  await assertEncodes(snapshot);
});

test('IGN ground covers the requested area', async t => {
  const { requested } = serve(t, () => ignTerrain());
  const snapshot = await decodeRegionalArea({ provider: 'ign-france', layer: 'terrain', bounds: PARIS });

  assert.equal(requested.length, 1);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['terrain']);
  const [layer] = snapshot.layers;
  assert.equal(triangles(layer), 130 * 130 * 2);
  const points = drawnPoints(layer);
  assert.deepEqual([range(points, 0), range(points, 1)], [[PARIS[0], PARIS[2]], [PARIS[1], PARIS[3]]]);
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.coverage, { status: 'complete', requestedExtent: PARIS, receivedExtent: PARIS, reasons: [] });
  await assertEncodes(snapshot);
});

test('IGN ground leaves out the cells next to a missing sample', async t => {
  const data = recorded('france-paris/terrain.bil');
  new DataView(data.buffer).setFloat32(0, -99_999, true);
  serve(t, () => ignTerrain(data));
  // Another area: a complete answer for the first one is kept for the session.
  const bounds: Bounds = [653_180, 6_861_980, 653_440, 6_862_240];
  const snapshot = await decodeRegionalArea({ provider: 'ign-france', layer: 'terrain', bounds });

  const [layer] = snapshot.layers;
  assert.equal(triangles(layer), 130 * 130 * 2 - 2);
  assert.ok(!drawnPoints(layer).some(([e, n]) => e === bounds[0] && n === bounds[3]), 'nothing is drawn at the missing sample');
  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  assert.deepEqual(layer.issues.map(issue => [issue.code, issue.count]), [['ign-terrain-nodata', 1]]);
  assertIssuesTranslated(layer.issues);
  await assertEncodes(snapshot);
});

// ---- Berlin ----------------------------------------------------------------

const BERLIN: Bounds = [391_844, 5_819_714, 391_846, 5_819_716];

/** The two-by-two metre coverage the ground service returns: rows from north to south. */
const berlinGround = (rows: string) => new Response(`Grid bounds: GeneralBounds[(391844.0, 5819714.0), (391846.0, 5819716.0)]
Grid CRS: PROJCS["ETRS89 / UTM zone 33N", AUTHORITY["EPSG","25833"]]
Grid range: GridEnvelope2D[0..1, 0..1]
Grid to world: PARAM_MT["Affine",
  PARAMETER["num_row", 3],
  PARAMETER["num_col", 3],
  PARAMETER["elt_0_2", 391844.5],
  PARAMETER["elt_1_1", -1.0],
  PARAMETER["elt_1_2", 5819715.5]]
Contents:
Band 0:
${rows}
`);

test('Berlin ground keeps the sample centres and heights', { skip }, async t => {
  const { requested, freed } = serve(t, () => berlinGround('35.1 35.2\n35.3 35.4'));
  const snapshot = await decodeRegionalArea({ provider: 'berlin-dgm1', layer: 'terrain', bounds: BERLIN });

  assert.equal(requested.length, 1);
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:25833', 'EPSG:7837']);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['terrain']);
  const [layer] = snapshot.layers;
  assert.deepEqual(rounded(drawnPoints(layer)), [
    '391844.50,5819714.50,35.30', '391844.50,5819715.50,35.10',
    '391845.50,5819714.50,35.40', '391845.50,5819715.50,35.20',
  ]);
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.coverage, { status: 'complete', requestedExtent: BERLIN, receivedExtent: BERLIN, reasons: [] });
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

test('Berlin ground outside the city raster is a gap, not a height of zero', { skip }, async t => {
  const { freed } = serve(t, () => berlinGround('35.1 35.2\n0.0 35.4'));
  const snapshot = await decodeRegionalArea({ provider: 'berlin-dgm1', layer: 'terrain', bounds: BERLIN });

  const [layer] = snapshot.layers;
  assert.deepEqual(rounded(drawnPoints(layer)),
    ['391844.50,5819715.50,35.10', '391845.50,5819714.50,35.40', '391845.50,5819715.50,35.20']);
  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  assert.ok(layer.issues.some(issue => issue.code === 'native-terrain-gap' && /1 missing samples/.test(issue.message)));
  assertIssuesTranslated(layer.issues);
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

const BERLIN_CRS = 'urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH';

/** A city tile holding one building with a flat 2 x 2 m roof at 40 m. */
const berlinCity = (id: string) => `<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns:bldg="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope srsName="${BERLIN_CRS}" srsDimension="3"/></gml:boundedBy><core:cityObjectMember><bldg:Building gml:id="${id}"><bldg:boundedBy><bldg:RoofSurface><bldg:lod2MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">391844 5819714 40 391846 5819714 40 391846 5819716 40 391844 5819716 40 391844 5819714 40</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod2MultiSurface></bldg:RoofSurface></bldg:boundedBy></bldg:Building></core:cityObjectMember></core:CityModel>`;

/** The one-file deflated ZIP the Berlin download service writes. */
function zip(name: string, text: string): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.from(text);
  const compressed = deflateRawSync(bytes);
  const start = Buffer.alloc(30);
  const directory = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  for (const [record, offset] of [[start, 0], [directory, 2]] as const) {
    record.writeUInt16LE(20, offset + 4);
    record.writeUInt16LE(8, offset + 8);
    record.writeUInt32LE(crc32(bytes), offset + 14);
    record.writeUInt32LE(compressed.length, offset + 18);
    record.writeUInt32LE(bytes.length, offset + 22);
    record.writeUInt16LE(name.length, offset + 26);
  }
  start.writeUInt32LE(0x04034b50);
  directory.writeUInt32LE(0x02014b50);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(start.length + name.length + compressed.length, 16);
  return Uint8Array.from(Buffer.concat([start, Buffer.from(name), compressed, directory, Buffer.from(name), end]));
}

const berlinTiles = (url: URL) => url.pathname.endsWith('/0.atom')
  ? new Response('<link href="https://gdi.berlin.de/data/a_lod2/atom/LoD2_391_5819.zip" rel="section"/>')
  : new Response(zip('LoD2_33_391_5819_1_BE.xml', berlinCity('DEBE1')));

test('Berlin buildings keep their id and surveyed roof position', { skip }, async t => {
  const { requested, freed } = serve(t, berlinTiles);
  const snapshot = await decodeRegionalArea({ provider: 'berlin-lod2', layer: 'buildings', bounds: BERLIN });

  assert.deepEqual(requested.map(url => url.pathname), ['/data/a_lod2/atom/0.atom', '/data/a_lod2/atom/LoD2_391_5819.zip']);
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:25833', 'EPSG:7837']);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['buildings']);
  const [layer] = snapshot.layers;
  assert.deepEqual(layer.features.map(feature => feature.id), ['DEBE1']);
  assert.deepEqual([...new Set(rounded(drawnPoints(layer)))], [
    '391844.00,5819714.00,40.00', '391844.00,5819716.00,40.00',
    '391846.00,5819714.00,40.00', '391846.00,5819716.00,40.00',
  ]);
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.coverage, { status: 'complete', requestedExtent: BERLIN, receivedExtent: BERLIN, reasons: [] });
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

test('a Berlin tile the decoder cannot read is reported, and the decoder handle is freed', { skip }, async t => {
  const { freed } = serve(t, berlinTiles);
  t.mock.method(IfcAPI.prototype, 'parseCityGmlBytes', () => { throw new Error('unreadable tile'); });
  const snapshot = await decodeRegionalArea({ provider: 'berlin-lod2', layer: 'buildings', bounds: BERLIN });

  const [layer] = snapshot.layers;
  assert.equal(layer.features.length, 0);
  assert.equal(layer.coverage.status, 'partial');
  assert.match(layer.coverage.reasons.join(' '), /unreadable tile/);
  assert.ok(layer.issues.some(issue => issue.code === 'berlin-lod2-gap' && /unreadable tile/.test(issue.message)));
  assertIssuesTranslated(layer.issues);
  assert.equal(freed.callCount(), 1);
});

// ---- Helsinki --------------------------------------------------------------

const HELSINKI: Bounds = [25_499_164, 6_670_225, 25_499_169, 6_670_230];

/** The recorded five-by-five crop, with the first `missingRows` rows marked as having no height. */
function helsinkiGround(missingRows = 0): Response {
  const data = recorded('helsinki-suomenlinna.tif');
  const view = new DataView(data.buffer);
  // One 16 x 16 tile of big-endian floats at byte 405.
  for (let row = 0; row < missingRows; row++) {
    for (let col = 0; col < 5; col++) view.setFloat32(405 + 4 * (row * 16 + col), -32_767);
  }
  return new Response(data, { headers: { 'Content-Type': 'image/tiff' } });
}

test('Helsinki ground is drawn on the metre grid around the requested area', { skip }, async t => {
  const { requested, freed } = serve(t, () => helsinkiGround());
  const snapshot = await decodeRegionalArea({ provider: 'helsinki', layer: 'terrain', bounds: HELSINKI });

  assert.equal(requested.length, 1);
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:3879', 'EPSG:3900']);
  assert.deepEqual(snapshot.sources.map(source => [source.providerId, source.datasetId]), [['helsinki', 'elevation-model']]);
  const [layer] = snapshot.layers;
  assert.equal(triangles(layer), 4 * 4 * 2);
  const points = drawnPoints(layer);
  assert.deepEqual([range(points, 0), range(points, 1)], [[25_499_164.5, 25_499_168.5], [6_670_225.5, 6_670_229.5]]);
  assert.equal(layer.complete, true);
  assert.equal(layer.coverage.status, 'complete');
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

/** Answers any request with sloping ground, in the encoding of the recorded crop: its header, then one tile of heights. */
function helsinkiSlope({ searchParams }: URL): Response {
  const [width, height] = ['width', 'height'].map(name => Number(searchParams.get(name)));
  const [west, south, east, north] = (searchParams.get('bbox') ?? '').split(',').map(Number);
  const heights = 405, data = new Uint8Array(heights + width * height * 4), view = new DataView(data.buffer);
  data.set(recorded('helsinki-suomenlinna.tif').subarray(0, heights));
  // Image width and height, then tile width and height.
  for (const tag of [18, 126]) view.setUint16(tag, width);
  for (const tag of [30, 138]) view.setUint16(tag, height);
  view.setUint32(162, width * height * 4);
  view.setFloat64(236, (east - west) / width);
  view.setFloat64(276, (south - north) / height);
  view.setFloat64(260, west);
  view.setFloat64(292, north);
  for (let i = 0; i < width * height; i++) view.setFloat32(heights + 4 * i, 10 + i % width / 100);
  return new Response(data, { headers: { 'Content-Type': 'image/tiff' } });
}

test('Helsinki ground covers every area the panel offers within what the mesher can draw', { skip }, async t => {
  // 100, 200 and 300 m around the grid cell of a site.
  for (const [half, spacing] of [[156, 1], [256, 2], [356, 2]]) {
    const bounds: Bounds = [25_499_500 - half, 6_670_500 - half, 25_499_500 + half, 6_670_500 + half];
    serve(t, helsinkiSlope);
    const [layer] = (await decodeRegionalArea({ provider: 'helsinki', layer: 'terrain', bounds })).layers;
    const cells = 2 * half / spacing - 1;
    assert.equal(triangles(layer), cells * cells * 2);
    assert.deepEqual([layer.complete, layer.coverage.status], [true, 'complete']);
    const { mesh } = layer.features[0];
    assert.ok(mesh);
    const last = mesh.positions.length - 3;
    assert.deepEqual([0, 1].map(axis => Math.abs(mesh.positions[last + axis] - mesh.positions[axis])), [cells * spacing, cells * spacing]);
    t.mock.restoreAll();
  }
});

test('Helsinki samples without a height leave a gap in the ground', { skip }, async t => {
  const { freed } = serve(t, () => helsinkiGround(1));
  const snapshot = await decodeRegionalArea({ provider: 'helsinki', layer: 'terrain', bounds: HELSINKI });

  const [layer] = snapshot.layers;
  assert.equal(triangles(layer), 3 * 4 * 2);
  assert.deepEqual(range(drawnPoints(layer), 1), [6_670_225.5, 6_670_228.5], 'the northern row is missing');
  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  assert.ok(layer.issues.some(issue => issue.code === 'native-terrain-gap' && issue.message === 'WCS returned missing terrain samples.'));
  assertIssuesTranslated(layer.issues);
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

test('a Helsinki area without a single height is refused by name', async t => {
  const { freed } = serve(t, () => helsinkiGround(5));
  await assert.rejects(decodeRegionalArea({ provider: 'helsinki', layer: 'terrain', bounds: HELSINKI }), /Helsinki elevation unavailable: no-data/);
  assert.equal(freed.callCount(), 0);
});

// ---- England ---------------------------------------------------------------

test('England ground is drawn from the published grid, up to the tile that is missing', async t => {
  const tile = recorded('england-dtm-tile.tif');
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/TQ38sw_DTM_1m.tif')) return new Response(null, { status: 404 });
    if (init?.method === 'HEAD') return new Response(null, { headers: { etag: '"tile"', 'content-length': String(tile.length) } });
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
    assert.ok(range);
    const body = tile.slice(Number(range[1]), Number(range[2]) + 1);
    return new Response(body, { status: 206, headers: {
      etag: '"tile"', 'content-length': String(body.length), 'content-range': `bytes ${range[1]}-${range[2]}/${tile.length}`,
    } });
  });
  const snapshot = await decodeRegionalArea({ provider: 'england-cog', layer: 'terrain', bounds: [534_960, 182_400, 535_040, 182_480] });

  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:27700', 'EPSG:5701']);
  const [layer] = snapshot.layers;
  const points = drawnPoints(layer);
  assert.deepEqual([range(points, 0), range(points, 1)], [[534_959.5, 534_999.5], [182_399.5, 182_480.5]]);
  // Row 2519 and column 4959 of the tile: 215 rows and 95 columns into its block.
  assert.ok(rounded(points).includes(`534959.50,182480.50,${(215 * 0.5 + 95 * 0.25).toFixed(2)}`));
  assert.equal(layer.complete, false);
  assert.ok(layer.issues.some(issue => issue.message === 'TQ38se_DTM_1m: HTTP 404'));
  await assertEncodes(snapshot);
});

// ---- Netherlands -----------------------------------------------------------

const DELFT: Bounds = [84_560, 447_560, 84_590, 447_590];

test('Dutch ground is drawn at its NAP heights, closed under buildings, and says so', async t => {
  const { requested, freed } = serve(t, () => new Response(recorded('ahn-delft.tif'), { headers: { 'Content-Type': 'image/tiff' } }));
  const snapshot = await decodeRegionalArea({ provider: 'pdok-ahn', layer: 'terrain', bounds: DELFT });

  assert.deepEqual(requested.map(url => url.host), ['service.pdok.nl']);
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:28992', 'EPSG:5709']);
  const [layer] = snapshot.layers;
  assert.equal(triangles(layer), 30 * 30 * 2);
  const points = drawnPoints(layer);
  assert.deepEqual([range(points, 0), range(points, 1)], [[DELFT[0], DELFT[2]], [DELFT[1], DELFT[3]]]);
  const [low, high] = range(points, 2);
  assert.ok(low > -0.5 && high < 1, `${low} to ${high} m has no spike`);
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.issues.map(issue => issue.code), ['ahn-ground-interpolated']);
  assert.equal(freed.callCount(), 0, 'this source needs no WASM decoder');
  await assertEncodes(snapshot);
});

// ---- Austria ---------------------------------------------------------------

const VIENNA: Bounds = [4_794_126, 2_808_668, 4_794_326, 2_808_868];

/** The BEV's files, and a Höhen-Grid of -0.463 m everywhere, the value of the worked example in EPSG:9275. */
function serveBevFiles(t: TestContext) {
  const file = Uint8Array.from(gunzipSync(recorded('bev-dtm-file.tif.gz')));
  const hosts = new Set<string>();
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    hosts.add(url.host);
    if (url.pathname === '/download/Hoehen_Grid/Hoehen_Grid_GeoTIFF.zip') return new Response(recorded('bev-height-grid.zip'));
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
    if (!range) return new Response(null, { headers: { etag: '"file"', 'content-length': String(file.length) } });
    const body = file.slice(Number(range[1]), Number(range[2]) + 1);
    return new Response(body, { status: 206, headers: {
      etag: '"file"', 'content-length': String(body.length), 'content-range': `bytes ${range[1]}-${range[2]}/${file.length}`,
    } });
  });
  return hosts;
}

test('Austrian ground is drawn at its published heights, and what is missing stays open and is named', async t => {
  const hosts = serveBevFiles(t);
  const whole = (await decodeRegionalArea({ provider: 'bev-als', layer: 'terrain', bounds: VIENNA })).layers[0];
  assert.deepEqual([...hosts], ['data.bev.gv.at']);
  assert.equal(triangles(whole), 200 * 200 * 2);
  assert.equal(whole.complete, true);

  // The file repeats its one block, in which the sample at row 20 and column 110 is missing.
  const [e, n] = [4_750_000 + 90 * 512 + 110, 2_850_000 - 82 * 512 - 20];
  const snapshot = await decodeRegionalArea({ provider: 'bev-als', layer: 'terrain', bounds: [e - 50, n - 50, e + 50, n + 50] });
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:3035', 'EPSG:9274']);
  const [layer] = snapshot.layers;
  assert.ok(!drawnPoints(layer).some(point => point[0] === e && point[1] === n), 'nothing is drawn at the missing sample');
  assert.ok(range(drawnPoints(layer), 2)[0] >= 150);
  assert.deepEqual([layer.complete, layer.coverage.status], [false, 'partial']);
  assert.deepEqual(layer.issues.map(issue => [issue.code, issue.count]), [['bev-ground-missing', 1]]);
  await assertEncodes(snapshot);
});

test('Austrian ground comes in the heights of the project, and says so', async t => {
  const hosts = serveBevFiles(t);
  const published = await decodeRegionalArea({ provider: 'bev-als', layer: 'terrain', bounds: VIENNA });
  for (const [provider, verticalCrs, up] of [['bev-als-trieste', 'EPSG:5778', 0.463], ['bev-als-vienna', 'EPSG:8881', 0.463 - 156.68]] as const) {
    const snapshot = await decodeRegionalArea({ provider, layer: 'terrain', bounds: VIENNA });
    assert.equal(snapshot.frame.verticalCrs, verticalCrs);
    assert.ok(Math.abs((snapshot.originHeight?.terrainHeight ?? NaN) - (published.originHeight?.terrainHeight ?? NaN) - up) < 1e-3, provider);
    const [layer] = snapshot.layers;
    assert.equal(layer.complete, true);
    assert.deepEqual(layer.issues.map(issue => issue.code), ['bev-heights-converted']);
    await assertEncodes(snapshot);
  }
  assert.deepEqual([...hosts], ['data.bev.gv.at']);
});

test('what goes wrong with the Austrian terrain is named in one sentence', async t => {
  const reasons: string[] = [];
  const load = async (bounds: Bounds, reply: (url: URL) => Response) => {
    const { requested } = serve(t, reply);
    await assert.rejects(decodeRegionalArea({ provider: 'bev-als', layer: 'terrain', bounds }), (error: Error) => reasons.push(error.message) > 0);
    t.mock.restoreAll();
    return requested.length;
  };
  // Beyond the last file nothing is asked for.
  assert.equal(await load([4_920_000, 2_810_000, 4_920_200, 2_810_200], () => new Response(null)), 0);
  await load(VIENNA, () => new Response(null));
  await load(VIENNA, () => { throw new TypeError('Failed to fetch'); });
  assert.deepEqual(reasons, [
    'The Austrian terrain model (BEV) does not cover this area.',
    'The Austrian terrain (BEV) was not loaded: The BEV sent a raster that cannot be used (no file length or version).',
    'The Austrian terrain (BEV) was not loaded: The BEV could not be reached (Failed to fetch).',
  ]);
});

// ---- USGS 3DEP, Midtown Manhattan ------------------------------------------

// Data available from U.S. Geological Survey, National Geospatial Program.
// 2026-12-30, 3DEPElevation/ImageServer/query and /exportImage for the 100 m
// privacy box. Unmodified responses (the TIFF is gzipped for this fixture).
const MIDTOWN: Bounds = [585502, 4511177, 585805, 4511490];
const nycRequest = (bounds = MIDTOWN) => decodeRegionalArea({ provider: 'nyc-3dep', layer: 'terrain', bounds });
const nycCatalog = readFileSync(new URL('./fixtures/nyc-3dep.json', import.meta.url), 'utf8');
const nycGrid = () => gunzipSync(readFileSync(new URL('./fixtures/nyc-3dep.tif.gz', import.meta.url)));
const asCatalog = (json = nycCatalog) => new Response(json, { headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const asGrid = (body: Uint8Array) => new Response(Uint8Array.from(body), { headers: { 'Content-Type': 'image/tiff' } });

test('NYC ground locks the exact NAVD88 primaries and places the real Float32 pixels at their centres', { skip }, async t => {
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new URL(url);
    calls.push(request);
    assert.equal(request.origin, 'https://elevation.nationalmap.gov');
    assert.deepEqual([init.credentials, init.referrerPolicy, init.redirect, init.cache], ['omit', 'no-referrer', 'error', 'no-store']);
    return request.pathname.endsWith('/query') ? asCatalog() : asGrid(nycGrid());
  });
  const snapshot = await nycRequest();
  assert.equal(calls.length, 2);
  const [query, image] = calls.map(url => url.searchParams);
  assert.equal(query.get('geometry'), '585501,4511175,585807,4511491');
  assert.equal(query.get('inSR'), '32618');
  assert.equal(image.get('bbox'), query.get('geometry'));
  assert.deepEqual(['bboxSR', 'imageSR', 'size', 'pixelType', 'format'].map(k => image.get(k)), ['32618', '32618', '153,158', 'F32', 'tiff']);
  assert.deepEqual(JSON.parse(image.get('renderingRule')!), { rasterFunction: 'None' });
  assert.deepEqual(JSON.parse(image.get('mosaicRule')!), {
    mosaicMethod: 'esriMosaicLockRaster', lockRasterIds: [100519, 21911, 90810], mosaicOperation: 'MT_FIRST',
  });
  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:32618', 'EPSG:5703']);
  const provider = snapshot.sources[0].provenance.provider;
  assert.ok(provider && typeof provider === 'object' && !Array.isArray(provider));
  assert.deepEqual(provider.lockRasterIds, [100519, 21911, 90810]);
  const [layer] = snapshot.layers;
  assert.equal(layer.complete, true);
  assert.ok(layer.attribution[0].text.includes('U.S. Geological Survey, National Geospatial Program'));
  assert.equal(triangles(layer), 152 * 157 * 2);
  const points = drawnPoints(layer);
  assert.deepEqual([range(points, 0), range(points, 1)], [[585502, 585806], [4511176, 4511490]]);
  // GDAL gdallocationinfo at column,row 0,0 and 152,157 plus 65,81 near the Empire State Building.
  for (const [x, y, z] of [[585502, 4511490, 14.84265], [585806, 4511176, 12.32980], [585632, 4511328, 15.19004]]) {
    assert.ok(points.some(([e, n, h]) => e === x && n === y && Math.abs(h - z) < 0.001));
  }
  await assertEncodes(snapshot);
});

test('NYC refuses other municipalities, oversized or shifted descriptors before sending coordinates', async t => {
  const { requested } = serve(t, () => asCatalog());
  for (const box of [[580500, 4507750, 580803, 4508063], [585502, 4511177, 587000, 4511490],
    [585503, 4511177, 585806, 4511490], [585502.1, 4511177, 585805, 4511490]] satisfies Bounds[]) {
    await assert.rejects(nycRequest(box), /coverage|extent/);
  }
  assert.equal(requested.length, 0);
});

test('NYC never exports an unlocked raster after a missing datum, overview or incomplete catalogue', async t => {
  const replies = [
    nycCatalog.replace('North American Vertical Datum of 1988 (NAVD 88)', 'Unknown'),
    nycCatalog.replace('"Category":1', '"Category":2'),
    nycCatalog.replace('"OBJECTID":21911', '"OBJECTID":90810'),
    nycCatalog.replace('{', '{"exceededTransferLimit":true,'),
    nycCatalog.padEnd(32_769),
  ];
  let next = 0;
  const { requested } = serve(t, () => asCatalog(replies[next++]));
  for (let i = 0; i < replies.length; i++) await assert.rejects(nycRequest(), /verified NAVD88/);
  assert.equal(requested.length, replies.length);
  assert.ok(requested.every(url => url.pathname.endsWith('/query')));
});

test('NYC rejects wrong projection, shifted origin, missing samples, masks and truncated terrain', async t => {
  const mutations = [
    (b: Buffer) => b.writeUInt16LE(32617, 456 + (4 + 13 * 4 + 3) * 2), // ProjectedCSTypeGeoKey
    (b: Buffer) => b.writeDoubleLE(585502, 408 + 3 * 8), // ModelTiepoint
    (b: Buffer) => b.writeFloatLE(NaN, 1152), // first sample
    (b: Buffer) => b.writeUInt32LE(1152, 8 + 2 + 18 * 12), // second image directory
  ];
  let body = nycGrid();
  const { requested } = serve(t, url => url.pathname.endsWith('/query') ? asCatalog() : asGrid(body));
  for (const mutate of mutations) {
    body = nycGrid();
    mutate(body);
    await assert.rejects(nycRequest(), /verified NAVD88/);
  }
  body = nycGrid().subarray(0, 4096);
  await assert.rejects(nycRequest(), /verified NAVD88/);
  assert.equal(requested.length, (mutations.length + 1) * 2);
});

// ---- A service that does not answer ----------------------------------------

const BEV_DOWN = [{ layer: 'terrain' as const, bounds: VIENNA, says: /The Austrian terrain \(BEV\) was not loaded: The BEV answered with HTTP 503/ }];
/** Areas no other test loads: IGN keeps complete answers for the session. */
const UNREACHABLE: Record<RegionalAreaProvider, Array<Omit<RegionalAreaRequest, 'provider'> & { says: RegExp }>> = {
  'ign-france': [
    { layer: 'terrain', bounds: [653_380, 6_862_180, 653_640, 6_862_440], says: /503/ },
    { layer: 'buildings', bounds: [653_380, 6_862_180, 653_640, 6_862_440], says: /503/ },
  ],
  'berlin-lod2': [{ layer: 'buildings', bounds: BERLIN, says: /Berlin LoD2 catalogue unavailable: .*503/ }],
  'berlin-dgm1': [{ layer: 'terrain', bounds: BERLIN, says: /Berlin DGM fallback unavailable: .*503/ }],
  'montreal-lod2': [{ layer: 'buildings', bounds: [295_620, 5_041_520, 295_645, 5_041_540], says: /Montréal LoD2 archive outremont-01-03 omitted: .*503/ }],
  'montreal-mnt': [{ layer: 'terrain', bounds: [295_620, 5_041_520, 295_640, 5_041_540], says: /Montréal MNT archive mnt-2015-outremont omitted: .*503/ }],
  'england-cog': [{ layer: 'terrain', bounds: [530_900, 179_900, 531_100, 180_100], says: /503/ }],
  'nyc-3dep': [{ layer: 'terrain', bounds: MIDTOWN, says: /USGS 3DEP/ }],
  'pdok-ahn': [{ layer: 'terrain', bounds: DELFT, says: /The Dutch terrain \(AHN\) was not loaded: PDOK answered with HTTP 503/ }],
  'bev-als': BEV_DOWN, 'bev-als-trieste': BEV_DOWN, 'bev-als-vienna': BEV_DOWN,
  'vienna-blocks': [{ layer: 'buildings', bounds: [1700, 340_700, 1800, 340_800], says: /Vienna's block model is not available/ }],
  'vienna-blocks-trieste': [{ layer: 'buildings', bounds: [1700, 340_700, 1800, 340_800], says: /Vienna's block model is not available/ }],
  helsinki: [{ layer: 'terrain', bounds: HELSINKI, says: /Helsinki elevation unavailable: source-unavailable/ }],
};

for (const provider of REGIONAL_AREA_PROVIDERS) {
  for (const { layer, bounds, says } of UNREACHABLE[provider]) {
    test(`${provider} ${layer}: a service that is down gives a reason and no geometry`, { skip }, async t => {
      const { requested, freed } = serve(t, () => new Response(null, { status: 503 }));
      const outcome = await decodeRegionalArea({ provider, layer, bounds }).then(
        ({ layers }) => {
          assert.ok(layers.every(entry => !entry.complete && entry.coverage.status !== 'complete'));
          return { features: layers.flatMap(entry => entry.features).length, reason: layers.flatMap(entry => entry.issues.map(issue => issue.message)).join(' ') };
        },
        (error: unknown) => ({ features: 0, reason: error instanceof Error ? error.message : String(error) }),
      );
      assert.ok(requested.length > 0);
      assert.equal(outcome.features, 0);
      assert.match(outcome.reason, says);
      // Berlin and Montréal buildings start their decoder next to the download; the others never reach it.
      assert.equal(freed.callCount(), provider === 'berlin-lod2' || provider === 'montreal-lod2' ? 1 : 0);
    });
  }
}

// ---- Montréal --------------------------------------------------------------

const MONTREAL_LOD2: Bounds = [295_620, 5_041_520, 295_645, 5_041_540];
const MONTREAL_MNT: Bounds = [295_620, 5_041_520, 295_640, 5_041_540];

test('Montréal Outremont LoD2 buildings keep pitched roof geometry in EPSG:2950 / CGVD28', { skip }, async t => {
  const archive = recorded('montreal-outremont-lod2.zip');
  t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(archive.length) } });
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), archive.length - 1);
      const body = archive.subarray(start, end + 1);
      return new Response(body, { status: 206, headers: { 'Content-Length': String(body.length), 'Content-Range': `bytes ${start}-${end}/${archive.length}` } });
    }
    return new Response(archive, { headers: { 'Content-Length': String(archive.length) } });
  });
  const freed = t.mock.method(IfcAPI.prototype, 'free').mock;
  const snapshot = await decodeRegionalArea({ provider: 'montreal-lod2', layer: 'buildings', bounds: MONTREAL_LOD2 });

  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:2950', 'EPSG:5713']);
  const [layer] = snapshot.layers;
  assert.equal(layer.complete, true);
  assert.deepEqual(layer.features.map(feature => feature.id), ['1352993']);
  assert.ok(layer.features[0]?.mesh?.parts?.some(part => part.name === 'roof'));
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);
});

test('Montréal Outremont 2015 MNT TIN decodes to a CGVD28 terrain mesh and translates missing-sample issues', { skip }, async t => {
  const tin = recorded('montreal-outremont-mnt.zip');
  const { freed } = serve(t, () => new Response(tin, { status: 200 }));
  const snapshot = await decodeRegionalArea({ provider: 'montreal-mnt', layer: 'terrain', bounds: MONTREAL_MNT });

  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:2950', 'EPSG:5713']);
  const [layer] = snapshot.layers;
  assert.equal(layer.complete, true);
  const [low, high] = range(drawnPoints(layer), 2);
  assert.ok(low > 85 && high < 102, `${low} to ${high} m CGVD28`);
  assert.equal(freed.callCount(), 1);
  await assertEncodes(snapshot);

  const partial = await decodeRegionalArea({ provider: 'montreal-mnt', layer: 'terrain', bounds: [295_620, 5_041_520, 295_660, 5_041_560] });
  assert.equal(partial.layers[0].complete, false);
  assertIssuesTranslated(partial.layers[0].issues);
});

const VIENNA_CITY: Bounds = [1700, 340_700, 1800, 340_800];
const viennaBlock = {
  type: 'FeatureCollection', numberMatched: 1, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::31256' } },
  features: [{
    type: 'Feature', properties: { FMZK_ID: 1, BW_GEB_ID: 2, O_KOTE: 28, U_KOTE: null, T_KOTE: 20, HOEHE_DGM: 20.2 },
    geometry: { type: 'Polygon', coordinates: [[[1740, 340_740], [1750, 340_740], [1750, 340_748], [1740, 340_748], [1740, 340_740]]] },
  }],
};

test('Vienna blocks come directly from data.wien.gv.at in Wiener Null and Trieste heights', { skip }, async t => {
  for (const [provider, verticalCrs, baseZ, expectedCodes] of [
    ['vienna-blocks', 'EPSG:8881', 20, ['vienna-blocks']],
    ['vienna-blocks-trieste', 'EPSG:5778', 176.68, ['vienna-blocks', 'vienna-heights-converted']],
  ] as const) {
    const { requested, freed } = serve(t, () => new Response(JSON.stringify(viennaBlock), { headers: { 'content-type': 'application/json' } }));
    const snapshot = await decodeRegionalArea({ provider, layer: 'buildings', bounds: VIENNA_CITY });
    assert.equal(requested.length, 1);
    assert.match(String(requested[0]), /^https:\/\/data\.wien\.gv\.at\/daten\/geo\?/);
    assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:31256', verticalCrs]);
    assert.equal(snapshot.layers[0].features.length, 1);
    assert.ok(Math.abs(snapshot.layers[0].features[0].origin[2] - baseZ) < 1e-6);
    assert.deepEqual(snapshot.layers[0].issues.map(issue => issue.code), expectedCodes);
    assert.equal(freed.callCount(), 0);
  }
});
