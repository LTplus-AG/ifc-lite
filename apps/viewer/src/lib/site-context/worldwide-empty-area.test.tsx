/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end verification for #15131: an Overture area with no buildings (or
 * only underground buildings) is a normal outcome — shown inline in the Site
 * panel without throwing into `settleLoadFailure` / `posthog.captureException`,
 * while real Overture failures still reach error reporting and error UI.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import proj4 from 'proj4';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import {
  encodeContextSnapshotGlb,
  FOOTPRINT_PREVIEW_ADAPTER_ID,
  readOvertureFootprints,
  WORLDWIDE_CONTEXT_CATALOG,
  type OvertureFootprints,
} from '@ifc-lite/site-context';
import { resolve } from '@/i18n/registry';
import { posthog } from '@/lib/analytics';
import { useActivityJournal } from '@/lib/activity/activity-journal';
import { resetFeaturesForTest } from '@/lib/features';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { createModelLoadActivity, installModelLoadCanceller } from '@/hooks/modelLoadCanceller';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { decodeFootprintContext } from '@/hooks/ingest/footprintContextDecode';
import { loadSiteContextModel } from '@/hooks/ingest/siteContextLoad';
import type { RegionalContextReply, RegionalContextRequest } from '@/hooks/ingest/regionalContextClient';
import { useViewerStore, type FederatedModel } from '@/store';
import { siteContextCategoryFor } from '@/store/slices/siteContextSlice';
import { WorldwideContextSection } from '@/components/viewer/site-context/WorldwideContextSection';
import { cleanup, render, waitFor } from '@/test/render';
import { loadDialogs } from '@/test/dialog-host';
import { fixtureModel } from '@/test/store-fixture';
import { captureSiteContextAnchorInputs } from './site-context-anchor';
import { clearWorldwideContextPlanCache, type WorldwideContextPlanResult } from './worldwide-context-plan';
import { loadWorldwideContext } from './worldwide-context-load';

const initialState = useViewerStore.getState();
const originalWorker = globalThis.Worker;
let loaderRoot: Root | null = null;
let loaderHost: HTMLDivElement | null = null;

afterEach(async () => {
  globalThis.Worker = originalWorker;
  cleanup();
  if (loaderRoot) {
    const current = loaderRoot;
    loaderRoot = null;
    await act(async () => current.unmount());
  }
  loaderHost?.remove();
  loaderHost = null;
  resetFeaturesForTest();
  clearWorldwideContextPlanCache();
  useActivityJournal.setState({ jobs: [] });
  localStorage.clear();
  sessionStorage.clear();
  useViewerStore.setState(initialState, true);
});

const BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
const COORD_INFO: CoordinateInfo = {
  shiftedBounds: BOUNDS,
  originalBounds: BOUNDS,
  originShift: { x: 0, y: 0, z: 0 },
  hasLargeCoordinates: false,
};

function anchorModel(id = 'site-anchor'): FederatedModel {
  return {
    ...fixtureModel(id),
    ifcDataStore: null,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORD_INFO },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo: COORD_INFO,
      lengthUnitScale: 1,
      projectedCRS: { id: 3, name: 'EPSG:2154', mapUnitScale: 1 },
      mapConversion: {
        id: 1, sourceCRS: 2, targetCRS: 3,
        eastings: 653210, northings: 6862010, orthogonalHeight: 35,
        xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
      },
    }),
  };
}

function footprintPlan(modelId: string): WorldwideContextPlanResult {
  const dataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID)!;
  const bounds: [number, number, number, number] = [2.36, 48.85, 2.37, 48.86];
  return {
    lon: 2.3622,
    lat: 48.8564,
    crs: 'EPSG:2154',
    projectedCenter: [653210, 6862010],
    bounds,
    area: { cell: bounds, radius: 100, projected: {} },
    verticalCrs: null,
    placementKey: captureSiteContextAnchorInputs(modelId).placement,
    layers: [{ kind: 'buildings', dataset, bounds, approximatePreview: true }],
    unavailable: [],
    detailedWithin: {},
    streetscape: { queries: [], unplaced: [] },
    streetscapeFallback: { bounds },
  };
}

