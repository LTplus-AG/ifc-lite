/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';
import { act } from 'react';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { streetscapeCredits } from '@ifc-lite/site-context';
import { writeArrayBuffer } from 'geotiff';
import proj4 from 'proj4';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import type { StreetscapePlan } from '@/lib/site-context/streetscape-plan';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { installFakeWorker, type FakeWorker } from '@/test/race';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { StreetscapePlanView } from './StreetscapePlanView';
import { SwissLayersPanel } from './SwissLayersPanel';
import { WorldwideContextSection } from './WorldwideContextSection';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initial, true);
});

const links = (root: ParentNode) => [...root.querySelectorAll('a')].map(link => link.getAttribute('href'));
const OSM_LINKS = ['https://openfreemap.org/tos/', 'https://openmaptiles.org/', 'https://www.openstreetmap.org/copyright'];

// First in this file: the index is kept once it has loaded, and the same null stays when it cannot be loaded.
test('without the coordinate system index the Swiss layers can still be loaded, but not the plan alone', () => {
  const { setSwissContextChoice } = useViewerStore.getState();
  setSwissContextChoice({ sitePlan: true, categories: ['terrain'] });
  const container = render(<SwissLayersPanel modelId="project" addModel={async () => null} removeModel={() => {}}
    anchor={{ ok: true, centre: { x: 2_600_000, y: 1_200_000 }, heightAssumed: false, mapUnitAssumed: false }}
    loadContext={async () => ({ loadSiteContext: async () => {} })} />);
  const load = () => [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Load site context'));
  assert.match(container.querySelector('[data-testid="site-plan-sources"]')?.textContent ?? '', /Finding data sources/, 'no index yet');
  assert.equal(load()?.disabled, false);
  act(() => setSwissContextChoice({ categories: [] }));
  assert.equal(load()?.disabled, true);
});

/** A project that states no height datum, in Lambert-93 unless told otherwise. */
function projectAt(eastings: number, northings: number, crs = 'EPSG:2154') {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  return {
    ...fixtureModel('project'), geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: crs, mapUnitScale: 1 },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings, orthogonalHeight: 35,
        xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
    }),
  };
}

for (const { place, east, north, trees } of [
  { place: 'Paris', east: 653_210, north: 6_862_010, trees: true },
  { place: 'Lyon', east: 843_020, north: 6_518_930, trees: false },
]) {
  test(`the site plan names the services it will ask in ${place} before anything is loaded`, async t => {
    const fetched = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
    useViewerStore.setState({ models: new Map([['project', projectAt(east, north)]]) });
    const container = render(<WorldwideContextSection modelId="project" addModel={async () => null} removeModel={() => {}} />);
    const list = () => container.querySelector('[data-testid="site-plan-sources"]');
    await waitFor(() => list() !== null, 'the plan lists its sources');
    const sources = list();
    assert.ok(sources);
    assert.match(sources.textContent ?? '', /sends a box around the site/);
    assert.match(sources.textContent ?? '', /IGN – BD TOPO® – Tronçon de route/);
    assert.equal(/Ville de Paris/.test(sources.textContent ?? ''), trees);
    assert.deepEqual(links(sources).slice(-3), OSM_LINKS);
    assert.equal(fetched.mock.callCount(), 0);

    const checkbox = [...container.querySelectorAll('label')].find(label => label.textContent?.includes(resolve('siteContext.plan.load')));
    assert.ok(checkbox);
    click(checkbox);
    assert.equal(list(), null, 'nothing is asked without the plan');
  });
}

test('a failed site plan is reported in the panel’s language, with the service’s own words under the details', async () => {
  useViewerStore.setState({
    models: new Map([['project', projectAt(843_020, 6_518_930)]]),
    siteStreetscapeError: { modelId: 'project', declaration: '', message: 'HTTP 503 from a service' },
  });
  const container = render(<WorldwideContextSection modelId="project" addModel={async () => null} removeModel={() => {}} />);
  await waitFor(() => container.querySelector('[role="alert"]') !== null, 'the failure is shown');
  assert.equal(container.querySelector('[role="alert"]')?.textContent, 'The site plan could not be loaded.');
  assert.ok([...container.querySelectorAll('details')].some(details => details.textContent?.includes('HTTP 503 from a service')));
});

