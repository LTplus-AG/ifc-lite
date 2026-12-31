/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Roads and mapped trees on the loaded terrain, as the viewport, the credits and the Site panel show them. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';
import proj4 from 'proj4';
import { act, useState } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { streetscapeCredits } from '@ifc-lite/site-context';
import type { Renderer } from '@ifc-lite/renderer';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import { readPlanLayers } from '@/hooks/ingest/streetscapePlanRead';
import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import { applyFeatureSelection, resetFeaturesForTest } from '@/lib/features';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { loadSiteContext } from '@/lib/site-context/site-context-fetch';
import type { OwnedStreetscapePlan, StreetscapeWorkerRequest, PlanPoint, StreetscapeFeature, StreetscapeLayer } from '@/lib/site-context/streetscape-plan';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import { worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { useViewerStore, type FederatedModel } from '@/store';
import { installFakeWorker } from '@/test/race';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { arriveInScene } from '@/test/site-context-scene';
import { fixtureModel } from '@/test/store-fixture';
import { SiteContextAttribution } from './site-context/SiteContextAttribution';
import { SiteContextSection } from './site-context/SiteContextSection';
import { ViewportModelOverlaysActive } from './ViewportModelOverlaysActive';

const initial = useViewerStore.getState();
afterEach(async () => {
  cleanup();
  resetFeaturesForTest();
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initial, true);
  await settle();
});

/** The project's origin on the map; one metre in the scene is one metre there. */
const EAST = 388_000, NORTH = 3_950_000;
const BOX = { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } };
const COORDINATES: CoordinateInfo = { shiftedBounds: BOX, originalBounds: BOX, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
const toLonLat = proj4('+proj=utm +zone=54 +datum=WGS84 +units=m +no_defs', 'EPSG:4326');
/** A place in the scene, `x` east and `z` south of the project's origin, as the plan has it. */
const at = (x: number, z: number): PlanPoint => {
  const [lon, lat] = toLonLat.forward([EAST + x, NORTH - z]);
  return [lon, lat];
};

function project(id: string, origin = { eastings: EAST, northings: NORTH, name: 'EPSG:32654' }): FederatedModel {
  const spatialReference = spatialReferenceFromIfc({
    mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: origin.eastings, northings: origin.northings, orthogonalHeight: 12 },
    projectedCRS: { id: 3, name: origin.name, mapUnitScale: 1 }, lengthUnitScale: 1, coordinateInfo: COORDINATES,
  });
  return { ...fixtureModel(id), ifcDataStore: null, spatialReference, geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORDINATES } } as FederatedModel;
}

const TERRAIN = 7001;
const ground = (x: number) => 2 + x / 10;
/** A slope up to the east, 100 m wide, open between x = 0 and x = 10. */
function slope(from: number, to: number): MeshData {
  return {
    expressId: TERRAIN, color: [1, 1, 1, 1], normals: new Float32Array(12), indices: Uint32Array.of(0, 1, 2, 1, 3, 2),
    positions: Float32Array.of(from, ground(from), -50, from, ground(from), 50, to, ground(to), -50, to, ground(to), 50),
  };
}

const credit = { datasetId: 'roads', text: 'Roads by the city', licence: 'Test', termsUrl: 'https://example.com/', restrictions: [], termsVerifiedOn: null };
const road = (id: string, z: number, more: Partial<StreetscapeFeature> = { onGround: true }): StreetscapeFeature =>
  ({ id, geometry: { type: 'LineString', coordinates: [at(-40, z), at(40, z)] }, ...more });

const tree = (id: string, coordinates: PlanPoint, onGround?: boolean): StreetscapeFeature =>
  ({ id, geometry: { type: 'Point', coordinates }, onGround });
const inventory = (features: StreetscapeFeature[]): StreetscapeLayer => ({
  kind: 'tree', status: 'received', reasons: [], features,
  attribution: [{ ...credit, datasetId: 'inventory', text: 'Municipal tree inventory' }],
});

function load(features: StreetscapeFeature[], { layer = {}, declaration, trees, origin, bounds, extra = [] }: {
  layer?: Partial<StreetscapeLayer>; declaration?: string; trees?: StreetscapeLayer;
  origin?: Parameters<typeof project>[1]; bounds?: OwnedStreetscapePlan['bounds']; extra?: MeshData[];
} = {}): void {
  useViewerStore.setState({ models: new Map([['project', project('project', origin)]]), activeModelId: 'project' });
  const own = worldwideAnchorDeclaration('project');
  assert.ok(own, 'the project is georeferenced');
  const run = new AbortController();
  useViewerStore.setState({ siteContextAbort: run });
  arriveInScene('terrain', 'terrain', {
    run, anchorModelId: 'project', isCurrent: () => true,
    worldwideAnchor: { modelId: 'project', declaration: declaration ?? own, radius: 100, approximate: true },
  });
  const models = new Map(useViewerStore.getState().models);
  const terrain = models.get('terrain');
  assert.ok(terrain, 'the terrain is in the scene');
  const meshes = [slope(-50, 0), slope(10, 50), ...extra];
  models.set('terrain', { ...terrain, ifcDataStore: null, visible: true, geometryResult: {
    meshes, totalVertices: meshes.length * 4, totalTriangles: meshes.length * 2, coordinateInfo: COORDINATES,
  } });
  const plan: OwnedStreetscapePlan = {
    modelId: 'project', declaration: own, radius: 100, bounds: bounds ?? [...at(-100, 100), ...at(100, -100)],
    layers: [{ kind: 'road', features, status: 'received', reasons: [], attribution: [credit], ...layer }],
  };
  if (trees) plan.layers.push(trees);
  useViewerStore.setState({ models, siteStreetscapePlan: plan, siteContextAbort: null });
}