async function mountLoader(): Promise<ReturnType<typeof useIfcLoader>> {
  const holder: { api: ReturnType<typeof useIfcLoader> | null } = { api: null };
  function Probe(): null {
    holder.api = useIfcLoader();
    return null;
  }
  loaderHost = document.createElement('div');
  document.body.appendChild(loaderHost);
  loaderRoot = createRoot(loaderHost);
  const { ConfirmDialogHost } = await loadDialogs();
  await act(async () => {
    loaderRoot!.render(<><Probe /><ConfirmDialogHost /></>);
  });
  assert.ok(holder.api, 'useIfcLoader mounted');
  return holder.api;
}

/**
 * Stand-in Worker executing the exact `regionalContext.worker.ts` `prepared-footprints`
 * branch so `useIfcLoader.loadFile` runs the real worker-client -> ingest -> `settleLoadFailure`
 * path end-to-end.
 */
function installPreparedFootprintsWorker(
  readPublicFootprints: (bounds: [number, number, number, number], signal?: AbortSignal) => Promise<OvertureFootprints>,
  onTerrainCalled?: () => void,
): void {
  class FakeWorker {
    onmessage: ((event: MessageEvent<RegionalContextReply>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent) => void) | null = null;
    private terminated = false;
    terminate(): void { this.terminated = true; }
    postMessage(request: RegionalContextRequest): void {
      if (request.provider !== 'prepared-footprints') {
        queueMicrotask(() => {
          if (!this.terminated) this.onmessage?.(new MessageEvent('message', { data: { ok: false, error: 'unexpected provider' } }));
        });
        return;
      }
      void (async () => {
        try {
          const snapshot = await decodeFootprintContext(request.bounds, request.targetCrs, '', request.massing, request.groundGrid, {
            readPublicFootprints,
            readTerrainGround: async () => { onTerrainCalled?.(); throw new Error('terrain unavailable'); },
          });
          const bytes = await encodeContextSnapshotGlb(snapshot);
          const buffer = bytes.slice().buffer;
          if (!this.terminated) {
            this.onmessage?.(new MessageEvent('message', {
              data: { ok: true, name: 'prepared-footprints.context.glb', bytes: buffer },
            }));
          }
        } catch (error) {
          if (!this.terminated) {
            this.onmessage?.(new MessageEvent('message', {
              data: { ok: false, error: error instanceof Error ? error.message : String(error) },
            }));
          }
        }
      })();
    }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: FakeWorker });
}

function emptyOvertureFetch(url: string): Promise<Response> {
  const release = '2026-12-01.0';
  if (url.endsWith('/catalog.json')) return Promise.resolve(new Response(JSON.stringify({ latest: release }), { status: 200 }));
  if (url.endsWith('/collection.json')) {
    return Promise.resolve(new Response(JSON.stringify({
      extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
      links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
    }), { status: 200 }));
  }
  return Promise.reject(new Error(`unexpected ${url}`));
}

