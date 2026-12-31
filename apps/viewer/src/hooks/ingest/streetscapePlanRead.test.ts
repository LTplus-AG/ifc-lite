/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The site plan as the worker reads it: the real readers and projection, with the network replaced. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { StreetscapePlan, StreetscapeWorkerRequest } from '@/lib/site-context/streetscape-plan';
import { datumGrid, WESTERTOREN } from '@/test/datum-grid';
import { deferred } from '@/test/race';
import { readPlanLayers } from './streetscapePlanRead';

type Answer = (url: URL, signal: AbortSignal | null) => Response | Promise<Response>;

const AMSTERDAM: StreetscapeWorkerRequest = {
  bounds: [4.8835, 52.3695, 4.8865, 52.3713],
  sources: [
    { provider: 'bag', bounds: [120_600, 487_100, 120_800, 487_300] },
    { provider: 'bgt', bounds: [120_600, 487_100, 120_800, 487_300] },
  ],
  fallback: { bounds: [4.8835, 52.3695, 4.8865, 52.3713] },
};
const VIENNA: StreetscapeWorkerRequest = {
  bounds: [16.371, 48.207, 16.374, 48.209],
  sources: [{ provider: 'vienna', bounds: [16.371, 48.207, 16.374, 48.209] }],
  fallback: { bounds: [16.371, 48.207, 16.374, 48.209] },
};

const rd = (features: unknown[]) => Response.json(
  { type: 'FeatureCollection', features, numberReturned: features.length, links: [] },
  { headers: { 'Content-Crs': '<http://www.opengis.net/def/crs/EPSG/0/28992>' } },
);

/** A closed ring of `points` positions inside the requested box. */
function ring(points: number): number[][] {
  const open = Array.from({ length: points - 1 }, (_, i) => [120_600 + i % 200, 487_100 + Math.floor(i / 200) % 200]);
  return [...open, open[0]];
}
const pand = (id: number) => ({
  type: 'Feature', properties: { identificatie: String(363_100_012_168_595 + id).padStart(16, '0'), status: 'Pand in gebruik' },
  geometry: { type: 'Polygon', coordinates: [ring(5)] },
});
const bgt = (id: string, points: number, level: number | null = 0) => ({
  type: 'Feature', id, geometry: { type: 'Polygon', coordinates: [ring(points)] },
  properties: { lokaal_id: id, version: 'v1', status: 'bestaand', eind_registratie: null, termination_date: null, relatieve_hoogteligging: level },
});

/** A vector tile with a road from corner to corner and a lake on one side of it. */
function roadTile(withTree = false): Uint8Array<ArrayBuffer> {
  const varint = (value: number): number[] => value < 128 ? [value] : [value & 127 | 128, ...varint(value >> 7)];
  const field = (tag: number, body: number[]) => [tag << 3 | 2, ...varint(body.length), ...body];
  const text = (value: string) => [...new TextEncoder().encode(value)];
  const across = [9, 0, 0, 10, ...varint(8192), ...varint(8192)];
  const beside = [9, 0, 0, 18, ...varint(8192), ...varint(8192), ...varint(8191), 0, 15];
  const layer = (name: string, cls: string, type: number, geometry: number[]) => field(3, [
    ...field(1, text(name)), ...field(2, [8, 1, ...field(2, [0, 0]), 24, type, ...field(4, geometry)]),
    ...field(3, text('class')), ...field(4, field(1, text(cls))), 40, ...varint(4096), 120, 2]);
  return Uint8Array.from([...layer('transportation', 'minor', 2, across), ...layer('water', 'lake', 3, beside),
    ...(withTree ? layer('poi', 'tree', 1, [9, ...varint(1024), ...varint(7168)]) : [])]);
}

/** Replaces the network. The datum grid of the Netherlands is served unless the test says otherwise. */
function answering(t: TestContext, own: Record<string, Answer>): void {
  const answers: Record<string, Answer> = { 'cdn.proj.org': () => new Response(datumGrid(WESTERTOREN)), ...own };
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const key = Object.keys(answers).find(part => url.href.includes(part));
    assert.ok(key, `unexpected request to ${url.href}`);
    return answers[key](url, init?.signal ?? null);
  });
}

const refused: Answer = () => new Response(null, { status: 503 });
/** Never answers; only the caller's own deadline ends the request. */
const hangs = (t: TestContext): Answer => (_url, signal) => new Promise((_resolve, reject) => {
  // An open request keeps the process running; the timer of `AbortSignal.timeout` does not.
  const connection = setInterval(() => {}, 1_000);
  t.after(() => clearInterval(connection));
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
});