const NONE = new Set<number>();
/** The viewport's overlays, its credits and the Site panel. `drawn` is what the renderer holds, in scene coordinates. */
function mount(t: TestContext, fetchImpl: typeof fetch = async () => new Response(null, { status: 503 })) {
  const { mock: requests } = t.mock.method(globalThis, 'fetch', fetchImpl);
  t.mock.method(console, 'warn', () => {});
  const channels = new Map<string, Parameters<Renderer['setLineOverlay']>[1]>();
  const renderer = {
    setLineOverlay: (channel: string, vertices: Parameters<Renderer['setLineOverlay']>[1]) => { channels.set(channel, vertices); },
    uploadAnnotationFills3D() {}, uploadAnnotationTexts3D() {}, requestRender() {},
  } as unknown as Renderer;
  const rendererRef = { current: renderer }, annotationLineVertexCountRef = { current: 0 };
  let show: (hidden: Set<number>, epoch?: number) => void = () => assert.fail('nothing is mounted');
  const View = () => {
    const [{ hidden, epoch }, setView] = useState({ hidden: NONE, epoch: 0 });
    show = (next, recovered = epoch) => act(() => setView({ hidden: next, epoch: recovered }));
    return (
    <>
      <ViewportHud /><SiteContextAttribution /><SiteContextSection modelId="project" />
      <ViewportModelOverlaysActive
        rendererRef={rendererRef} isInitialized gpuRecoveryEpoch={epoch} coordinateInfo={COORDINATES}
        sectionPlane={useViewerStore.getState().sectionPlane} sectionRange={null}
        hiddenEntities={hidden} isolatedEntities={null} annotationLineVertexCountRef={annotationLineVertexCountRef}
      />
    </>
    );
  };
  const root = render(<View />);
  const drawn = (channel = 'roads'): number[][][] => {
    const vertices = channels.get(channel);
    if (!vertices || !('localVertices' in vertices)) return [];
    const { localVertices, origin } = vertices;
    const point = (i: number) => [0, 1, 2].map(axis => Math.round((localVertices[i + axis] + origin[axis]) * 100) / 100);
    return Array.from({ length: localVertices.length / 6 }, (_, i) => [point(i * 6), point(i * 6 + 3)]);
  };
  const credits = () => root.querySelector('[data-testid="site-context-attribution"]')?.textContent ?? '';
  const note = () => root.querySelector('[data-testid="terrain-roads"]');
  /** Waits until the renderer holds `lines` lines and the panel has caught up, and fails if it never does. */
  const showsLines = async (lines: number, message: string) => {
    for (let turn = 0; turn < 60 && (drawn().length !== lines || !note()); turn++) await settle();
    assert.equal(drawn().length, lines, message);
    assert.ok(note(), 'the Site panel has its note');
  };
  const treeNote = () => root.querySelector('[data-testid="terrain-trees"]');
  const waitForTrees = async (turns = 100) => {
    for (let turn = 0; turn < turns && !treeNote(); turn++) await settle();
    const panel = treeNote();
    assert.ok(panel, 'the Site panel reports tree placement');
    return panel;
  };
  return { root, drawn, credits, note, requests, treeNote, waitForTrees, showsLines, channels, show: (...view: Parameters<typeof show>) => show(...view) };
}

test('the roads lie on the terrain, stop at its gap, and the Site panel says what is missing', async t => {
  load([road('street', 5), road('viaduct', 15, { onGround: false }), road('unsaid', 25, {})]);
  const { drawn, credits, note, showsLines } = mount(t);
  await showsLines(2, 'the street is drawn on both sides of the gap');
  const lift = 0.03;
  for (const [start, end] of drawn()) for (const [x, y, z] of [start, end]) {
    assert.ok(Math.abs(y - ground(x) - lift) < 0.02, `${y} at ${x} is on the ground`);
    assert.ok(Math.abs(z - 5) < 0.02, `${z} is where the street runs`);
  }
  assert.deepEqual(drawn().map(line => line.map(([x]) => Math.round(x) + 0)).sort((a, b) => a[0] - b[0]), [[-40, 0], [10, 40]]);
  assert.match(credits(), /Roads by the city/);
  const text = note()?.textContent ?? '';
  assert.match(text, /About 10 m of road lines are not drawn/);
  assert.match(text, /Bridges and tunnel sections, in the 2D plan only: 1/);
  assert.match(text, /does not say whether the road lies on the ground: 1/);
});