test('empty Overture area shows a clear inline notice with zero PostHog error reports and skips terrain lookup (#15131)', async (t) => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const anchor = anchorModel();
  useViewerStore.setState({ models: new Map([[anchor.id, anchor]]) });
  const loader = await mountLoader();
  const plan = footprintPlan(anchor.id);
  const capture = t.mock.method(posthog, 'captureException', () => undefined);
  let terrainCalls = 0;

  installPreparedFootprintsWorker(
    (bounds, signal) => readOvertureFootprints({
      bounds, signal, fetch: emptyOvertureFetch,
      parseCityJson: () => { throw new Error('must not call parseCityJson on empty area'); },
    }),
    () => { terrainCalls++; },
  );

  await loadWorldwideContext(
    anchor.id, plan, 100, plan.layers, 'estimated',
    async (file, options) => {
      const id = `ctx-empty-${Date.now()}`;
      await act(async () => {
        await loader.loadFile(file, { kind: 'federated', modelId: id, name: file.name }, {
          siteContextArrival: options.siteContextArrival,
          onLoadError: options.onError,
          retryOperation: options.retryOperation,
        });
      });
      return useViewerStore.getState().models.has(id) ? id : null;
    },
    () => {},
    false,
  );

  assert.equal(capture.mock.callCount(), 0, 'empty Overture area must never trigger posthog.captureException');
  assert.equal(terrainCalls, 0, 'empty Overture area must not fetch terrain ground');
  const emptyJobs = useActivityJournal.getState().jobs.filter(job => job.kind === 'load');
  assert.equal(emptyJobs.length, 1, 'one load activity row is recorded');
  assert.equal(emptyJobs[0]?.outcome, 'completed', 'handled empty Overture area must finish completed in activity tray');
  assert.equal(emptyJobs[0]?.detailKey, undefined, 'handled empty Overture area must not record activityTray.load.noModel');
  assert.equal(emptyJobs[0]?.detail, undefined);
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null, 'handled empty area must not mark a model as loaded');
  const bldgCat = useViewerStore.getState().siteContextCategories.buildings;
  assert.ok(bldgCat, 'buildings category state is recorded');
  assert.notEqual(bldgCat.status, 'error', 'empty area must not end in error status');
  assert.ok(bldgCat.issues.some(i => i.code === 'overture-buildings-empty'), 'structured empty-area issue code is recorded');

  const root = render(<WorldwideContextSection modelId={anchor.id} addModel={async () => null} removeModel={() => {}} />);
  await waitFor(
    () => Boolean(root.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')),
    'inline empty-area notice renders in WorldwideContextSection',
  );
  const notice = root.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]');
  assert.ok(notice);
  assert.match(notice.textContent ?? '', /Overture Maps lists no buildings in this area/);
  assert.equal(root.querySelector('[role="alert"]'), null, 'no error alert shown for normal empty area');
  assert.equal(root.querySelector('[data-testid="worldwide-try-estimated-3d"]'), null, 'no Estimated 3D button when source has no buildings');
  assert.equal(root.querySelector('[data-testid="worldwide-try-flat-2d"]'), null, 'no Flat 2D button when source has no buildings');
});

test('underground-only Overture area tells the user underground buildings were omitted with zero PostHog reports (#15131)', async (t) => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const anchor = anchorModel();
  useViewerStore.setState({ models: new Map([[anchor.id, anchor]]) });
  const loader = await mountLoader();
  const plan = footprintPlan(anchor.id);
  const capture = t.mock.method(posthog, 'captureException', () => undefined);

  installPreparedFootprintsWorker(async () => ({
    release: '2026-12-01.0',
    transport: { requests: 4, bytes: 1024 },
    model: {
      version: '2.0',
      complete: true,
      diagnostics: [{
        code: 'overture-buildings-underground-only',
        object_id: null,
        count: 3,
        message: 'Overture lists only 3 underground buildings in this area; underground buildings are omitted.',
      }],
      metadata: {
        artifact_kind: 'context-footprint-intermediate-v1',
        horizontal_crs: 'OGC:CRS84',
        height_reference: 'unknown',
        massing: 'disabled',
        trusted_placement: false,
        release: 'Overture 2026-12-01.0',
        license: 'ODbL-1.0',
        terms_url: 'https://docs.overturemaps.org/attribution/',
        attribution: '© OpenStreetMap contributors, Overture Maps Foundation. Building sources here: OpenStreetMap',
      },
      features: [],
    },
  }));

  await loadWorldwideContext(
    anchor.id, plan, 100, plan.layers, 'planar',
    async (file, options) => {
      const id = `ctx-underground-${Date.now()}`;
      await act(async () => {
        await loader.loadFile(file, { kind: 'federated', modelId: id, name: file.name }, {
          siteContextArrival: options.siteContextArrival,
          onLoadError: options.onError,
          retryOperation: options.retryOperation,
        });
      });
      return useViewerStore.getState().models.has(id) ? id : null;
    },
    () => {},
    false,
  );

  assert.equal(capture.mock.callCount(), 0, 'underground-only Overture area must not report an exception');
  const undergroundJobs = useActivityJournal.getState().jobs.filter(job => job.kind === 'load');
  assert.equal(undergroundJobs.length, 1, 'one load activity row is recorded');
  assert.equal(undergroundJobs[0]?.outcome, 'completed', 'handled underground-only Overture area must finish completed in activity tray');
  assert.equal(undergroundJobs[0]?.detailKey, undefined);
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null, 'underground-only empty area must not mark a model as loaded');
  const bldgCat = useViewerStore.getState().siteContextCategories.buildings;
  assert.notEqual(bldgCat?.status, 'error');
  const issue = bldgCat?.issues.find(i => i.code === 'overture-buildings-underground-only');
  assert.equal(issue?.count, 3);

  const root = render(<WorldwideContextSection modelId={anchor.id} addModel={async () => null} removeModel={() => {}} />);
  await waitFor(
    () => Boolean(root.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')),
    'inline underground-only notice renders in WorldwideContextSection',
  );
  const notice = root.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]');
  assert.match(notice?.textContent ?? '', /3 underground buildings/);
  assert.equal(root.querySelector('[role="alert"]'), null);
});