test('the plan links every credit beside the layer it belongs to', () => {
  const container = render(<StreetscapePlanView plan={{
    bounds: [2.34, 48.85, 2.36, 48.86], modelId: 'project', declaration: '', radius: 100,
    layers: [{ kind: 'vegetation', status: 'received', reasons: [], attribution: streetscapeCredits('osm', [2.34, 48.85, 2.36, 48.86]),
      features: [{ id: 'park', geometry: { type: 'Point', coordinates: [2.35, 48.855] } }] }],
  }} />);
  assert.deepEqual(links(container), OSM_LINKS);
  assert.match(container.textContent ?? '', /OpenFreeMap · .*© OpenMapTiles · .*© OpenStreetMap contributors/);
});

test('each layer says whether it is whole, partial or missing, and lists ten of its reasons', () => {
  const reasons = Array.from({ length: 12 }, (_, i) => `Reason ${i}`);
  const container = render(<StreetscapePlanView plan={{
    bounds: [2.34, 48.85, 2.36, 48.86], modelId: 'project', declaration: '', radius: 100,
    layers: [
      { kind: 'road', status: 'partial', reasons: [...reasons, reasons[0]], attribution: [],
        features: [{ id: 'street', geometry: { type: 'LineString', coordinates: [[2.34, 48.85], [2.36, 48.86]] } }] },
      { kind: 'water', status: 'unknown', reasons: ['HTTP 503'], attribution: [], features: [] },
    ],
  }} />);
  const text = container.textContent ?? '';
  assert.match(text, /Roads · 1 · Partial coverage/);
  assert.match(text, /Water · 0 · Unavailable/);
  assert.deepEqual([...container.querySelectorAll('input[type="checkbox"]')].map(box => (box as HTMLInputElement).disabled), [false, true]);
  const [road, water] = [...container.querySelectorAll('details details')].map(list => [...list.querySelectorAll('p')].map(line => line.textContent));
  assert.deepEqual(road, [...reasons.slice(0, 10), '2 more not shown']);
  assert.deepEqual(water, ['HTTP 503']);
});

test('each area is filled by itself with its own holes, then the outlines without the edges of a tile; lines are not filled', t => {
  class Path {
    rings = 0;
    points = 0;
    moveTo() { this.points++; }
    lineTo() { this.points++; }
    closePath() { this.rings++; }
    arc() { this.rings++; }
  }
  const original = Reflect.get(globalThis, 'Path2D');
  Reflect.set(globalThis, 'Path2D', Path);
  t.after(() => { Reflect.set(globalThis, 'Path2D', original); });
  const drawn: string[] = [];
  t.mock.method(HTMLCanvasElement.prototype, 'getContext', () => ({
    fillRect() {},
    setLineDash(pattern: number[]) { drawn.push('dash ' + pattern.join(',')); },
    stroke({ rings, points }: Path) { drawn.push(`stroke ${rings} rings, ${points} points`); },
    fill({ rings, points }: Path, rule: string) { drawn.push(`fill ${rings} rings, ${points} points, ${rule}`); },
  }));
  const square = (from: number, to: number): [number, number][] => [[from, from], [to, from], [to, to], [from, to], [from, from]];
  render(<StreetscapePlanView plan={{
    bounds: [0, 0, 1, 1], modelId: 'project', declaration: '', radius: 100,
    layers: [
      { kind: 'vegetation', status: 'received', reasons: [], attribution: [], features: [
        { id: 'park', geometry: { type: 'Polygon', coordinates: [square(0, 1)] } },
        { id: 'wood in the park', geometry: { type: 'MultiPolygon', coordinates: [[[[0.5, 0.1], [0.8, 0.1], [0.8, 0.4], [0.5, 0.1]]]] } },
      ] },
      { kind: 'water', status: 'received', reasons: [], attribution: [], features: [
        { id: 'canal', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0], [1, 1]] } },
        { id: 'arm cut off by a tile', geometry: { type: 'Polygon', coordinates: [square(0, 0.5)] }, outline: [[[0, 0], [0.5, 0], [0.5, 0.5]]] },
        { id: 'pond with an island', geometry: { type: 'Polygon', coordinates: [square(0.1, 0.9), square(0.4, 0.6)] } },
      ] },
      { kind: 'rail', status: 'received', reasons: [], attribution: [],
        features: [{ id: 'tram', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] },
      { kind: 'tree', status: 'received', reasons: [], attribution: [], features: [{ id: 'oak', geometry: { type: 'Point', coordinates: [0.5, 0.5] } }] },
    ],
  }} />);
  assert.deepEqual(drawn, [
    'fill 1 rings, 5 points, evenodd', 'fill 1 rings, 4 points, evenodd', 'stroke 1 rings, 5 points', 'stroke 1 rings, 4 points',
    'fill 1 rings, 5 points, evenodd', 'fill 2 rings, 10 points, evenodd',
    'stroke 0 rings, 3 points', 'stroke 0 rings, 3 points', 'stroke 2 rings, 10 points',
    'dash 7,4', 'stroke 0 rings, 2 points', 'dash ',
    'fill 1 rings, 0 points, evenodd', 'stroke 1 rings, 0 points',
  ]);
});