test('the checkbox takes the roads and their credit away and brings them back', async t => {
  load([road('street', 5)]);
  const { drawn, credits, note, showsLines } = mount(t);
  await showsLines(2, 'the roads are drawn');
  const box = note()?.querySelector<HTMLElement>('[role="checkbox"], input');
  assert.ok(box, 'the note has a checkbox');
  click(box);
  assert.deepEqual([drawn(), /Roads by the city/.test(credits())], [[], false]);
  click(box);
  assert.deepEqual([drawn().length, /Roads by the city/.test(credits())], [2, true]);
});

test('the roads go and return with the terrain, and end with it', async t => {
  load([road('street', 5)]);
  const { drawn, credits, note, showsLines } = mount(t);
  await showsLines(2, 'the roads are drawn');
  act(() => useViewerStore.getState().setModelVisibility('terrain', false));
  assert.deepEqual([drawn(), /Roads by the city/.test(credits())], [[], false], 'hidden with the terrain');
  act(() => useViewerStore.getState().setModelVisibility('terrain', true));
  assert.equal(drawn().length, 2, 'back with it');
  act(() => { removeFederatedModel('terrain'); });
  await settle();
  assert.deepEqual([drawn(), Boolean(note()), credits()], [[], false, '']);
});

test('hiding the terrain in the scene hides its roads, and a recovered GPU gets them again', async t => {
  load([road('street', 5)]);
  const { drawn, note, showsLines, channels, show } = mount(t);
  await showsLines(2, 'the roads are drawn');
  channels.clear();
  show(NONE, 1);
  assert.equal(drawn().length, 2, 'uploaded again at once');
  show(new Set([1, 2]));
  assert.equal(drawn().length, 2, 'another element is no reason to lay them anew');
  show(new Set([TERRAIN]));
  assert.deepEqual([drawn(), Boolean(note())], [[], false]);
  show(NONE);
  await showsLines(2, 'back with the terrain');
});

test('removing the plan takes the roads away', async t => {
  load([road('street', 5)]);
  const { drawn, note, showsLines } = mount(t);
  await showsLines(2, 'the roads are drawn');
  act(() => useViewerStore.setState({ siteStreetscapePlan: null }));
  assert.deepEqual([drawn(), Boolean(note())], [[], false]);
});

test('a terrain the user moves takes its roads along', async t => {
  load([road('street', 5)]);
  const { drawn, showsLines } = mount(t);
  await showsLines(2, 'the roads are drawn');
  const before = drawn();
  act(() => {
    const { openReposition, previewModelTranslation } = useViewerStore.getState();
    openReposition(['terrain']);
    previewModelTranslation([3, -4, 5]);
  });
  assert.deepEqual(drawn().map(line => line.map(([x, y, z]) => [x - 3, y - 5, z - 4].map(v => Math.round(v * 10) + 0))),
    before.map(line => line.map(point => point.map(v => Math.round(v * 10) + 0))));
});

test('a terrain loaded for another place gets no roads', async t => {
  load([road('street', 5)], { declaration: 'elsewhere' });
  const { drawn, note, showsLines } = mount(t);
  await settle();
  await settle();
  assert.deepEqual([drawn(), Boolean(note())], [[], false]);
  // The same plan is drawn once the terrain is the project's own.
  act(() => {
    const own = worldwideAnchorDeclaration('project');
    assert.ok(own, 'the project is georeferenced');
    useViewerStore.getState().updateSiteContextModel('terrain', { worldwideAnchor: { modelId: 'project', declaration: own, radius: 100, approximate: true } });
  });
  await showsLines(2, 'the roads are drawn');
});

test('with third-party services switched off no roads or trees are drawn and nothing is requested', async t => {
  load([road('street', 5)], { trees: inventory([tree('mapped', at(20, 0))]) });
  applyFeatureSelection({ default: 'all', disable: ['privacy.third-party'] });
  const { drawn, credits, requests } = mount(t);
  await settle();
  await settle();
  assert.deepEqual(drawn(), []);
  assert.deepEqual(drawn('trees'), []);
  assert.doesNotMatch(credits(), /Roads by the city|Municipal tree inventory/);
  assert.equal(requests.callCount(), 0);
});

/** The REFRAME service of swisstopo gives the control points below for LV95, easting first.
 * The terrain origin is 10 m east of the project origin. Heights on the slope are local. */
function swissModel(id: string, eastings: number, meshes: MeshData[] = []): FederatedModel {
  return {
    ...project(id), visible: true,
    geometryResult: { meshes, totalVertices: meshes.length * 4, totalTriangles: meshes.length * 2, coordinateInfo: COORDINATES },
    spatialReference: spatialReferenceFromIfc({
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings: 1_200_000, orthogonalHeight: 550 },
      projectedCRS: { id: 3, name: 'EPSG:2056', verticalDatum: 'LN02', mapUnitScale: 1 },
      lengthUnitScale: 1, coordinateInfo: COORDINATES,
    }),
  };
}