test('real Overture failure still reports to PostHog and shows error alert (#15131)', async (t) => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const anchor = anchorModel();
  useViewerStore.setState({ models: new Map([[anchor.id, anchor]]) });
  const loader = await mountLoader();
  const plan = footprintPlan(anchor.id);
  const capture = t.mock.method(posthog, 'captureException', () => undefined);

  installPreparedFootprintsWorker(
    (bounds, signal) => readOvertureFootprints({
      bounds, signal,
      fetch: async () => new Response(null, { status: 503 }),
      parseCityJson: () => { throw new Error('must not parse on HTTP 503'); },
    }),
  );

  await loadWorldwideContext(
    anchor.id, plan, 100, plan.layers, 'estimated',
    async (file, options) => {
      const id = `ctx-fail-${Date.now()}`;
      await act(async () => {
        await loader.loadFile(file, { kind: 'federated', modelId: id, name: file.name }, {
          siteContextArrival: options.siteContextArrival,
          onLoadError: options.onError,
          retryOperation: options.retryOperation,
        });
      });
      return useViewerStore.getState().models.has(id) ? id : null;
    },
    () => {},
    false,
  );

  assert.equal(capture.mock.callCount(), 1, 'real Overture HTTP 503 failure must still report to PostHog');
  const props = capture.mock.calls[0]?.arguments[1] as Record<string, unknown> | undefined;
  assert.equal(props?.context, 'ifc_model_load');
  const failedJobs = useActivityJournal.getState().jobs.filter(job => job.kind === 'load');
  assert.equal(failedJobs.length, 1);
  assert.equal(failedJobs[0]?.outcome, 'failed', 'real Overture HTTP 503 failure must finish failed in activity tray');
  assert.match(failedJobs[0]?.detail ?? '', /HTTP 503/);
  const bldgCat = useViewerStore.getState().siteContextCategories.buildings;
  assert.equal(bldgCat?.status, 'error');
  assert.match(bldgCat?.issues.map(i => i.message).join(' ') ?? '', /HTTP 503/);

  const root = render(<WorldwideContextSection modelId={anchor.id} addModel={async () => null} removeModel={() => {}} />);
  await waitFor(() => Boolean(root.querySelector('[role="alert"]')), 'error alert shown for real failure');
  assert.equal(root.querySelector('[role="alert"]')?.textContent, resolve('siteContext.worldwide.loadFailed'));
  assert.equal(root.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]'), null);
});

test('standalone dropped empty Overture GLB reports no-geometry rather than silently loading an empty model (#15131)', async () => {
  const emptySnapshot = await decodeFootprintContext([2.36, 48.85, 2.37, 48.86], 'EPSG:2154', '', 'estimated', undefined, {
    readPublicFootprints: (bounds, signal) => readOvertureFootprints({
      bounds, signal, fetch: emptyOvertureFetch,
      parseCityJson: () => { throw new Error('must not parse'); },
    }),
  });
  const dropErrors: Array<{ code: string; message: string }> = [];
  let finalized = false;
  await loadSiteContextModel({
    buffer: (await encodeContextSnapshotGlb(emptySnapshot)).slice().buffer,
    modelId: 'dropped-empty',
    fileName: 'empty.context.glb',
    fileSizeMB: 0.001,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => {},
    onPrimary: () => {},
    finalize: async () => { finalized = true; },
    loadSibling: () => {},
    onError: (code, message) => { dropErrors.push({ code, message }); },
  });
  assert.equal(finalized, false, 'dropped empty GLB must not silently finalize as an empty model');
  assert.equal(dropErrors.length, 1);
  assert.equal(dropErrors[0]?.code, 'no-geometry');
  assert.match(dropErrors[0]?.message ?? '', /Overture lists no buildings in this area/);
});