/** Vienna's answer with one tree, and a promise for the moment it has been read to the end. */
function oneTree(): { answer: Answer; read: Promise<void> } {
  const { promise, resolve } = deferred();
  const body = JSON.stringify({ type: 'FeatureCollection', numberMatched: 1, crs: { properties: { name: 'urn:ogc:def:crs:EPSG::4326' } },
    features: [{ geometry: { type: 'Point', coordinates: [16.372, 48.208] }, properties: { BAUM_ID: 1 } }] });
  let sent = false;
  const answer = () => new Response(new ReadableStream({
    pull(stream) {
      if (sent) {
        stream.close();
        // What is left to do with the answer waits for nothing else.
        setImmediate(resolve);
      } else stream.enqueue(new TextEncoder().encode(body));
      sent = true;
    },
  }), { headers: { 'content-type': 'application/json' } });
  return { answer, read: promise };
}

const summary = (plan: StreetscapePlan) =>
  Object.fromEntries(plan.layers.map(layer => [layer.kind, [layer.status, layer.features.length]]));

test('a service that hangs costs its own layers, not the ones that finished', async t => {
  const trees = oneTree(), time = new AbortController();
  answering(t, { 'data.wien.gv.at': trees.answer, '/bgt/': hangs(t), 'openfreemap.org': refused });
  const reading = readPlanLayers({ ...AMSTERDAM, sources: [AMSTERDAM.sources[1], ...VIENNA.sources] }, time.signal);
  await trees.read;
  time.abort(new Error('Out of time'));
  const plan = await reading;
  assert.deepEqual(summary(plan), {
    road: ['unknown', 0], water: ['unknown', 0], bridge: ['unknown', 0], tree: ['received', 1], vegetation: ['unknown', 0], rail: ['unknown', 0],
  });
  assert.ok(plan.layers.filter(layer => layer.kind !== 'tree').every(layer => layer.reasons.length > 0), 'each missing layer has a cause');
});

test('Dutch outlines lie where they were surveyed, not 170 m beside it', async t => {
  const [east, north] = WESTERTOREN.projected;
  const tower = { ...pand(0), geometry: { type: 'Polygon', coordinates: [[[east, north], [east + 5, north], [east + 5, north + 5], [east, north]]] } };
  answering(t, { '/bag/': () => rd([tower]), '/bgt/': refused, 'openfreemap.org': refused });
  const { geometry } = (await readPlanLayers(AMSTERDAM)).layers[0].features[0];
  assert.ok(geometry.type === 'MultiPolygon');
  const [lon, lat] = geometry.coordinates[0][0][0];
  const metres = Math.hypot((lon - WESTERTOREN.wgs84[0]) * 111_320 * Math.cos(lat * Math.PI / 180), (lat - WESTERTOREN.wgs84[1]) * 111_320);
  assert.ok(metres < 1, `${metres} m from the surveyed point`);
});

for (const arrives of [true, false]) {
  test(`a datum grid that ${arrives ? 'is refused' : 'never arrives'} costs the layers that need it, and no other`, async t => {
    const trees = oneTree(), time = new AbortController();
    answering(t, {
      'cdn.proj.org': arrives ? refused : hangs(t), '/bag/': () => rd([pand(0)]), '/bgt/': () => rd([bgt('street', 50)]), 'openfreemap.org': refused,
      'data.wien.gv.at': trees.answer,
    });
    const reading = readPlanLayers({ ...AMSTERDAM, sources: [...AMSTERDAM.sources, ...VIENNA.sources] }, time.signal);
    if (!arrives) {
      await trees.read;
      time.abort(new Error('Out of time'));
    }
    const plan = await reading;
    assert.deepEqual([summary(plan).building, summary(plan).road, summary(plan).tree], [['unknown', 0], ['unknown', 0], ['received', 1]]);
    assert.match(plan.layers.find(layer => layer.kind === 'building')?.reasons.join(' ') ?? '', /datum grid of EPSG:28992 is not available/);
  });
}

test('a layer with too much detail is cut with a stated reason, and the others stay whole', async t => {
  answering(t, {
    '/bag/': () => rd([pand(0)]),
    '/wegdeel/': () => rd([bgt('lane', 50), bgt('square', 120_000), bgt('street', 50)]),
    '/waterdeel/': () => rd([bgt('canal', 40_000)]),
    '/bgt/': () => rd([]),
    'openfreemap.org': refused,
  });
  const plan = await readPlanLayers(AMSTERDAM);
  assert.deepEqual([summary(plan).building, summary(plan).water, summary(plan).road], [['received', 1], ['received', 1], ['partial', 2]]);
  const road = plan.layers.find(layer => layer.kind === 'road');
  assert.deepEqual(road?.features.map(feature => feature.id), ['lane', 'street']);
  assert.match(road?.reasons[0] ?? '', /1 of 3 features were left out/);
});