async function swissPanel(t: TestContext, fetchImpl?: typeof fetch) {
  const workers = installFakeWorker();
  t.after(() => workers.restore());
  useViewerStore.setState({ models: new Map([['project', swissModel('project', 2_600_000)]]), activeModelId: 'project' });
  const view = mount(t, fetchImpl);
  const panel = () => view.root.querySelector('[data-testid="swiss-context-section"]');
  const button = (text: string) => [...panel()?.querySelectorAll('button') ?? []].find(b => b.textContent?.trim() === text);
  const choice = () => [...panel()?.querySelectorAll('label') ?? []].find(el => el.textContent?.trim() === 'Site plan');
  await waitFor(() => Boolean(choice()), 'the Swiss panel offers the plan');
  assert.equal(panel()?.querySelector('[data-testid="site-plan-sources"]'), null, 'no new service by default');
  click(choice()!);
  await waitFor(() => !!panel()?.querySelector('[data-testid="site-plan-sources"] a'), 'sources listed before loading');
  const sources = panel()?.querySelector('[data-testid="site-plan-sources"]');
  assert.deepEqual([...sources?.querySelectorAll('a') ?? []].map(link => link.href),
    ['https://openfreemap.org/tos/', 'https://openmaptiles.org/', 'https://www.openstreetmap.org/copyright']);
  assert.match(sources?.textContent ?? '', /OpenFreeMap/);
  assert.doesNotMatch(sources?.textContent ?? '', /swisstopo|geo\.admin\.ch/i);
  assert.match(sources?.textContent ?? '', /Radius 180 m/);
  assert.equal(sources?.querySelector('details')?.open, true, 'the recipient is readable before anything is opened');
  assert.equal(workers.workers.length, 0);
  const load = async () => {
    const before = workers.workers.length;
    click(button('Load site context')!);
    await waitFor(() => workers.workers.length > before, 'a load starts');
    return workers.latest();
  };
  return { ...view, panel, load, button, workers };
}

test('Swiss plan-only load keeps the exact centre local and draws credited roads in the terrain frame', async t => {
  const { root, panel, load, workers, drawn, showsLines, credits, requests } = await swissPanel(t);
  const state = useViewerStore.getState;
  act(() => state().setSwissContextChoice({ categories: [] }));
  const planWorker = await load();
  const request = planWorker.posted[0] as StreetscapeWorkerRequest;
  assert.deepEqual(request.sources, [], 'only the OpenFreeMap reader is needed');
  const { bounds: [w, s, e, n], fallback } = request;
  // geodesy.geo.admin.ch/reframe/lv95towgs84 at 2600000,1200000
  assert.ok(Math.abs((w + e) / 2 - 7.438632495) < 0.00001 && Math.abs((s + n) / 2 - 46.951082877) < 0.00001);
  assert.equal(fallback.limitedRadius, 180);
  assert.ok(Math.abs((fallback.bounds[1] + fallback.bounds[3]) / 2 - 46.9515) < 1e-9, 'only the cell centre is requested');
  const line = { type: 'LineString', coordinates: [
    [7.438369773881095, 46.95103789833543], [7.439157940452219, 46.95103790397641],
  ] }; // REFRAME at (2599980,1199995) and (2600040,1199995).
  const attribution = streetscapeCredits('osm', fallback.bounds);
  act(() => planWorker.reply({ ok: true, plan: { bounds: request.bounds, layers: [
    { kind: 'road', features: [{ id: 'a', geometry: line, onGround: true }], reasons: [], status: 'received', attribution },
    { kind: 'bridge', features: [{ id: 'b', geometry: line }], reasons: [], status: 'received', attribution },
    { kind: 'rail', features: [{ id: 'r', geometry: line }], reasons: [], status: 'received', attribution },
  ] } }));
  await waitFor(() => !!panel()?.querySelector('canvas[aria-label]'), 'the plan is visible without terrain');
  assert.equal(state().siteContextStats, null, 'no Swiss service request counted');
  assert.equal(workers.workers.length, 1);
  assert.deepEqual(drawn(), []);

  // #15937 keeps rail visibility independent of roads, including on the Swiss plan.
  const toggle = (name: string) => [...panel()?.querySelectorAll('label') ?? []]
    .find(label => label.textContent?.includes(name))?.querySelector('input');
  const rail = toggle('Railways · 1');
  assert.ok(rail?.checked);
  click(rail);
  assert.equal(toggle('Railways · 1')?.checked, false);
  assert.equal(toggle('Roads · 1')?.checked, true);

  // A later terrain-only load for the same place can use the plan.
  const terrainCredit = [{ ...credit, datasetId: 'terrain', text: '© swisstopo' }];
  await act(async () => {
    const run = loadSiteContext({
      anchorModelId: 'project', centre: { x: 2_600_000, y: 1_200_000 }, radius: 200, categories: ['terrain'], imagery: false,
      addModel: async (_file, { siteContextArrival }) => {
        arriveInScene('terrain', 'terrain', siteContextArrival, [], terrainCredit);
        state().updateModel('terrain', swissModel('terrain', 2_600_010, [slope(-50, 50)]));
        return 'terrain';
      },
      removeModel: removeFederatedModel,
    });
    const worker = workers.latest(), { id } = worker.posted[0] as { id: number };
    worker.reply({ id, type: 'category', kind: 'terrain', bytes: new Uint8Array(1), hasGeometry: true, complete: true,
      issues: [], attribution: terrainCredit });
    worker.reply({ id, type: 'complete', stats: { requests: 1, bytes: 1, cacheHits: 0 } });
    await run;
  });
  await showsLines(1, 'only the road is draped');
  const ends = drawn()[0];
  assert.deepEqual(ends.map(([x]) => Math.round(x)), [-30, 30]);
  for (const [x, y, z] of ends) assert.ok(Math.abs(z - 5) < 0.1 && Math.abs(y - ground(x) - 0.03) < 0.02);
  assert.match(credits(), /OpenStreetMap/);
  assert.match(credits(), /© swisstopo/, 'the terrain keeps its own credit');
  assert.ok(root.querySelector('[data-testid="site-context-attribution"] a[href="https://www.openstreetmap.org/copyright"]'));
  assert.equal(requests.callCount(), 0, 'draping adds no requests');
  act(() => {
    arriveInScene('dropped', 'terrain');
    // Same slope and location, but a separately opened terrain has no link to the plan.
    state().updateModel('dropped', swissModel('dropped', 2_600_010, [slope(-50, 50)]));
  });
  await settle();
  assert.deepEqual(drawn(), [], 'a dropped terrain cannot inherit the roads');
  assert.doesNotMatch(credits(), /OpenStreetMap/);
  act(() => state().updateModel('project', swissModel('project', 2_601_000)));
  await waitFor(() => state().siteStreetscapePlan === null, 'moving the project retires its old plan');
});