test('handled empty load completes with published=false while preserving no-model, failure and cancellation precedence (#15131)', () => {
  const latestJob = () => useActivityJournal.getState().jobs.at(-1);

  // Handled empty completion keeps published=false and does not call rememberModelLoaded().
  const empty = createModelLoadActivity('empty.context.glb');
  assert.equal(typeof empty.completeWithoutModel, 'function', 'activity exposes completeWithoutModel');
  const releaseEmpty = installModelLoadCanceller('federated', () => {}, () => null, empty);
  empty.completeWithoutModel();
  assert.equal(empty.published, false, 'handled empty completion keeps published=false');
  releaseEmpty();
  assert.equal(latestJob()?.outcome, 'completed');
  assert.equal(latestJob()?.detailKey, undefined);
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null, 'handled empty completion must not record model-loaded history');

  // Ordinary no-model completion still fails with activityTray.load.noModel.
  const noModel = createModelLoadActivity('empty.ifc');
  const releaseNoModel = installModelLoadCanceller('federated', () => {}, () => null, noModel);
  releaseNoModel();
  assert.equal(latestJob()?.outcome, 'failed');
  assert.equal(latestJob()?.detailKey, 'activityTray.load.noModel');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null);

  // Real failure outranks handled empty completion.
  const failed = createModelLoadActivity('failed.context.glb');
  const releaseFailed = installModelLoadCanceller('federated', () => {}, () => null, failed);
  failed.completeWithoutModel();
  failed.fail('Overture HTTP 503');
  releaseFailed();
  assert.equal(latestJob()?.outcome, 'failed');
  assert.equal(latestJob()?.detail, 'Overture HTTP 503');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null);

  // Explicit cancelled flag outranks handled empty completion.
  const explicitCancel = createModelLoadActivity('explicit-cancel.context.glb');
  const releaseExplicitCancel = installModelLoadCanceller('federated', () => {}, () => null, explicitCancel);
  explicitCancel.completeWithoutModel();
  explicitCancel.cancelled = true;
  releaseExplicitCancel();
  assert.equal(latestJob()?.outcome, 'cancelled');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null);

  // User Cancel (cancelRequested without abandon) outranks handled empty completion.
  const requestedCancel = createModelLoadActivity('requested-cancel.context.glb');
  requestedCancel.interrupt = () => {};
  const releaseRequestedCancel = installModelLoadCanceller('federated', () => {}, () => null, requestedCancel);
  useViewerStore.getState().activeLoadCanceller?.();
  requestedCancel.completeWithoutModel();
  releaseRequestedCancel();
  assert.equal(latestJob()?.outcome, 'cancelled');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null);

  // Abandoned load (Cancel without interrupt) outranks handled empty completion.
  const abandoned = createModelLoadActivity('abandoned.context.glb');
  const releaseAbandoned = installModelLoadCanceller('federated', () => {}, () => null, abandoned);
  useViewerStore.getState().activeLoadCanceller?.();
  abandoned.completeWithoutModel();
  releaseAbandoned();
  assert.equal(latestJob()?.outcome, 'cancelled');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), null);

  // A genuinely published model still records model-loaded history.
  const published = createModelLoadActivity('model.ifc');
  const releasePublished = installModelLoadCanceller('federated', () => {}, () => null, published);
  published.published = true;
  releasePublished();
  assert.equal(latestJob()?.outcome, 'completed');
  assert.equal(localStorage.getItem('ifc-lite:has-loaded-model'), '1');
});

