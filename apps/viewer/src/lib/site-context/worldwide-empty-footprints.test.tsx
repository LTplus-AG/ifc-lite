/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import proj4 from 'proj4';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import {
  FOOTPRINT_PREVIEW_ADAPTER_ID,
  WORLDWIDE_CONTEXT_CATALOG,
  type ContextSnapshot,
} from '@ifc-lite/site-context';
import { act } from 'react';
import de from '@/i18n/locales/de';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { resetFeaturesForTest } from '@/lib/features';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { loadSiteContextModel } from '@/hooks/ingest/siteContextLoad';
import type { EmptyFootprintPreviewDetail, SiteContextArrival } from '@/hooks/modelLoadOptions';
import { useViewerStore, type FederatedModel } from '@/store';
import { APPROXIMATE_HEIGHTS, siteContextSpatialReference } from './site-context-model';
import { FOOTPRINT_GROUND_UNAVAILABLE, FOOTPRINT_PREVIEW_UNPLACED } from './site-context-snapshot';
import { clearWorldwideContextPlanCache, type WorldwideContextPlanResult } from './worldwide-context-plan';
import { FOOTPRINT_SOURCE_HEIGHTS_EMPTY, OVERTURE_BUILDINGS_EMPTY } from './site-context-snapshot';
import { loadWorldwideContext } from './worldwide-context-load';
import { WorldwideContextSection } from '@/components/viewer/site-context/WorldwideContextSection';

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initialState, true);
});

const BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
const COORD_INFO: CoordinateInfo = {
  shiftedBounds: BOUNDS,
  originalBounds: BOUNDS,
  originShift: { x: 0, y: 0, z: 0 },
  hasLargeCoordinates: false,
};

function parisNoVDatumModel(id = 'paris-anchor', verticalDatum?: string): FederatedModel {
  const base = fixtureModel(id);
  return {
    ...base,
    ifcDataStore: null,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORD_INFO },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo: COORD_INFO,
      lengthUnitScale: 1,
      projectedCRS: { id: 3, name: 'EPSG:2154', mapUnitScale: 1, ...(verticalDatum ? { verticalDatum } : {}) },
      mapConversion: {
        id: 1, sourceCRS: 2, targetCRS: 3,
        eastings: 653210, northings: 6862010, orthogonalHeight: 35,
        xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
      },
    }),
  };
}