// One synthetic OpenMapTiles POI at (2533, 3872) in z14/8530/5765, about 130 m east of the LV95 control.
function treeTile() {
  const field = (tag: number, bytes: number[]) => [tag << 3 | 2, bytes.length, ...bytes];
  const text = (value: string) => [...new TextEncoder().encode(value)];
  // MoveTo, followed by two positive zigzag-encoded offsets in the 4096-unit tile.
  const offset = (value: number) => [(2 * value & 127) | 128, (2 * value) >> 7];
  const geometry = [9, ...offset(2533), ...offset(3872)];
  return Uint8Array.from(field(3, [
    ...field(1, text('poi')), ...field(2, [...field(2, [0, 0]), 24, 1, ...field(4, geometry)]),
    ...field(3, text('class')), ...field(4, field(1, text('tree'))), 40, 128, 32, 120, 2,
  ]));
}

test('Swiss plan uses only OpenFreeMap and reports unknown tree coverage until a mapped point enters the view', async t => {
  const manifest = 'https://tiles.openfreemap.org/planet';
  const tiles = `${manifest}/20261214_190122_pt`;
  const urls: string[] = [];
  const { load, panel } = await swissPanel(t, async input => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    if (url === manifest) return Response.json({ tiles: [`${tiles}/{z}/{x}/{y}.pbf`], maxzoom: 14 });
    return new Response(url.endsWith('/5765.pbf') ? treeTile() : new Uint8Array(), { headers: { 'content-type': 'application/x-protobuf' } });
  });
  assert.deepEqual(urls, [], 'no service request before Load');
  const state = useViewerStore.getState;
  const show = async (radius: 100 | 200) => {
    act(() => state().setSwissContextChoice({ categories: [], radius }));
    const worker = await load();
    const request = worker.posted[0] as StreetscapeWorkerRequest;
    const plan = await readPlanLayers(request);
    assert.equal(plan.layers.find(layer => layer.kind === 'tree')?.features.length, 1, 'the privacy box includes the point');
    act(() => worker.reply({ ok: true, plan }));
    await waitFor(() => state().siteStreetscapePlan?.radius === radius && !state().siteContextAbort, 'the plan finished loading');
    const tree = state().siteStreetscapePlan?.layers.find(layer => layer.kind === 'tree');
    assert.ok(tree);
    return tree;
  };
  const empty = await show(100);
  assert.deepEqual([empty.status, empty.features, empty.attribution], ['unknown', [], []]);
  assert.match(panel()?.textContent ?? '', /Tree locations · Coverage unknown/);
  const visible = await show(200);
  assert.equal(visible.features.length, 1);
  assert.deepEqual(visible.attribution.map(entry => entry.datasetId), ['openfreemap', 'openmaptiles', 'osm-openmaptiles']);
  assert.match(panel()?.textContent ?? '', /Tree locations · 1/);
  assert.deepEqual([...new Set(urls)].sort(), [manifest, `${tiles}/14/8530/5765.pbf`, `${tiles}/14/8530/5766.pbf`]);
});