test('idle empty-area notices are scoped to requesting anchor A and hidden for anchor B for both empty reasons (#15131)', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const cases = [
    {
      reason: 'no-buildings' as const,
      expectedCode: 'overture-buildings-empty',
      expectedText: /Overture Maps lists no buildings in this area/,
      detail: {
        kind: 'buildings' as const,
        reason: 'no-buildings' as const,
        unplacedCount: 0,
        totalCount: 0,
        message: 'Overture lists no buildings in this area.',
        issues: [],
        attribution: [],
      },
    },
    {
      reason: 'underground-only' as const,
      expectedCode: 'overture-buildings-underground-only',
      expectedText: /4 underground buildings/,
      detail: {
        kind: 'buildings' as const,
        reason: 'underground-only' as const,
        unplacedCount: 0,
        totalCount: 0,
        undergroundCount: 4,
        message: 'Overture lists only 4 underground buildings in this area; underground buildings are omitted.',
        issues: [],
        attribution: [],
      },
    },
  ];

  for (const scenario of cases) {
    cleanup();
    clearWorldwideContextPlanCache();
    const modelA = anchorModel('model-a');
    const modelB = anchorModel('model-b');
    useViewerStore.setState({
      ...initialState,
      models: new Map([[modelA.id, modelA], [modelB.id, modelB]]),
    });
    const planA = footprintPlan(modelA.id);

    await loadWorldwideContext(
      modelA.id, planA, 100, planA.layers, 'estimated',
      async (_file, options) => {
        const handled = options.siteContextArrival?.onEmptyFootprintPreview?.(scenario.detail);
        assert.equal(handled, true);
        return null;
      },
      () => {},
      false,
    );

    const record = useViewerStore.getState().siteContextCategories.buildings;
    assert.equal(record?.status, 'idle');
    assert.equal(record?.requestedFor, modelA.id);
    assert.ok(siteContextCategoryFor(record, modelA.id)?.issues.some(i => i.code === scenario.expectedCode));
    assert.equal(siteContextCategoryFor(record, modelB.id), undefined, `idle ${scenario.reason} notice must not carry over to model B`);

    const panelA = render(<WorldwideContextSection modelId={modelA.id} addModel={async () => null} removeModel={() => {}} />);
    await waitFor(
      () => Boolean(panelA.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')),
      `same-anchor model A renders ${scenario.reason} notice`,
    );
    assert.match(panelA.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')?.textContent ?? '', scenario.expectedText);

    cleanup();
    const panelB = render(<WorldwideContextSection modelId={modelB.id} addModel={async () => null} removeModel={() => {}} />);
    await waitFor(
      () => (panelB.textContent ?? '').includes('EPSG:2154'),
      `model B panel finishes planning (${scenario.reason})`,
    );
    assert.equal(
      panelB.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]'),
      null,
      `model B must not display model A idle ${scenario.reason} notice`,
    );
    assert.equal(panelB.querySelector('[role="alert"]'), null);
  }
});