// ---- Loading the plan --------------------------------------------------------

const LYON = projectAt(843_020, 6_518_930);
const PLAN: StreetscapePlan = {
  bounds: [4.83, 45.75, 4.84, 45.76],
  layers: [{ kind: 'road', status: 'received', reasons: [], attribution: [],
    features: [{ id: 'street', geometry: { type: 'LineString', coordinates: [[4.83, 45.755], [4.84, 45.755]] } }] }],
};
const state = () => useViewerStore.getState();
const button = (root: HTMLElement, name: string) => [...root.querySelectorAll('button')].find(element => element.textContent?.trim() === name);
const alerts = (root: HTMLElement) => [...root.querySelectorAll('[role="alert"]')].map(element => element.textContent);
const drawn = (root: HTMLElement) => root.querySelector('canvas[aria-label^="Street plan"]') !== null;

/** The panel with only the site plan selected, and the worker in the test's hands. */
async function openPlan(t: TestContext) {
  const install = installFakeWorker();
  t.after(() => install.restore());
  useViewerStore.setState({ models: new Map([['project', LYON]]) });
  const root = render(<WorldwideContextSection modelId="project" addModel={async () => null} removeModel={() => {}} />);
  await waitFor(() => button(root, 'Load site context')?.disabled === false, 'the panel offers Load');
  for (const layer of ['Terrain', 'Buildings']) {
    const checkbox = [...root.querySelectorAll('label')].find(label => label.textContent?.trim() === layer);
    assert.ok(checkbox, layer);
    click(checkbox);
  }
  const load = async (): Promise<FakeWorker> => {
    const before = install.workers.length;
    const start = button(root, 'Load site context');
    assert.ok(start);
    click(start);
    await waitFor(() => install.workers.length === before + 1 && install.latest().posted.length === 1, 'the plan is requested');
    return install.latest();
  };
  const finish = async (step: () => void) => {
    act(step);
    await waitFor(() => state().siteContextAbort === null, 'the load ends');
    await settle();
  };
  return { root, load, finish };
}

test('a plan-only load shows recipients first, can be unloaded and can be loaded again (#10481)', async t => {
  const { root, load, finish } = await openPlan(t);
  assert.ok(root.querySelector('[data-testid="site-plan-sources"] details[open]'));
  assert.equal(root.querySelector('input[value="estimated"]'), null, 'no building controls for a plan alone');
  const first = await load();
  await finish(() => first.reply({ ok: true, plan: PLAN }));
  assert.ok(drawn(root));
  const unload = button(root, 'Unload surroundings');
  assert.ok(unload);
  click(unload);
  assert.equal(drawn(root), false);
  assert.equal(state().siteStreetscapePlan, null, 'terrain roads have no stale plan to use');
  assert.ok(state().models.has('project'));
  assert.equal(button(root, 'Unload surroundings'), undefined);
  const retry = await load();
  await finish(() => retry.reply({ ok: true, plan: PLAN }));
  assert.ok(drawn(root));
});

test('a plan that fails takes the earlier one away and is reported for its own project only', async t => {
  const { root, load, finish } = await openPlan(t);
  const first = await load();
  await finish(() => first.reply({ ok: true, plan: PLAN }));
  assert.ok(drawn(root));

  const second = await load();
  await finish(() => second.crash('out of memory'));
  assert.equal(drawn(root), false, 'the plan of the earlier load is gone');
  assert.deepEqual(alerts(root), ['The site plan could not be loaded.']);
  assert.ok((root.textContent ?? '').includes('out of memory'));

  useViewerStore.setState({ models: new Map([['project', LYON], ['other', { ...LYON, id: 'other' }]]) });
  const other = render(<WorldwideContextSection modelId="other" addModel={async () => null} removeModel={() => {}} />);
  await waitFor(() => button(other, 'Load site context') !== undefined, 'the other project is planned');
  assert.deepEqual(alerts(other), []);

  const third = await load();
  assert.deepEqual(alerts(root), [], 'a new load clears the failure');
  await finish(() => third.reply({ ok: true, plan: PLAN }));
  assert.ok(drawn(root));
});