test('Swiss layers and the plan fail independently, and cancelling the plan terminates its worker', async t => {
  const { load, workers, button, panel } = await swissPanel(t);
  const swiss = await load();
  const { id, request } = swiss.posted[0] as { id: number; request: { categories: string[] } };
  assert.deepEqual(request.categories, ['terrain', 'parcel', 'buildings']);
  assert.equal('sitePlan' in request, false, 'the Swiss worker receives only its own request');
  act(() => swiss.reply({ id, type: 'error', coverage: false, message: 'Swiss outage', stats: null }));
  await waitFor(() => workers.workers.length === 2, 'the separate plan request still runs');
  const plan = workers.latest();
  assert.match(panel()?.textContent ?? '', /Swiss outage/);
  const state = useViewerStore.getState;
  const failures = () => Object.values(state().siteContextCategories).map(category => [category.status, category.issues.map(issue => issue.code)]);
  const failedLayers = Array.from({ length: 3 }, () => ['error', ['site-context-failed']]);
  assert.deepEqual(failures(), failedLayers, 'failed layers do not wait for the plan');
  click(button('Cancel')!);
  await waitFor(() => plan.terminated(), 'cancel stops the plan');
  assert.equal(state().siteStreetscapeError, null);
  assert.deepEqual(failures(), failedLayers, 'cancelling the plan does not hide the failure');

  // Layers that did arrive keep their figures when only the plan is cancelled.
  const arrived = await load();
  const stats = { requests: 7, bytes: 1024, cacheHits: 2 };
  act(() => arrived.reply({ id: (arrived.posted[0] as { id: number }).id, type: 'complete', stats }));
  await waitFor(() => workers.workers.length === 4, 'the plan follows the layers');
  click(button('Cancel')!);
  await waitFor(() => workers.latest().terminated(), 'cancel stops the second plan');
  const { requests, bytes, cacheHits } = state().siteContextStats ?? {};
  assert.deepEqual({ requests, bytes, cacheHits }, stats);

  act(() => useViewerStore.getState().setSwissContextChoice({ categories: [] }));
  const failed = await load();
  act(() => failed.crash('plan outage'));
  await waitFor(() => panel()?.textContent?.includes('The site plan could not be loaded.') === true, 'plan failure is reported');
  assert.equal(useViewerStore.getState().siteContextError, null, 'no Swiss service failure');
  assert.equal(useViewerStore.getState().siteContextAbort, null);
});

test('a Berlin street tree is anchored at its mapped position in renderer metres, with a symbolic crown', async t => {
  // Land Berlin / Geoportal Berlin, Baumbestand WFS (dl-de/zero-2-0), CRS84.
  // Independent cs2cs WGS84 -> UTM zone 33N: 389925.2024 E, 5819620.4543 N.
  const trees = inventory([tree('strassenbaeume.00008100_0014f866', [13.37783553, 52.5155694])]);
  load([], { trees, origin: { eastings: 389900, northings: 5819600, name: 'EPSG:32633' }, bounds: [13.375, 52.5155, 13.378, 52.517] });
  const { drawn, waitForTrees, credits, root } = mount(t);
  const note = await waitForTrees();
  const lines = drawn('trees');
  assert.deepEqual(lines[0], [[25.2, 4.52, -20.45], [25.2, 6.52, -20.45]], 'trunk on the slope, north is negative Z');
  const points = lines.flat();
  const size = (axis: number) => Math.max(...points.map(p => p[axis])) - Math.min(...points.map(p => p[axis]));
  for (const [axis, metres] of [3, 6, 3].entries()) assert.ok(Math.abs(size(axis) - metres) < 0.01);
  assert.match(note.textContent ?? '', /symbolic/);
  assert.match(note.textContent ?? '', /Ground level assumed.*\(1\)/);
  assert.match(credits(), /Municipal tree inventory/);
  assert.ok(root.querySelector('[data-testid="site-context-attribution"] a[href="https://example.com/"]'));
});

test('a tree credit names its licence also where the licence has no page of its own', async t => {
  const odbl = 'https://opendatacommons.org/licenses/odbl/1-0/';
  load([], { trees: { ...inventory([tree('mapped', at(20, 0))]), attribution: [
    { ...credit, datasetId: 'city', text: 'Trees by the city', licence: 'ODbL-1.0', termsUrl: odbl },
    { ...credit, datasetId: 'survey', text: 'Survey (CC0-1.0)', licence: 'CC0-1.0' },
  ] } });
  const { waitForTrees, credits, root } = mount(t);
  await waitForTrees();
  assert.match(credits(), /Trees by the city · ODbL-1\.0/);
  assert.match(credits(), /Survey \(CC0-1\.0\)/);
  assert.doesNotMatch(credits(), /Survey \(CC0-1\.0\) · CC0-1\.0/, 'a licence in the credit is not repeated');
  const links = [...root.querySelectorAll('[data-testid="site-context-attribution"] a')]
    .map(link => [link.textContent, link.getAttribute('href')]);
  assert.deepEqual(links.filter(([, href]) => href === odbl), [['Trees by the city', odbl], ['ODbL-1.0', odbl]]);
});