function unplacedFootprintsSnapshot(count: number, groundUnavailable = false): ContextSnapshot {
  const message = groundUnavailable
    ? 'Context terrain ground unavailable (service outage).'
    : `${count} footprints lacked a usable ground sample or height and were omitted from the 3D preview.`;
  const layer: ContextSnapshot['layers'][number] = {
    kind: 'buildings',
    features: Array.from({ length: count }, (_, idx) => ({
      id: `bldg:${idx}`,
      sourceId: 'overture',
      sourceObjectId: `overture:${idx}`,
      ifcType: 'IfcBuilding',
      name: `Building ${idx}`,
      origin: [653210, 6862010, 0] as [number, number, number],
      mesh: null,
      attributes: { FootprintPreview: { Attributes: { ground_elevation_m: null } } },
      provenance: {},
    })),
    attribution: [{
      datasetId: 'overture:2026-12-16.0',
      text: '© OpenStreetMap contributors, Overture Maps Foundation',
      licence: 'ODbL-1.0',
      termsUrl: 'https://docs.overturemaps.org/attribution/',
      restrictions: [],
      termsVerifiedOn: '2026-12-19',
    }],
    issues: [
      { code: APPROXIMATE_HEIGHTS, severity: 'warning', message: 'Approximate backdrop heights.' },
      {
        code: groundUnavailable ? FOOTPRINT_GROUND_UNAVAILABLE : FOOTPRINT_PREVIEW_UNPLACED,
        severity: 'warning',
        message,
      },
    ],
    complete: false,
    coverage: {
      status: 'partial',
      requestedExtent: [2.36, 48.85, 2.37, 48.86],
      receivedExtent: [2.36, 48.85, 2.37, 48.86],
      reasons: [message],
    },
  };
  return {
    frame: { crs: 'EPSG:2154', verticalCrs: null, origin: [653210, 6862010, 0], axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: [],
    sources: [{
      id: 'overture',
      providerId: 'overture-maps',
      datasetId: 'overture-footprints-preview',
      release: '2026-12-16.0',
      frame: {
        crs: 'EPSG:4326',
        verticalCrs: null,
        horizontalUnitToMetres: null,
        verticalUnitToMetres: null,
        axes: null,
      },
      operation: { kind: 'converted', description: 'Reprojected to EPSG:2154', accuracyMetres: null },
      rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
      provenance: {},
    }],
    layers: [layer],
  };
}

test('loadSiteContextModel routes panel 0/119 unplaced footprints inline without global error, while preserving genuine errors and standalone drops', async () => {
  const anchor = parisNoVDatumModel();
  useViewerStore.setState({ models: new Map([[anchor.id, anchor]]) });
  const snapshot = unplacedFootprintsSnapshot(119, false);

  // 1. Panel arrival with onEmptyFootprintPreview -> handled inline, zero onError calls
  const panelErrors: Array<{ code: string; message: string }> = [];
  const handled: EmptyFootprintPreviewDetail[] = [];
  let settled = 0;
  const run = new AbortController();
  const arrival: SiteContextArrival = {
    run,
    anchorModelId: anchor.id,
    wholeCategory: true,
    isCurrent: () => true,
    onEmptyFootprintPreview: (detail) => { handled.push(detail); return true; },
  };
  await loadSiteContextModel({
    buffer: new ArrayBuffer(0),
    document: { ...snapshot.frame, layers: snapshot.layers, snapshot },
    modelId: 'ctx-buildings-1',
    fileName: 'footprints-preview.context.json',
    fileSizeMB: 0,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => { settled++; },
    onPrimary: () => {},
    finalize: async () => { throw new Error('must not finalize empty layer'); },
    loadSibling: () => {},
    arrival,
    onError: (code, message) => { panelErrors.push({ code, message }); },
  });
  assert.equal(panelErrors.length, 0, '0/119 source-heights footprints must not trigger global load error');
  assert.equal(settled, 1, 'load UI must settle cleanly');
  assert.equal(handled.length, 1);
  assert.equal(handled[0]!.unplacedCount, 119);
  assert.equal(handled[0]!.totalCount, 119);
  assert.match(handled[0]!.message, /119 footprints lacked a usable ground sample or height/);

  // 2. Standalone dropped file (no arrival) -> genuine error path stays visible
  const dropErrors: Array<{ code: string; message: string }> = [];
  await loadSiteContextModel({
    buffer: new ArrayBuffer(0),
    document: { ...snapshot.frame, layers: snapshot.layers, snapshot },
    modelId: 'ctx-drop-1',
    fileName: 'footprints-preview.context.json',
    fileSizeMB: 0,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => {},
    onPrimary: () => {},
    finalize: async () => {},
    loadSibling: () => {},
    onError: (code, message) => { dropErrors.push({ code, message }); },
  });
  assert.equal(dropErrors.length, 1);
  assert.equal(dropErrors[0]!.code, 'no-geometry');

  // 3. Terrain ground-unavailable outage even with arrival -> genuine error stays visible
  const outageSnapshot = unplacedFootprintsSnapshot(12, true);
  const outageErrors: Array<{ code: string; message: string }> = [];
  const outageHandled: EmptyFootprintPreviewDetail[] = [];
  await loadSiteContextModel({
    buffer: new ArrayBuffer(0),
    document: { ...outageSnapshot.frame, layers: outageSnapshot.layers, snapshot: outageSnapshot },
    modelId: 'ctx-outage-1',
    fileName: 'footprints-preview.context.json',
    fileSizeMB: 0,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => {},
    onPrimary: () => {},
    finalize: async () => {},
    loadSibling: () => {},
    arrival: {
      run: new AbortController(),
      anchorModelId: anchor.id,
      wholeCategory: true,
      isCurrent: () => true,
      onEmptyFootprintPreview: (detail) => { outageHandled.push(detail); return true; },
    },
    onError: (code, message) => { outageErrors.push({ code, message }); },
  });
  assert.equal(outageHandled.length, 0, 'ground-unavailable outage must not be treated as source-heights omission');
  assert.equal(outageErrors.length, 1);
  assert.equal(outageErrors[0]!.code, 'no-geometry');

  // 4. Genuine corrupt GLB bytes -> format error stays visible
  const corruptErrors: Array<{ code: string; message: string }> = [];
  await loadSiteContextModel({
    buffer: new Uint8Array([1, 2, 3, 4]).buffer,
    modelId: 'ctx-corrupt-1',
    fileName: 'corrupt.glb',
    fileSizeMB: 0,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => {},
    onPrimary: () => {},
    finalize: async () => {},
    loadSibling: () => {},
    arrival,
    onError: (code, message) => { corruptErrors.push({ code, message }); },
  });
  assert.equal(corruptErrors.length, 1);
  assert.equal(corruptErrors[0]!.code, 'format');
});

test('loadWorldwideContext preserves terrain, previously valid buildings layer, and never silently estimates on 0/119 source-heights', async () => {
  const anchor = parisNoVDatumModel();
  const prevBuildings = fixtureModel('prev-buildings');
  const prevAttribution = [{
    datasetId: 'overture:prev',
    text: '© Overture Previous',
    licence: 'ODbL-1.0',
    termsUrl: 'https://docs.overturemaps.org/attribution/',
    restrictions: [] as string[],
    termsVerifiedOn: '2026-12-19',
  }];
  useViewerStore.setState({
    models: new Map([[anchor.id, anchor], [prevBuildings.id, prevBuildings]]),
    siteContextModels: new Map([[prevBuildings.id, {
      kind: 'buildings',
      attribution: prevAttribution,
      issues: [],
      complete: true,
      origin: [653210, 6862010, 0],
    }]]),
    siteContextCategories: {
      buildings: {
        status: 'done',
        modelId: prevBuildings.id,
        anchorModelId: anchor.id,
        attribution: prevAttribution,
        issues: [],
      },
    },
  });

  const footprintDataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID)!;
  const plan: WorldwideContextPlanResult = {
    lon: 2.3622,
    lat: 48.8564,
    crs: 'EPSG:2154',
    projectedCenter: [653210, 6862010],
    bounds: [2.36, 48.85, 2.37, 48.86],
    area: { cell: [2.36, 48.85, 2.37, 48.86], radius: 100, projected: {} },
    verticalCrs: null,
    placementKey: `${anchor.id}:EPSG:2154:none`,
    layers: [{ kind: 'buildings', dataset: footprintDataset, bounds: [2.36, 48.85, 2.37, 48.86], approximatePreview: true }],
    unavailable: [], detailedWithin: {},
    streetscape: { queries: [], unplaced: [] },
    streetscapeFallback: { bounds: [2.36, 48.85, 2.37, 48.86] },
  };

  // Match captureSiteContextAnchorInputs placement key directly via a fresh plan lookup
  const { captureSiteContextAnchorInputs } = await import('./site-context-anchor');
  plan.placementKey = captureSiteContextAnchorInputs(anchor.id).placement;

  const requestedMassings: string[] = [];
  await loadWorldwideContext(
    anchor.id,
    plan,
    100,
    plan.layers,
    'source-heights',
    async (file, options) => {
      const parsed = JSON.parse(await file.text()) as { massing?: string };
      requestedMassings.push(parsed.massing ?? 'none');
      const handled = options.siteContextArrival?.onEmptyFootprintPreview?.({
        kind: 'buildings',
        unplacedCount: 119,
        totalCount: 119,
        message: '119 footprints lacked a usable ground sample or height and were omitted from the 3D preview.',
        issues: [],
        attribution: [],
      });
      assert.equal(handled, true);
      return null;
    },
    () => {},
    false,
  );

  assert.deepEqual(requestedMassings, ['source-heights'], 'must never silently retry with estimated or planar');
  const state = useViewerStore.getState();
  assert.equal(state.siteContextError, null, 'must not set request-level error');
  assert.ok(state.models.has(prevBuildings.id), 'previously valid buildings model must remain in scene');
  const bldgCat = state.siteContextCategories.buildings;
  assert.equal(bldgCat?.status, 'done', 'previously valid buildings status preserved');
  assert.equal(bldgCat?.modelId, prevBuildings.id);
  assert.ok(
    bldgCat?.issues.some(i => i.code === FOOTPRINT_SOURCE_HEIGHTS_EMPTY && i.message.includes('119 footprints')),
    'inline unplaced reason/count must be surfaced',
  );
});

