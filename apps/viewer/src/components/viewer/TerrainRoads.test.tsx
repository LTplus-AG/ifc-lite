/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The roads of the site plan on the loaded terrain, as the viewport, the credits and the Site panel show them. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';
import proj4 from 'proj4';
import { act, useState } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import { applyFeatureSelection, resetFeaturesForTest } from '@/lib/features';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import type { OwnedStreetscapePlan, PlanPoint, StreetscapeFeature, StreetscapeLayer } from '@/lib/site-context/streetscape-plan';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import { worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { useViewerStore, type FederatedModel } from '@/store';
import { cleanup, click, render, settle } from '@/test/render';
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

function project(id: string): FederatedModel {
  const spatialReference = spatialReferenceFromIfc({
    mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: EAST, northings: NORTH, orthogonalHeight: 12 },
    projectedCRS: { id: 3, name: 'EPSG:32654', mapUnitScale: 1 }, lengthUnitScale: 1, coordinateInfo: COORDINATES,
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

function load(features: StreetscapeFeature[], { layer = {}, declaration }: { layer?: Partial<StreetscapeLayer>; declaration?: string } = {}): void {
  useViewerStore.setState({ models: new Map([['project', project('project')]]), activeModelId: 'project' });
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
  models.set('terrain', { ...terrain, ifcDataStore: null, visible: true, geometryResult: { meshes: [slope(-50, 0), slope(10, 50)], totalVertices: 8, totalTriangles: 4, coordinateInfo: COORDINATES } });
  const plan: OwnedStreetscapePlan = {
    modelId: 'project', declaration: own, radius: 100, bounds: [...at(-100, 100), ...at(100, -100)],
    layers: [{ kind: 'road', features, status: 'received', reasons: [], attribution: [credit], ...layer }],
  };
  useViewerStore.setState({ models, siteStreetscapePlan: plan, siteContextAbort: null });
}

const NONE = new Set<number>();
/** The viewport's overlays, its credits and the Site panel. `drawn` is what the renderer holds, in scene coordinates. */
function mount(t: TestContext) {
  const { mock: requests } = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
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
  const drawn = (): number[][][] => {
    const vertices = channels.get('roads');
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
  return { drawn, credits, note, requests, showsLines, channels, show: (...view: Parameters<typeof show>) => show(...view) };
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

test('with third-party services switched off no roads are drawn and nothing is requested', async t => {
  load([road('street', 5)]);
  applyFeatureSelection({ default: 'all', disable: ['privacy.third-party'] });
  const { drawn, credits, requests } = mount(t);
  await settle();
  await settle();
  assert.deepEqual(drawn(), []);
  assert.doesNotMatch(credits(), /Roads by the city/);
  assert.equal(requests.callCount(), 0);
});