test('only individual points with one terrain height are drawn, independently of road outlines', async t => {
  const trees = inventory([
    tree('mapped', at(-15, -7), true), tree('mapped', at(-15, -7), true),
    tree('hole', at(5, 0)), tree('off', at(15, 0), false), tree('outside', at(120, 0)),
    tree('overlap', at(32, 0)), road('row', 5),
  ]);
  load([road('street', 5)], { trees, extra: [{ ...slope(30, 40), origin: [0, 3, 0] }] });
  const { drawn, credits, treeNote, waitForTrees, show, channels } = mount(t);
  const note = await waitForTrees();
  assert.deepEqual(drawn('trees')[0][0], [-15, 0.5, -7]);
  assert.deepEqual(useViewerStore.getState().siteTerrainTrees?.counts,
    { drawn: 1, offGround: 1, gaps: 2, excluded: 3, limited: 0, assumed: 0 });
  const control = note.querySelector<HTMLElement>('[role="checkbox"], input');
  assert.ok(control);
  click(control);
  assert.deepEqual(drawn('trees'), []);
  assert.doesNotMatch(credits(), /Municipal tree inventory/);
  assert.equal(drawn().length, 2);
  click(control);
  channels.clear();
  show(NONE, 1);
  assert.ok(drawn('trees').length);
  act(() => useViewerStore.getState().setModelVisibility('terrain', false));
  assert.deepEqual(drawn('trees'), []);
  act(() => useViewerStore.getState().setModelVisibility('terrain', true));
  act(() => {
    useViewerStore.getState().openReposition(['terrain']);
    useViewerStore.getState().previewModelTranslation([3, -4, 5]);
  });
  assert.deepEqual(drawn('trees')[0][0], [-12, 5.5, -3]);
  act(() => { removeFederatedModel('terrain'); });
  await settle();
  assert.deepEqual([drawn('trees'), treeNote(), credits()], [[], null, '']);
});

test('tree drawing limits include skipped records and never invent extra trees', async t => {
  const trees = inventory([tree('record', at(20, 0)), ...Array.from({ length: 4096 }, (_, i) => tree(String(i), at(5, 0)))]);
  load([], { trees });
  const { drawn, waitForTrees, treeNote } = mount(t);
  const note = await waitForTrees();
  assert.match(note.textContent ?? '', /Drawing limit.*\(1\)/);
  assert.equal(useViewerStore.getState().siteTerrainTrees?.counts?.drawn, 1);
  act(() => useViewerStore.setState({ siteStreetscapePlan: null }));
  assert.deepEqual([drawn('trees'), treeNote()], [[], null]);
});

test('a tree layer without source attribution supplies no symbols and leaves roads intact', async t => {
  load([road('street', 5)], { trees: { ...inventory([tree('uncredited', at(20, 0))]), attribution: [] } });
  const { drawn, waitForTrees } = mount(t);
  assert.match((await waitForTrees()).textContent ?? '', /could not be placed/);
  assert.deepEqual(drawn('trees'), []);
  assert.equal(drawn().length, 2);
});

test('missing tree coverage and a vegetation area produce no tree symbols', async t => {
  const trees = { ...inventory([]), status: 'unknown' as const };
  load([], { trees });
  const plan = useViewerStore.getState().siteStreetscapePlan;
  assert.ok(plan);
  const vegetation: StreetscapeLayer = { ...inventory([]), kind: 'vegetation', features: [{
    id: 'wood', geometry: { type: 'Polygon', coordinates: [[at(-10, 5), at(-20, 5), at(-10, 10), at(-10, 5)]] },
  }] };
  useViewerStore.setState({ siteStreetscapePlan: { ...plan, layers: [...plan.layers, vegetation] } });
  const { drawn, waitForTrees, credits } = mount(t);
  assert.match((await waitForTrees()).textContent ?? '', /Tree coverage may be missing/);
  assert.deepEqual(drawn('trees'), []);
  assert.doesNotMatch(credits(), /Municipal tree inventory/);
});

/** A level patch from `from` to `to`, for terrain heights a source can get wrong. */
const level = (from: number, to: number, y: number): MeshData =>
  ({ ...slope(from, to), positions: Float32Array.of(from, y, -50, from, y, 50, to, y, -50, to, y, 50) });
/** `count` distinct places on the western slope, in a grid of 64 columns. */
const grove = (count: number, prefix = 'tree') => Array.from({ length: count }, (_, i) =>
  tree(`${prefix}-${i}`, at(-45 + (i % 64) * 0.6, -40 + Math.floor(i / 64) * 1.2)));