test('a failed preferred source stays reported when its estimated footprint fallback comes back empty (#15825)', async () => {
  const anchor = parisNoVDatumModel('paris-anchor', 'EPSG:5720');
  useViewerStore.setState({ models: new Map([[anchor.id, anchor]]) });
  const buildings = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.datasetId === 'bd-topo-buildings')!;
  const projected: WorldwideContextPlanResult['bounds'] = [653110, 6861910, 653310, 6862110];
  const footprintDataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID)!;
  const { captureSiteContextAnchorInputs } = await import('./site-context-anchor');
  const bounds: [number, number, number, number] = [2.36, 48.85, 2.37, 48.86];
  const footprints = { kind: 'buildings' as const, dataset: footprintDataset, bounds, approximatePreview: true };
  const plan: WorldwideContextPlanResult = {
    lon: 2.3622,
    lat: 48.8564,
    crs: 'EPSG:2154',
    projectedCenter: [653210, 6862010],
    bounds,
    area: { cell: bounds, radius: 100, projected: { 'EPSG:2154': projected } },
    verticalCrs: 'EPSG:5720',
    placementKey: captureSiteContextAnchorInputs(anchor.id).placement,
    layers: [{ kind: 'buildings', dataset: buildings, bounds: projected, fallback: footprints }],
    unavailable: [], detailedWithin: {},
    streetscape: { queries: [], unplaced: [] },
    streetscapeFallback: { bounds },
  };

  const requests: Array<[string, string | undefined]> = [];
  await loadWorldwideContext(anchor.id, plan, 100, plan.layers, 'source-heights', async (file, options) => {
    const { provider, massing } = JSON.parse(await file.text()) as { provider: string; massing?: string };
    requests.push([provider, massing]);
    if (provider === 'ign-france') {
      options.onError?.('City building service is down.');
      return null;
    }
    options.siteContextArrival?.onEmptyFootprintPreview?.({
      kind: 'buildings', reason: 'no-buildings', unplacedCount: 0, totalCount: 0,
      message: 'Overture lists no buildings in this area.', issues: [], attribution: [],
    });
    return null;
  }, () => {}, false);

  assert.deepEqual(requests, [
    ['ign-france', undefined],
    ['prepared-footprints', 'estimated'],
  ]);
  assert.deepEqual(
    useViewerStore.getState().siteContextCategories.buildings?.issues.map(issue => [issue.code, issue.message]),
    [
      ['site-context-load-failed', 'City building service is down.'],
      [OVERTURE_BUILDINGS_EMPTY, resolve('siteContext.worldwide.noBuildingsInArea')],
    ],
  );
});