test('retained done/partial layer stays visible with attribution for anchor B while hiding anchor A empty-area notices (#15131)', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const priorAttribution = [{
    datasetId: 'prior-city-buildings',
    text: 'Prior City 3D Buildings',
    licence: 'CC-BY-4.0',
    termsUrl: 'https://example.org/terms',
    restrictions: [],
    termsVerifiedOn: null,
  }];
  const priorIssue = {
    code: 'prior-layer-note',
    severity: 'warning' as const,
    message: 'Prior buildings use estimated heights.',
  };

  const cases = [
    {
      complete: true,
      expectedStatus: 'done' as const,
      withFallbackFailure: false,
      expectedNotice: /Overture Maps lists no buildings in this area/,
      detail: {
        kind: 'buildings' as const,
        reason: 'no-buildings' as const,
        unplacedCount: 0,
        totalCount: 0,
        message: 'Overture lists no buildings in this area.',
        issues: [],
        attribution: [],
      },
    },
    {
      complete: false,
      expectedStatus: 'partial' as const,
      withFallbackFailure: true,
      expectedNotice: /2 underground buildings/,
      detail: {
        kind: 'buildings' as const,
        reason: 'underground-only' as const,
        unplacedCount: 0,
        totalCount: 0,
        undergroundCount: 2,
        message: 'Overture lists only 2 underground buildings in this area; underground buildings are omitted.',
        issues: [],
        attribution: [],
      },
    },
  ];

  for (const scenario of cases) {
    cleanup();
    clearWorldwideContextPlanCache();
    const modelA = anchorModel('model-a');
    const modelB = anchorModel('model-b');
    const prevBuildings: FederatedModel = { ...fixtureModel('prev-buildings'), visible: true };
    useViewerStore.setState({
      ...initialState,
      models: new Map([
        [modelA.id, modelA],
        [modelB.id, modelB],
        [prevBuildings.id, prevBuildings],
      ]),
      siteContextModels: new Map([[prevBuildings.id, {
        kind: 'buildings',
        attribution: priorAttribution,
        issues: [priorIssue],
        complete: scenario.complete,
        origin: [653210, 6862010, 35],
      }]]),
      siteContextCategories: {
        buildings: {
          status: scenario.expectedStatus,
          modelId: prevBuildings.id,
          anchorModelId: modelB.id,
          attribution: priorAttribution,
          issues: [priorIssue],
        },
      },
    });

    const basePlanA = footprintPlan(modelA.id);
    const planA: WorldwideContextPlanResult = scenario.withFallbackFailure
      ? { ...basePlanA, layers: [{ ...basePlanA.layers[0], fallback: basePlanA.layers[0] }] }
      : basePlanA;

    let attempts = 0;
    await loadWorldwideContext(
      modelA.id, planA, 100, planA.layers, 'estimated',
      async (_file, options) => {
        attempts += 1;
        if (scenario.withFallbackFailure && attempts === 1) {
          options.onError?.('Preferred building source unavailable.');
          return null;
        }
        const handled = options.siteContextArrival?.onEmptyFootprintPreview?.(scenario.detail);
        assert.equal(handled, true);
        return null;
      },
      () => {},
      false,
    );

    const record = useViewerStore.getState().siteContextCategories.buildings;
    assert.equal(record?.status, scenario.expectedStatus);
    assert.equal(record?.modelId, prevBuildings.id);
    assert.equal(record?.requestedFor, modelA.id);

    const forB = siteContextCategoryFor(record, modelB.id);
    assert.equal(forB?.status, scenario.expectedStatus, 'retained layer status stays intact for model B');
    assert.equal(forB?.modelId, prevBuildings.id, 'retained layer modelId stays intact for model B');
    assert.deepEqual(forB?.attribution, priorAttribution, 'retained layer attribution stays intact for model B');
    assert.deepEqual(forB?.issues, [priorIssue], 'only the retained layer own issues remain visible for model B');

    const showBuildingsLabel = resolve('siteContext.worldwide.showLayer', { layer: resolve('siteContext.category.buildings') });

    // Same-anchor display (model A): retained layer + model A inline notice (and fallback warning if any).
    const panelA = render(<WorldwideContextSection modelId={modelA.id} addModel={async () => null} removeModel={() => {}} />);
    await waitFor(
      () => Boolean(panelA.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')),
      `same-anchor model A shows empty-area notice alongside retained ${scenario.expectedStatus} layer`,
    );
    assert.match(panelA.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]')?.textContent ?? '', scenario.expectedNotice);
    assert.match(panelA.textContent ?? '', /Prior City 3D Buildings/, 'retained attribution visible for model A');
    assert.match(panelA.textContent ?? '', /Prior buildings use estimated heights\./, 'retained layer own issue visible for model A');
    assert.ok((panelA.textContent ?? '').includes(showBuildingsLabel), 'retained layer visibility toggle visible for model A');
    assert.match(panelA.textContent ?? '', new RegExp(resolve(`siteContext.status.${scenario.expectedStatus}`)));
    if (scenario.withFallbackFailure) {
      assert.match(panelA.textContent ?? '', /Preferred building source unavailable\./, 'fallback warning visible for model A');
    }

    // Other-anchor display (model B): retained layer visibility, status, attribution & own issues preserved; A notice hidden.
    cleanup();
    const panelB = render(<WorldwideContextSection modelId={modelB.id} addModel={async () => null} removeModel={() => {}} />);
    await waitFor(
      () => (panelB.textContent ?? '').includes('Prior City 3D Buildings'),
      `model B keeps retained ${scenario.expectedStatus} layer attribution`,
    );
    assert.equal(
      panelB.querySelector('[data-testid="worldwide-footprints-empty-area-notice"]'),
      null,
      `model B must not display model A empty-area notice over retained ${scenario.expectedStatus} layer`,
    );
    assert.ok((panelB.textContent ?? '').includes(showBuildingsLabel), 'retained layer visibility toggle preserved for model B');
    assert.match(panelB.textContent ?? '', new RegExp(resolve(`siteContext.status.${scenario.expectedStatus}`)));
    assert.match(panelB.textContent ?? '', /Prior buildings use estimated heights\./, 'retained layer own issue preserved for model B');
    assert.doesNotMatch(panelB.textContent ?? '', /Preferred building source unavailable\./, 'model A fallback warning must not leak to model B');
    assert.equal(panelB.querySelector('[role="alert"]'), null);
  }
});