/** What the renderer holds for the trees, number for number. */
const uploaded = (channels: ReturnType<typeof mount>['channels']) => {
  const lines = channels.get('trees');
  assert.ok(lines && 'localVertices' in lines, 'the renderer holds tree symbols');
  return { origin: [...lines.origin], vertices: [...lines.localVertices] };
};

test('the first 4096 records in source order are drawn, the same way every time', async t => {
  // The four records over the limit stand alone on the eastern slope.
  const east = [20, 25, 30, 35].map(x => tree(`late-${x}`, at(x, 0)));
  load([], { trees: inventory([...grove(4096), ...east]) });
  const { drawn, waitForTrees, treeNote, channels } = mount(t);
  await waitForTrees(600);
  assert.deepEqual(useViewerStore.getState().siteTerrainTrees?.counts,
    { drawn: 4096, offGround: 0, gaps: 0, excluded: 0, limited: 4, assumed: 4096 });
  assert.ok(drawn('trees').flat().every(([x]) => x < 0), 'no symbol for a record over the limit');
  const first = uploaded(channels);
  const plan = useViewerStore.getState().siteStreetscapePlan;
  assert.ok(plan);
  act(() => useViewerStore.setState({ siteStreetscapePlan: null }));
  assert.deepEqual([drawn('trees'), treeNote()], [[], null]);
  act(() => useViewerStore.setState({ siteStreetscapePlan: { ...plan } }));
  await waitForTrees(600);
  assert.deepEqual(uploaded(channels), first);
});

test('a terrain scan over its work limit withholds every tree and says so', async t => {
  // 3000 triangles over all 4096 places are more point tests than the scan allows.
  const dense: MeshData = {
    ...slope(-60, 60), positions: Float32Array.of(-60, 1, -60, 180, 1, -60, -60, 1, 180),
    indices: Uint32Array.from({ length: 9000 }, (_, i) => i % 3),
  };
  load([], { trees: inventory(grove(4096)), extra: [dense] });
  const { drawn, waitForTrees, credits, root } = mount(t);
  const note = await waitForTrees(2000);
  assert.deepEqual(useViewerStore.getState().siteTerrainTrees?.counts,
    { drawn: 0, offGround: 0, gaps: 0, excluded: 0, limited: 4096, assumed: 0 });
  assert.deepEqual(drawn('trees'), []);
  assert.match(note.textContent ?? '', /Drawing limit reached.*\(4096\)/);
  assert.doesNotMatch(note.textContent ?? '', /symbolic/);
  assert.equal(root.querySelector('[data-testid="terrain-trees"] [role="checkbox"], [data-testid="terrain-trees"] input'), null);
  assert.doesNotMatch(credits(), /Municipal tree inventory/);
});

test('a terrain height that is no number leaves a gap, never a floating or broken symbol', async t => {
  const trees = inventory([tree('sound', at(-15, 0)), tree('nan', at(65, 0)), tree('infinite', at(80, 0))]);
  load([], { trees, extra: [level(60, 70, Number.NaN), level(75, 85, Number.POSITIVE_INFINITY)] });
  const { waitForTrees, channels } = mount(t);
  await waitForTrees();
  assert.deepEqual(useViewerStore.getState().siteTerrainTrees?.counts,
    { drawn: 1, offGround: 0, gaps: 2, excluded: 0, limited: 0, assumed: 1 });
  const { origin, vertices } = uploaded(channels);
  assert.ok([...origin, ...vertices].every(Number.isFinite));
});

const teardowns: [string, () => void][] = [
  ['removing the project', () => removeFederatedModel('project')],
  ['removing the terrain', () => removeFederatedModel('terrain')],
  ['clearing all models', () => useViewerStore.getState().clearAllModels()],
  ['a new session', () => useViewerStore.getState().resetViewerState()],
];
for (const [name, teardown] of teardowns) for (const when of ['drawn', 'still on their way'] as const) {
  test(`${name} leaves no tree symbols behind when they are ${when}`, async t => {
    load([], { trees: inventory([tree('mapped', at(20, 0))]) });
    const { drawn, waitForTrees, treeNote, credits, channels } = mount(t);
    if (when === 'drawn') await waitForTrees();
    assert.equal(drawn('trees').length > 0, when === 'drawn');
    act(teardown);
    for (let turn = 0; turn < 20; turn++) await settle();
    assert.deepEqual([channels.get('trees') ?? null, treeNote()], [null, null]);
    assert.doesNotMatch(credits(), /Municipal tree inventory/);
    assert.equal(useViewerStore.getState().siteTerrainTrees, null);
  });
}

test('closing the viewport takes the symbols out of the renderer and the record out of the store', async t => {
  load([], { trees: inventory([tree('mapped', at(20, 0))]) });
  const { waitForTrees, channels } = mount(t);
  await waitForTrees();
  assert.ok(channels.get('trees'));
  cleanup();
  await settle();
  assert.equal(channels.get('trees'), null);
  assert.equal(useViewerStore.getState().siteTerrainTrees, null);
});