test('WorldwideContextSection displays inline 0/119 reason and explicit Estimated 3D / Flat 2D recovery buttons without silent estimation', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const anchor = parisNoVDatumModel();
  useViewerStore.setState({
    models: new Map([[anchor.id, anchor]]),
    siteContextCategories: {
      terrain: { status: 'done', attribution: [], issues: [] },
      buildings: {
        status: 'idle',
        attribution: [],
        issues: [{
          code: FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
          severity: 'warning',
          message: '119 footprints lacked a usable ground sample or height and were omitted from the 3D preview.',
        }],
      },
    },
  });

  const invokedMassings: string[] = [];
  const root = render(
    <WorldwideContextSection
      modelId={anchor.id}
      addModel={async (file) => {
        const parsed = JSON.parse(await file.text()) as { massing?: string };
        invokedMassings.push(parsed.massing ?? 'none');
        return null;
      }}
      removeModel={() => {}}
    />,
  );

  await waitFor(
    () => Boolean(root.querySelector('[data-testid="worldwide-footprints-unplaced-notice"]')),
    'inline unplaced-footprints notice renders after async plan settles',
  );
  const notice = root.querySelector('[data-testid="worldwide-footprints-unplaced-notice"]');
  assert.ok(notice, 'the notice is shown');
  assert.match(notice.textContent ?? '', /119 footprints lacked a usable ground sample or height/);
  registerLocale('de', de);
  act(() => setLocale('de'));
  assert.match(notice.textContent ?? '', /119 Grundrisse haben keine brauchbare/, 'the notice speaks the language of the user');
  act(() => setLocale('en'));
  assert.ok(root.querySelector('[data-testid="worldwide-try-estimated-3d"]'), 'Estimated 3D is offered');
  assert.ok(root.querySelector('[data-testid="worldwide-try-flat-2d"]'), 'Flat 2D is offered');
  assert.equal(invokedMassings.length, 0, 'rendering the notice must never auto-load or silently estimate');

  // Explicit user click on Load Flat 2D
  click(root.querySelector('[data-testid="worldwide-try-flat-2d"]')!);
  await waitFor(() => invokedMassings.length === 1, 'explicit Flat 2D request issued');
  assert.deepEqual(invokedMassings, ['planar']);
  assert.equal(useViewerStore.getState().siteContextCategories.terrain?.status, 'done', 'terrain stays untouched when retrying buildings');

  // Restore inline notice and verify explicit user click on Load Estimated 3D
  useViewerStore.setState({
    siteContextCategories: {
      terrain: { status: 'done', attribution: [], issues: [] },
      buildings: {
        status: 'idle',
        attribution: [],
        issues: [{
          code: FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
          severity: 'warning',
          message: '119 footprints lacked a usable ground sample or height and were omitted from the 3D preview.',
        }],
      },
    },
  });
  await settle();
  click(root.querySelector('[data-testid="worldwide-try-estimated-3d"]')!);
  await waitFor(() => invokedMassings.length === 2, 'explicit Estimated 3D request issued');
  assert.deepEqual(invokedMassings, ['planar', 'estimated']);

  // Genuine error stays visible as role="alert" and does not show unplaced-footprints recovery buttons
  useViewerStore.setState({
    siteContextCategories: {
      terrain: { status: 'done', attribution: [], issues: [] },
      buildings: {
        status: 'error', requestedFor: anchor.id,
        attribution: [],
        issues: [{ code: 'site-context-load-failed', severity: 'error', message: 'Corrupt CityJSON payload' }],
      },
    },
  });
  await settle();
  assert.equal(root.querySelector('[data-testid="worldwide-footprints-unplaced-notice"]') === null, true, 'the notice is not shown');
  assert.equal(root.querySelector('[role="alert"]')?.textContent, resolve('siteContext.worldwide.loadFailed'));
  assert.match(root.querySelector('fieldset:not([role="radiogroup"])')?.textContent ?? '', /Corrupt CityJSON payload/, 'the reason is listed under Issues');
});