test('OpenFreeMap fills in what a service leaves out, with its own credit', async t => {
  answering(t, {
    'data.wien.gv.at': refused,
    '.pbf': () => new Response(roadTile(), { headers: { 'content-type': 'application/x-protobuf' } }),
    'openfreemap.org': () => Response.json({ tiles: ['https://tiles.openfreemap.org/planet/20261214_190122_pt/{z}/{x}/{y}.pbf'], maxzoom: 14 }),
  });
  const plan = await readPlanLayers(VIENNA);
  assert.deepEqual([summary(plan).road, summary(plan).tree], [['received', 1], ['unknown', 0]]);
  const [lake] = plan.layers.find(layer => layer.kind === 'water')?.features ?? [];
  assert.equal(lake?.geometry.type, 'Polygon');
  assert.deepEqual(lake?.outline?.map(line => line.length), [2], 'its shore, without the edges of the requested box');
  assert.ok(plan.layers.find(layer => layer.kind === 'road')?.attribution.some(credit => credit.datasetId === 'osm-openmaptiles'));
  assert.match(plan.layers.find(layer => layer.kind === 'tree')?.reasons.join(' ') ?? '', /Vienna tree inventory unavailable/);
});

const freeMap: Record<string, Answer> = {
  '.pbf': () => new Response(roadTile(), { headers: { 'content-type': 'application/x-protobuf' } }),
  'openfreemap.org': () => Response.json({ tiles: ['https://tiles.openfreemap.org/planet/20261214_190122_pt/{z}/{x}/{y}.pbf'], maxzoom: 14 }),
};
const roadsOf = (plan: StreetscapePlan) => plan.layers.find(layer => layer.kind === 'road')?.features;

test('a road says whether it lies on the ground, if its source does', async t => {
  answering(t, {
    '/wegdeel/': () => rd([bgt('street', 5, 0), bgt('viaduct', 5, 1), bgt('tunnel', 5, -1), bgt('unsaid', 5, null)]),
    '/bgt/': () => rd([]), 'openfreemap.org': refused,
  });
  const plan = await readPlanLayers({ ...AMSTERDAM, sources: [AMSTERDAM.sources[1]] });
  assert.deepEqual(roadsOf(plan)?.map(road => road.onGround), [true, false, false, undefined]);
  assert.equal(plan.groundRoads, undefined, 'the source answers for itself');
});

test('an OpenStreetMap road lies on the ground unless it is marked otherwise', async t => {
  answering(t, { 'data.wien.gv.at': refused, ...freeMap });
  assert.deepEqual(roadsOf(await readPlanLayers(VIENNA))?.map(road => road.onGround), [true]);
});

test('Helsinki’s street areas stay in the plan, and the roads for the terrain come from OpenStreetMap', async t => {
  const [west, south, east, north] = [25_496_700, 6_673_100, 25_496_900, 6_673_300];
  const area = { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, south]]] };
  answering(t, {
    'kartta.hel.fi': url => {
      const name = url.searchParams.get('typeNames')?.replace('avoindata:', '');
      return Response.json({ type: 'FeatureCollection', numberMatched: 1, crs: { properties: { name: 'urn:ogc:def:crs:EPSG::3879' } },
        features: [{ id: `${name}.1`, geometry: area }] });
    },
    ...freeMap,
  });
  const box: StreetscapeWorkerRequest['bounds'] = [24.9265, 60.168, 24.9295, 60.1697];
  const plan = await readPlanLayers({ bounds: box, sources: [{ provider: 'helsinki', bounds: [west, south, east, north] }], fallback: { bounds: box } });
  assert.deepEqual(roadsOf(plan)?.map(road => [road.geometry.type, road.onGround]), [['MultiPolygon', undefined]]);
  assert.deepEqual(plan.groundRoads?.features.map(road => [road.geometry.type, road.onGround]), [['LineString', true]]);
  assert.ok(plan.groundRoads?.attribution.some(credit => credit.datasetId === 'osm-openmaptiles'), 'with its own credit');
});

test('an OpenFreeMap tree point retains the fallback credits and an unstated ground level', async t => {
  const bounds: StreetscapeWorkerRequest['bounds'] = [0.001, 0.001, 0.004, 0.004];
  answering(t, { ...freeMap, '.pbf': () => new Response(roadTile(true), { headers: { 'content-type': 'application/x-protobuf' } }) });
  const plan = await readPlanLayers({ bounds, sources: [], fallback: { bounds } });
  const trees = plan.layers.find(layer => layer.kind === 'tree');
  assert.deepEqual(trees?.features.map(feature => [feature.geometry.type, feature.onGround]), [['Point', undefined]]);
  assert.deepEqual(trees?.attribution.map(entry => entry.datasetId), ['openfreemap', 'openmaptiles', 'osm-openmaptiles']);
});