for (const { what, change } of [
  { what: 'Cancel', change: () => state().abortSiteContextRequest() },
  { what: 'closing the project', change: () => state().removeModel('project') },
  { what: 'closing every project', change: () => state().clearAllModels() },
  { what: 'moving the project', change: () => useViewerStore.setState({ models: new Map([['project', projectAt(843_520, 6_518_930)]]) }) },
]) {
  test(`${what} while the plan is read stops the worker and leaves neither a plan nor an error`, async t => {
    const { load, finish } = await openPlan(t);
    const worker = await load();
    await finish(change);
    assert.equal(worker.terminated(), true);
    worker.reply({ ok: true, plan: PLAN });
    await settle();
    assert.deepEqual([state().siteStreetscapePlan, state().siteStreetscapeError], [null, null]);
  });
}

for (const { what, change } of [
  { what: 'closing', change: () => state().removeModel('project') },
  { what: 'moving', change: () => useViewerStore.setState({ models: new Map([['project', projectAt(843_520, 6_518_930)]]) }) },
]) {
  test(`${what} the project takes away its finished plan, and also the error of a failed one`, async t => {
    const { load, finish } = await openPlan(t);
    const worker = await load();
    await finish(() => worker.reply({ ok: true, plan: PLAN }));
    assert.equal(state().siteStreetscapePlan?.modelId, 'project');
    act(change);
    await waitFor(() => state().siteStreetscapePlan === null, 'the plan of the old place is gone');

    act(() => useViewerStore.setState({ models: new Map([['project', LYON]]) }));
    await settle();
    const failing = await openPlan(t);
    const crashed = await failing.load();
    await failing.finish(() => crashed.crash('out of memory'));
    assert.equal(state().siteStreetscapeError?.message, 'out of memory');
    act(change);
    await waitFor(() => state().siteStreetscapeError === null, 'the error of the old place is gone');
  });
}

test('a plan that fails for one project leaves the plan of another, and no load of the plan changes the chosen layers', async t => {
  const { root, load, finish } = await openPlan(t);
  const choice = { radius: 300, categories: ['parcel'], imagery: true, sitePlan: false } as const;
  useViewerStore.setState({ swissContextChoice: choice });
  const own = { ...PLAN, modelId: 'other', declaration: '', radius: 100 };
  useViewerStore.setState({ siteStreetscapePlan: own });
  const worker = await load();
  await finish(() => worker.crash('out of memory'));
  assert.equal(state().siteStreetscapePlan, own);
  assert.deepEqual(alerts(root), ['The site plan could not be loaded.']);
  assert.deepEqual(state().swissContextChoice, choice);
});

test('before loading, the panel states how far a service reaches', async t => {
  const { root } = await openPlan(t);
  const sources = () => root.querySelector('[data-testid="site-plan-sources"]')?.textContent ?? '';
  assert.doesNotMatch(sources(), /Radius/);
  const wide = root.querySelector('input[type="radio"][value="500"]');
  assert.ok(wide);
  click(wide);
  await waitFor(() => /Tronçon de route[^©]*Radius 430 m/.test(sources()), 'the reach of the French service is stated');
});

test('a service that cannot be placed is named, and Try again adds it', async t => {
  t.mock.method(console, 'warn', () => {});
  let grid: ArrayBuffer | null = null;
  const loaders = configureCrsLoaders({ gridFile: async () => grid });
  t.after(() => { configureCrsLoaders(loaders); });
  useViewerStore.setState({ models: new Map([['project', projectAt(628_254, 5_804_196, 'EPSG:32631')]]) });
  const root = render(<WorldwideContextSection modelId="project" addModel={async () => null} removeModel={() => {}} />);
  const list = () => root.querySelector('[data-testid="site-plan-sources"]');
  const unplaced = () => [...list()?.querySelectorAll('p.text-warn') ?? []].map(element => element.textContent);
  await waitFor(() => unplaced().length === 2, 'both Dutch services are named');
  assert.match(unplaced().join(' '), /LV-BAG.*LV-BGT/);
  assert.equal([...list()?.querySelectorAll('li') ?? []].some(item => item.textContent?.includes('Kadaster')), false);

  // This grid shifts nothing, which is enough to admit RD New.
  grid = writeArrayBuffer(new Float32Array(8), {
    width: 2, height: 2, SamplesPerPixel: [2], ModelPixelScale: [3, 3, 0], ModelTiepoint: [0, 0, 0, 3, 54, 0], GeographicTypeGeoKey: 4326,
  });
  const retry = [...list()?.querySelectorAll('button') ?? []].find(element => element.textContent?.trim() === 'Try again');
  assert.ok(retry);
  click(retry);
  await waitFor(() => [...list()?.querySelectorAll('li') ?? []].filter(item => item.textContent?.includes('Kadaster')).length === 2, 'both services are planned');
  assert.deepEqual(unplaced(), []);
});