test('the recovery buttons also appear when the footprints stood in for a detailed source, and load the footprints', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const anchor = parisNoVDatumModel('paris-anchor', 'EPSG:5720');
  useViewerStore.setState({
    models: new Map([[anchor.id, anchor]]),
    siteContextCategories: { buildings: { status: 'idle', attribution: [], issues: [{ code: FOOTPRINT_SOURCE_HEIGHTS_EMPTY, severity: 'warning', message: '119 footprints were omitted.' }] } },
  });
  const requests: Array<Record<string, unknown>> = [];
  const root = render(<WorldwideContextSection modelId={anchor.id} removeModel={() => {}}
    addModel={async (file) => { requests.push(JSON.parse(await file.text())); return null; }} />);
  await waitFor(() => (root.textContent ?? '').includes(resolve('siteContext.source.buildingsMeasured')), 'the detailed source is planned');
  const button = root.querySelector('[data-testid="worldwide-try-estimated-3d"]');
  assert.ok(button, 'the way out is offered');
  click(button);
  await waitFor(() => requests.length === 1, 'the buildings are requested');
  assert.equal(requests[0].massing, 'estimated', 'the footprints are loaded, not the detailed source that failed');
});

test('terrain that loads while Natural is selected asks for its aerial images; other styles ask for none', async () => {
  const { captureSiteContextAnchorInputs } = await import('./site-context-anchor');
  const terrainDataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.adapterId.includes('elevation'))!;
  const bounds: [number, number, number, number] = [2.36, 48.85, 2.37, 48.86];
  const { fetch: originalFetch, OffscreenCanvas: originalCanvas } = globalThis;
  globalThis.OffscreenCanvas = class { getContext() { return {}; } } as unknown as typeof OffscreenCanvas;
  try {
    for (const style of ['satellite-natural', 'architectural-clay'] as const) {
      // With heights of its own the model stays the reference once the terrain, which has some too, is there.
      const anchor = parisNoVDatumModel('paris-anchor', 'EPSG:5720');
      useViewerStore.setState({ ...initialState, models: new Map([[anchor.id, anchor]]), siteContextVisualStyle: style }, true);
      const requested: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        requested.push(new URL(input instanceof Request ? input.url : String(input)).host);
        return new Response('gone', { status: 503 });
      }) as typeof globalThis.fetch;
      const plan: WorldwideContextPlanResult = {
        lon: 2.3622, lat: 48.8564, crs: 'EPSG:2154', projectedCenter: [653210, 6862010], bounds, verticalCrs: null,
        area: { cell: bounds, radius: 100, projected: {} },
        placementKey: captureSiteContextAnchorInputs(anchor.id).placement,
        layers: [{ kind: 'terrain', dataset: terrainDataset, bounds }],
        unavailable: [], detailedWithin: {}, streetscape: { queries: [], unplaced: [] }, streetscapeFallback: { bounds },
      };
      await loadWorldwideContext(anchor.id, plan, 100, plan.layers, 'source-heights', async (_file, options) => {
        const box = { min: { x: 0, y: 0, z: -80 }, max: { x: 80, y: 10, z: 0 } };
        const origin: [number, number, number] = [653210, 6862010, 0];
        const terrain: FederatedModel = {
          ...fixtureModel('terrain'),
          spatialReference: siteContextSpatialReference({ crs: 'EPSG:2154', verticalCrs: 'EPSG:3855', origin }, 'terrain', true),
          geometryResult: {
            meshes: [{
              expressId: 1, color: [0.5, 0.5, 0.5, 1], positions: new Float32Array([0, 0, 0, 40, 0, -40, 80, 0, -80]),
              normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
            }],
            totalVertices: 3, totalTriangles: 1, coordinateInfo: { ...COORD_INFO, shiftedBounds: box, originalBounds: box },
          },
        };
        const state = useViewerStore.getState();
        useViewerStore.setState({ models: new Map([...state.models, [terrain.id, terrain]]) });
        state.registerSiteContextModel(terrain.id, { kind: 'terrain', attribution: [], issues: [], complete: true, origin });
        state.setSiteContextCategory(options.siteContextArrival!.run, 'terrain', { status: 'done', modelId: terrain.id, anchorModelId: anchor.id });
        return terrain.id;
      }, () => {}, false);
      assert.equal(useViewerStore.getState().siteContextCategories.terrain?.modelId, 'terrain');
      if (style === 'satellite-natural') {
        for (let wait = 0; wait < 100 && !requested.length; wait += 1) await new Promise(done => setTimeout(done, 20));
        assert.deepEqual([...new Set(requested)], ['data.geopf.fr'], 'Paris is covered by the French service');
      }
      else {
        await settle();
        assert.deepEqual(requested, []);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.OffscreenCanvas = originalCanvas;
  }
});
