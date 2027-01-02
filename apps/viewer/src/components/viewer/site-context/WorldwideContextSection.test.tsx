/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The worldwide surroundings panel as a user meets it: a georeferenced IFC project outside
 * Switzerland, the real planner, store and load run, and a stand-in for the shared loader that
 * the test can hold, fail or let through. Whatever happens in between, the scene ends with the
 * layers the panel says it has, and with nothing from a run that is over.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, before, test, type TestContext } from 'node:test';
import { act } from 'react';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { SiteContextIssue } from '@ifc-lite/site-context';
import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import de from '@/i18n/locales/de';
import { installWasmVersionSkewRecovery } from '@/lib/wasm-version-skew';
import { installChunkVersionSkewRecovery } from '@/lib/chunk-version-skew';
import { loadWorldwideContext } from '@/lib/site-context/worldwide-context-load';
import { worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { clearWorldwideContextPlanCache, getWorldwideContextPlanSnapshot } from '@/lib/site-context/worldwide-context-plan';
import { useViewerStore, type FederatedModel } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.lazy';
import { parseIfcBytes } from '@/test/georef-check-fixture';
import { datumGrid, LONDON, WESTERTOREN, zeroShiftGrid } from '@/test/datum-grid';
import { deferred, type Deferred } from '@/test/race';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { arriveInScene, expectSceneMatchesCategories } from '@/test/site-context-scene';
import { fixtureModel } from '@/test/store-fixture';
import { WorldwideContextSection } from './WorldwideContextSection';

let initial = useViewerStore.getState();
before(async () => {
  // The georeference edits below go through the store's own action, which loads on demand.
  await ensureMutationAuthoringRuntime();
  initial = useViewerStore.getState();
});
afterEach(() => {
  cleanup();
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initial, true);
});

// ---- The project ------------------------------------------------------------

interface Place { crs: string; east: number; north: number; height: number; verticalDatum?: string }
/** No open national source is used here: both layers are the approximate worldwide ones. */
const TOKYO: Place = { crs: 'EPSG:32654', east: 388_000, north: 3_950_000, height: 12 };
const BERLIN: Place = { crs: 'EPSG:25833', east: 391_730, north: 5_819_960, height: 35, verticalDatum: 'DHHN2016' };
const PARIS: Place = { crs: 'EPSG:2154', east: 653_210, north: 6_862_010, height: 35, verticalDatum: 'IGN69' };

const BOX = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
const COORDINATES: CoordinateInfo = { shiftedBounds: BOX, originalBounds: BOX, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };

/** A parsed IFC project, so its position is read from the file and follows georeference edits as a loaded one does. */
async function projectAt(place: Place, id = 'project'): Promise<FederatedModel> {
  const datum = place.verticalDatum ? `'${place.verticalDatum}'` : '$';
  const ifcDataStore = await parseIfcBytes(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('project.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,1.));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,#3);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCUNITASSIGNMENT((#5));
#7=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'Project',$,$,$,$,(#4),#6);
#8=IFCPROJECTEDCRS('${place.crs}',$,$,${datum},$,$,#5);
#9=IFCMAPCONVERSION(#4,#8,${place.east.toFixed(3)},${place.north.toFixed(3)},${place.height.toFixed(3)},1.,0.,1.);
ENDSEC;
END-ISO-10303-21;
`));
  return {
    ...fixtureModel(id), ifcDataStore,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORDINATES },
  };
}

/** Move the project 500 m east, as the georeference editor does. */
function moveProject(): void {
  useViewerStore.getState().setGeorefField('project', 'mapConversion', 'eastings', TOKYO.east + 500, TOKYO.east);
  assert.equal(useViewerStore.getState().georefMutations.get('project')?.mapConversion?.eastings, TOKYO.east + 500, 'the edit was accepted');
}

// ---- The shared loader ------------------------------------------------------

type Kind = 'terrain' | 'buildings';

/**
 * Stands in for `useIfc().addModel`: reads the source file the panel built, puts a model in the
 * scene the way the shared loader does, and resolves with its id. The next load of a kind can be
 * held while it downloads or after its model is in the scene, or made to fail.
 */
class Loader {
  readonly calls: Array<{ kind: Kind; provider: string }> = [];
  /** The calls that refuse an area with gaps. */
  readonly requireAll: number[] = [];
  /** How each request for footprints asks for heights. */
  readonly massing: Array<string | undefined> = [];
  /** Every model that got as far as the scene, also those taken out again. */
  readonly arrived: string[] = [];
  finished = 0;
  /** What every source remarks about its own data. */
  issues: SiteContextIssue[] = [];
  /** What the next buildings lack: they arrive incomplete. */
  gaps: string[] = [];
  emptyPreview?: 'no-buildings' | 'underground-only';
  /** The credit of every loaded layer, in place of a made-up one. */
  credit: { datasetId: string; text: string } | null = null;
  private readonly downloads = new Map<Kind, Deferred<void>>();
  private readonly arrivals = new Map<Kind, Deferred<void>>();
  private readonly failures = new Map<Kind, { how: 'report' | 'throw'; message: string; always?: boolean; later?: string[] }>();

  holdDownload(kind: Kind): Deferred<void> { return this.hold(this.downloads, kind); }
  holdAfterArrival(kind: Kind): Deferred<void> { return this.hold(this.arrivals, kind); }
  fail(kind: Kind, how: 'report' | 'throw', message: string): void { this.failures.set(kind, { how, message }); }
  /** The next loads of this kind fail, one for each message. */
  failEach(kind: Kind, message: string, ...later: string[]): void { this.failures.set(kind, { how: 'report', message, later }); }
  /** Every source of this kind fails from now on. */
  failAlways(kind: Kind, message: string): void { this.failures.set(kind, { how: 'report', message, always: true }); }

  readonly addModel = async (file: File, options: FederationAddModelOptions): Promise<string | null> => {
    const source: { provider: string; layer?: Kind; requireAll?: boolean; massing?: string } = JSON.parse(await file.text());
    const kind = source.layer ?? (source.provider === 'copernicus-pilot' ? 'terrain' : 'buildings');
    this.calls.push({ kind, provider: source.provider });
    if (source.provider === 'prepared-footprints') this.massing.push(source.massing);
    if (source.requireAll) this.requireAll.push(this.calls.length);
    const id = `${kind}-${this.calls.length}`;
    try {
      await this.next(this.downloads, kind)?.promise;
      if (source.provider === 'prepared-footprints' && this.emptyPreview) {
        const reason = this.emptyPreview;
        if (options.siteContextArrival?.onEmptyFootprintPreview?.({
          kind: 'buildings', reason, totalCount: 0, unplacedCount: 0, message: reason, issues: [], attribution: [],
          ...(reason === 'underground-only' ? { undergroundCount: 3 } : {}),
        })) return null;
      }
      const failure = this.failures.get(kind);
      if (!failure?.always) this.failures.delete(kind);
      if (failure?.later?.length) this.failEach(kind, failure.later[0], ...failure.later.slice(1));
      if (failure?.how === 'throw') throw new Error(failure.message);
      if (failure) {
        options.onError?.(failure.message);
        return null;
      }
      const gaps = kind === 'buildings' ? this.gaps.splice(0) : [];
      const issues: SiteContextIssue[] = [...gaps.map(message => ({ code: 'gap', severity: 'warning' as const, message })), ...this.issues];
      if (gaps.length && options.siteContextArrival?.onIncompleteLayer?.(issues)) return null;
      arriveInScene(id, kind, options.siteContextArrival, issues,
        [{ ...this.credit ?? { datasetId: source.provider, text: `Loaded from ${source.provider}` }, licence: 'Test', termsUrl: 'https://example.com/', restrictions: [], termsVerifiedOn: null }], !gaps.length);
      this.arrived.push(id);
      await this.next(this.arrivals, kind)?.promise;
      return id;
    } finally {
      this.finished++;
    }
  };

  private hold(steps: Map<Kind, Deferred<void>>, kind: Kind): Deferred<void> {
    const step = deferred();
    steps.set(kind, step);
    return step;
  }

  private next<T>(steps: Map<Kind, T>, kind: Kind): T | undefined {
    const step = steps.get(kind);
    steps.delete(kind);
    return step;
  }
}

// ---- The panel --------------------------------------------------------------

type Key = Parameters<typeof resolve>[0];
const button = (root: HTMLElement, key: Key) =>
  [...root.querySelectorAll('button')].find(element => element.textContent?.trim() === resolve(key));
const standIn = (key: Key) => resolve('siteContext.worldwide.fallback').replace('{source}', resolve(key));
const next = (key: Key) => resolve('siteContext.worldwide.next').replace('{source}', resolve(key));
/** Chooses how far the surroundings reach, and waits for the plan. */
async function choose(root: HTMLElement, radius: number): Promise<void> {
  const option = root.querySelector(`input[type="radio"][value="${radius}"]`);
  assert.ok(option);
  click(option);
  await waitFor(() => canLoad(root), `${radius} m is planned`);
}
const canLoad = (root: HTMLElement) => button(root, 'siteContext.section.load')?.disabled === false;
const says = (root: HTMLElement, key: Key) => (root.textContent ?? '').includes(resolve(key));
const alerts = (root: HTMLElement) => [...root.querySelectorAll('[role="alert"]')].map(element => element.textContent);

/** Who is credited under Data for a layer. */
const credited = (root: HTMLElement, kind: Kind) => {
  const layer = root.querySelectorAll('fieldset > div')[kind === 'terrain' ? 0 : 1];
  const data = [...layer.querySelectorAll('details')].find(element => element.querySelector('summary')?.textContent === resolve('siteContext.card.attribution'));
  return [...data?.querySelectorAll('p') ?? []].map(line => line.textContent?.split(' · ')[0]);
};

/** The issues of each layer that has any, as listed. */
const issuesListed = (root: HTMLElement) => [...root.querySelectorAll('details')]
  .filter(element => element.querySelector('summary')?.textContent?.includes(resolve('siteContext.card.issues')))
  .map(element => [...element.querySelectorAll('p')].map(line => line.textContent));

const state = () => useViewerStore.getState();
const scene = () => [...state().models.keys()];
const contextKinds = () => [...state().siteContextModels.values()].map(record => record.kind);

function open(project: FederatedModel): { root: HTMLElement; loader: Loader } {
  useViewerStore.setState({
    models: new Map([[project.id, project]]), activeModelId: project.id, editEnabled: true, collabRole: null,
  });
  const loader = new Loader();
  const root = render(<WorldwideContextSection modelId={project.id} addModel={loader.addModel} removeModel={removeFederatedModel} />);
  return { root, loader };
}

const sitePlan = (root: HTMLElement) => [...root.querySelectorAll('label')]
  .find(label => label.textContent?.includes(resolve('siteContext.plan.load')))?.querySelector<HTMLElement>('input, [role="checkbox"]') ?? null;

async function openReady(project: FederatedModel) {
  const panel = open(project);
  await waitFor(() => canLoad(panel.root), 'the panel offers Load');
  // The site plan runs in a worker, which Node does not have; StreetscapeSources.test.tsx covers its part of the panel.
  const plan = sitePlan(panel.root);
  assert.ok(plan);
  click(plan);
  return panel;
}

/** Press Load; returns the run it started. */
function pressLoad(root: HTMLElement): AbortController {
  const load = button(root, 'siteContext.section.load');
  assert.ok(load);
  assert.equal(load.disabled, false);
  click(load);
  const run = state().siteContextAbort;
  assert.ok(run, 'a load is running');
  return run;
}

/** Press Load and wait until the run is over and the panel can be used again. */
async function loadAll(root: HTMLElement): Promise<void> {
  pressLoad(root);
  await waitFor(() => state().siteContextAbort === null && canLoad(root), 'the load ends and Load is offered again');
}

/** Let a held step go on, and wait until the loader and the run have dealt with it. */
async function letGo(step: Deferred<void>, loader: Loader, finished: number): Promise<void> {
  step.resolve();
  await waitFor(() => loader.finished === finished, 'the held load returns');
  await settle();
}

test('unload removes fetched layers for this project and keeps a separately opened layer (#10481)', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  act(() => {
    arriveInScene('separate', 'buildings');
    useViewerStore.setState({
      siteStreetscapeError: { modelId: 'project', declaration: worldwideAnchorDeclaration('project') ?? '', message: 'plan failed' },
      siteContextRunModelId: 'project',
      siteContextError: 'run failed',
      siteContextStats: { requests: 2, bytes: 100, cacheHits: 0, elapsedMs: 10 },
    });
  });
  await settle();
  const unload = button(root, 'siteContext.section.unload');
  assert.ok(unload);
  click(unload);
  assert.deepEqual(scene(), ['project', 'separate']);
  assert.deepEqual(contextKinds(), ['buildings']);
  expectSceneMatchesCategories();
  assert.equal(state().siteStreetscapeError, null);
  assert.equal(state().siteContextError, null);
  assert.equal(state().siteContextStats, null);
  assert.equal(button(root, 'siteContext.section.unload'), undefined);
  assert.ok(canLoad(root));
});

test('unload removes fetched terrain behind a dropped replacement and keeps privacy notice while terrain is loaded (#10481)', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  const select = (name: string) => {
    const label = [...root.querySelectorAll('label')].find(el => el.textContent?.trim() === name);
    assert.ok(label);
    click(label);
  };
  select('Terrain');
  select('Buildings');
  assert.equal(says(root, 'siteContext.worldwide.privacy'), true, 'aerial imagery notice stays while terrain is loaded');
  act(() => {
    useViewerStore.setState(s => ({
      models: new Map([...s.models, ['dropped-terrain', fixtureModel('dropped-terrain') as FederatedModel]]),
    }));
    state().registerSiteContextModel('dropped-terrain', {
      kind: 'terrain',
      attribution: [],
      issues: [],
      complete: true,
      origin: [0, 0, 0],
      terrainReplacement: { compatibilityKey: 'k', sourceId: 's' },
    });
    state().recordArrivedSiteContextCategory('terrain', {
      status: 'done',
      modelId: 'dropped-terrain',
      anchorModelId: undefined,
      issues: [],
      attribution: [],
    });
  });
  await settle();
  const unload = button(root, 'siteContext.section.unload');
  assert.ok(unload);
  click(unload);
  assert.deepEqual(scene(), ['project', 'dropped-terrain']);
  assert.equal(state().siteContextModels.has('dropped-terrain'), true);
  assert.equal(button(root, 'siteContext.section.unload'), undefined);
});

test('plan-only selection hides approximate building controls until buildings are requested again (#10481)', async () => {
  const { root } = open(await projectAt(TOKYO));
  await waitFor(() => canLoad(root), 'the panel offers Load');
  const select = (name: string) => {
    const label = [...root.querySelectorAll('label')].find(el => el.textContent?.trim() === name);
    assert.ok(label);
    click(label);
  };
  select('Terrain');
  select('Buildings');
  assert.equal(root.querySelector('input[value="estimated"]'), null);
  assert.equal(says(root, 'siteContext.worldwide.caveat'), false);
  assert.ok(canLoad(root));
  select('Buildings');
  assert.ok(root.querySelector('input[value="estimated"]'));
  assert.ok(says(root, 'siteContext.worldwide.caveat'));
});

test('Load brings in terrain, then buildings; loading again replaces both', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  assert.deepEqual(loader.calls.map(call => call.kind), ['terrain', 'buildings']);
  assert.deepEqual(contextKinds(), ['terrain', 'buildings']);
  assert.deepEqual(scene(), ['project', 'terrain-1', 'buildings-2']);
  assert.ok(says(root, 'siteContext.status.done'));
  expectSceneMatchesCategories();

  await loadAll(root);
  assert.deepEqual(loader.calls.map(call => call.kind), ['terrain', 'buildings', 'terrain', 'buildings']);
  assert.deepEqual(scene().sort(), ['buildings-4', 'project', 'terrain-3'], 'one layer of each kind, the new ones');
  expectSceneMatchesCategories();
});

test('the choices survive the panel being mounted again, as it is when a layer arrives', async () => {
  const project = await projectAt(TOKYO);
  const { root, loader } = await openReady(project);
  const pick = (panel: HTMLElement, value: string) => panel.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
  const terrain = (panel: HTMLElement) => panel.querySelector<HTMLElement>('fieldset input[type="checkbox"], fieldset [role="checkbox"]');
  const isOn = (box: HTMLElement | null) => box instanceof HTMLInputElement ? box.checked : box?.getAttribute('aria-checked') === 'true';
  click(pick(root, '200')!);
  await waitFor(() => canLoad(root), '200 m is planned');
  click(pick(root, 'planar')!);
  click(terrain(root)!);
  await loadAll(root);

  cleanup();
  const again = render(<WorldwideContextSection modelId={project.id} addModel={loader.addModel} removeModel={removeFederatedModel} />);
  await waitFor(() => canLoad(again), 'the panel is back');
  assert.deepEqual([pick(again, '200')?.checked, pick(again, 'planar')?.checked, isOn(terrain(again)), isOn(sitePlan(again))], [true, true, false, false]);
  pressLoad(again);
  assert.deepEqual([state().siteContextRequest?.radius, state().siteContextRequest?.categories], [200, ['buildings']]);
  assert.equal(state().swissContextChoice.radius, 200, 'the Swiss section keeps its own choice');
  await waitFor(() => state().siteContextAbort === null, 'the load ends');
});

// ---- The project changes while a source is downloading ----------------------

const CHANGES: Array<{ what: string; change: () => Promise<() => void>; left: string[] }> = [
  { what: 'closing the project', left: [], change: async () => () => removeFederatedModel('project') },
  {
    what: 'opening another project', left: ['other'],
    change: async () => {
      const other = await projectAt(PARIS, 'other');
      return () => {
        state().clearAllModels();
        useViewerStore.setState({ models: new Map([['other', other]]), activeModelId: 'other' });
      };
    },
  },
  {
    what: 'reloading the project under the same id', left: ['project'],
    change: async () => {
      const reloaded = await projectAt(TOKYO);
      return () => useViewerStore.setState(({ models }) => ({ models: new Map([...models, ['project', reloaded]]) }));
    },
  },
  { what: 'moving the project', left: ['project'], change: async () => moveProject },
];

for (const { what, change, left } of CHANGES) {
  test(`${what} during a load leaves no surroundings behind`, async () => {
    const { root, loader } = await openReady(await projectAt(TOKYO));
    const apply = await change();
    const download = loader.holdDownload('terrain');
    const run = pressLoad(root);
    await waitFor(() => loader.calls.length === 1, 'the terrain is requested');
    act(apply);
    assert.equal(run.signal.aborted, true, 'the download is told to stop');

    // The download was already under way, so its model still arrives.
    await letGo(download, loader, 1);
    assert.deepEqual(loader.arrived, ['terrain-1']);
    assert.deepEqual(scene(), left);
    assert.equal(state().siteContextModels.size, 0);
    assert.equal(state().siteContextAbort, null);
    assert.deepEqual(loader.calls.map(call => call.kind), ['terrain'], 'the buildings are not requested any more');
    expectSceneMatchesCategories();
  });
}

// ---- Cancel -----------------------------------------------------------------

test('Cancel ends the load at once, and what it was downloading never joins a later one', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  const download = loader.holdDownload('terrain');
  pressLoad(root);
  await waitFor(() => loader.calls.length === 1 && Boolean(button(root, 'siteContext.section.cancel')), 'Cancel is offered');
  assert.equal(canLoad(root), false, 'no second load can start meanwhile');

  click(button(root, 'siteContext.section.cancel')!);
  await waitFor(() => canLoad(root), 'the panel can be used again before the download ends');
  assert.equal(button(root, 'siteContext.section.cancel'), undefined);
  assert.deepEqual(scene(), ['project']);
  assert.equal(state().siteContextCategories.terrain?.status, 'idle');
  assert.deepEqual(alerts(root), [], 'cancelling is not a failure');

  await loadAll(root);
  assert.deepEqual(scene(), ['project', 'terrain-2', 'buildings-3']);

  await letGo(download, loader, 3);
  assert.ok(loader.arrived.includes('terrain-1'), 'the cancelled download did arrive');
  assert.deepEqual(scene(), ['project', 'terrain-2', 'buildings-3']);
  expectSceneMatchesCategories();
});

test('Cancel during the second layer keeps the finished first one and nothing of the second', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  const download = loader.holdDownload('buildings');
  pressLoad(root);
  await waitFor(() => loader.calls.length === 2 && Boolean(button(root, 'siteContext.section.cancel')), 'the buildings are requested');
  click(button(root, 'siteContext.section.cancel')!);

  await letGo(download, loader, 2);
  assert.deepEqual(loader.arrived, ['terrain-1', 'buildings-2']);
  assert.deepEqual(scene(), ['project', 'terrain-1']);
  assert.deepEqual([state().siteContextCategories.terrain?.status, state().siteContextCategories.buildings?.status], ['done', 'idle']);
  assert.ok(canLoad(root));
  expectSceneMatchesCategories();
});

// ---- A source that fails ----------------------------------------------------

for (const { kind, other, how } of [
  { kind: 'terrain', other: 'buildings', how: 'report' },
  { kind: 'buildings', other: 'terrain', how: 'throw' },
] as const) {
  test(`when the ${kind} cannot be loaded the panel says so, lists why, and still loads the ${other}`, async () => {
    const { root, loader } = await openReady(await projectAt(TOKYO));
    const message = `HTTP 503 from the ${kind} service`;
    loader.fail(kind, how, message);
    await loadAll(root);

    assert.deepEqual(loader.calls.map(call => call.kind), ['terrain', 'buildings']);
    assert.deepEqual(contextKinds(), [other]);
    assert.deepEqual(alerts(root), [resolve('siteContext.worldwide.loadFailed')]);
    assert.deepEqual(issuesListed(root), [[message]], 'the panel lists the issue');
    expectSceneMatchesCategories();

    await loadAll(root);
    assert.deepEqual(contextKinds().sort(), ['buildings', 'terrain']);
    assert.deepEqual(alerts(root), [], 'a later success clears the failure');
  });
}

test('when another source stands in, the panel describes the one that is loaded', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  loader.issues = [{ code: 'own', severity: 'info', message: 'Heights are estimated' }];
  loader.fail('buildings', 'report', 'HTTP 503 from the national service');
  await loadAll(root);

  assert.deepEqual(loader.calls.map(call => call.kind), ['terrain', 'buildings', 'buildings'], 'the approximate source is asked next');
  assert.ok(says(root, 'siteContext.source.buildingsWorldwide'));
  assert.ok(root.textContent?.includes(next('siteContext.source.buildingsMeasured')), 'Load asks the national service again');
  assert.match(root.textContent ?? '', /Loaded from prepared-footprints[^]*BD TOPO/, 'both are credited');
  assert.equal(root.textContent?.includes(next('siteContext.source.terrainMeasured')), false);
  assert.ok(says(root, 'siteContext.source.terrainMeasured'), 'the terrain came from the planned source');
  assert.ok(says(root, 'siteContext.worldwide.caveat'));
  assert.ok(says(root, 'siteContext.worldwide.standsIn'));
  const listed = () => issuesListed(root).at(-1);
  assert.deepEqual(listed(), ['HTTP 503 from the national service', 'Heights are estimated'], 'the cause comes before the remarks of the source');

  const download = loader.holdDownload('terrain');
  pressLoad(root);
  await waitFor(() => Boolean(button(root, 'siteContext.section.cancel')), 'Cancel is offered');
  click(button(root, 'siteContext.section.cancel')!);
  await letGo(download, loader, 4);
  assert.deepEqual(listed(), ['HTTP 503 from the national service', 'Heights are estimated'], 'a cancelled load keeps the cause');

  await loadAll(root);
  assert.ok(says(root, 'siteContext.source.buildingsMeasured'));
  assert.equal(root.textContent?.includes(next('siteContext.source.buildingsMeasured')), false);
  assert.equal(says(root, 'siteContext.worldwide.standsIn'), false, 'a later success clears the notice');
  assert.equal(says(root, 'siteContext.worldwide.caveat'), false);
});

test('a measured layer is not replaced by the approximate source while its own service is down', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  loader.issues = [{ code: 'own', severity: 'warning', message: 'One building is missing' }];
  await choose(root, 200);
  await loadAll(root);
  // A smaller area lies within the layer in the scene.
  await choose(root, 100);
  loader.fail('buildings', 'report', 'HTTP 503 from the national service');
  await loadAll(root);
  assert.deepEqual(loader.calls.map(call => call.provider), Array(4).fill('ign-france'), 'the approximate source is not asked');
  assert.deepEqual(scene().sort(), ['buildings-2', 'project', 'terrain-3']);
  assert.ok(says(root, 'siteContext.source.buildingsMeasured'));
  assert.deepEqual(alerts(root), [resolve('siteContext.worldwide.loadFailed')]);
  assert.deepEqual(issuesListed(root).at(-1), ['HTTP 503 from the national service', 'One building is missing'], 'its known gaps stay listed');
  expectSceneMatchesCategories();

  // The layer in the scene does not cover a wider area.
  await choose(root, 300);
  loader.fail('buildings', 'report', 'HTTP 503 from the national service');
  await loadAll(root);
  assert.ok(says(root, 'siteContext.worldwide.standsIn'));
  assert.equal(root.textContent?.includes(standIn('siteContext.source.buildingsWorldwide')), false, 'the source in the scene is not named a second time');
  expectSceneMatchesCategories();
});

test('a complete measured layer is not replaced by an incomplete load of the same area (#15339)', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  await choose(root, 200);
  await loadAll(root);
  loader.gaps = ['HTTP 503 on page 3', '4 buildings have no detailed geometry'];
  await loadAll(root);
  assert.deepEqual(loader.calls.map(call => call.provider), Array(4).fill('ign-france'), 'the approximate source is not asked');
  assert.deepEqual(scene().sort(), ['buildings-2', 'project', 'terrain-3']);
  assert.deepEqual(issuesListed(root).at(-1), [resolve('featureRefusal.site.completeKept'), 'HTTP 503 on page 3', '4 buildings have no detailed geometry']);
  expectSceneMatchesCategories();

  // A wider area is not covered by the layer in the scene: part of it is better than nothing.
  await choose(root, 300);
  loader.gaps = ['HTTP 503 on page 4'];
  await loadAll(root);
  assert.deepEqual(scene().sort(), ['buildings-6', 'project', 'terrain-5']);
  // An incomplete layer has nothing to protect: the next load replaces it, complete or not.
  loader.gaps = ['HTTP 503 on page 5'];
  await loadAll(root);
  assert.deepEqual(scene().sort(), ['buildings-8', 'project', 'terrain-7']);
  expectSceneMatchesCategories();
});

test('a layer is not kept for a model that moved to another place under the same georeference (#15385)', async () => {
  const project = await projectAt(PARIS);
  const { root, loader } = await openReady(project);
  await loadAll(root);
  const declared = worldwideAnchorDeclaration('project');
  // As after turning the model around a far pivot: only its geometry is somewhere else.
  const box = { min: { x: 800, y: 0, z: 0 }, max: { x: 820, y: 12, z: 20 } };
  await act(() => state().updateModel('project', {
    geometryResult: { ...project.geometryResult!, coordinateInfo: { ...COORDINATES, shiftedBounds: box, originalBounds: box } },
  }));
  await waitFor(() => canLoad(root), 'the new place is planned');
  assert.equal(worldwideAnchorDeclaration('project'), declared);
  assert.ok(root.textContent?.includes(next('siteContext.source.buildingsMeasured')), 'the panel offers the source for the new place');
  loader.gaps = ['HTTP 503 on page 3'];
  await loadAll(root);
  assert.deepEqual(scene().sort(), ['buildings-4', 'project', 'terrain-3']);
  expectSceneMatchesCategories();
});

test('moving the model in the workspace during a load ends it, and the loaded layers stay (#15385)', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  await loadAll(root);
  const download = loader.holdDownload('terrain');
  pressLoad(root);
  await waitFor(() => loader.calls.length === 3, 'the terrain is requested again');
  await act(() => {
    state().openReposition(['project']);
    state().previewModelTranslation([500, 0, 0]);
    state().applyModelTranslation();
  });
  assert.equal(state().siteContextAbort?.signal.aborted ?? true, true, 'the load has ended');
  await letGo(download, loader, 3);
  await waitFor(() => state().siteContextAbort === null, 'the load is over');
  assert.deepEqual(scene().sort(), ['buildings-2', 'project', 'terrain-1']);
  expectSceneMatchesCategories();
});

test('a smaller area next door that reaches past the loaded metres is not covered (#15385)', async () => {
  const project = await projectAt(PARIS);
  const { root, loader } = await openReady(project);
  await choose(root, 200);
  await loadAll(root);
  const loaded = getWorldwideContextPlanSnapshot('project', 200);
  // One grid cell to the north: the WGS84 boxes still nest, the requested Lambert-93 boxes no longer do.
  const box = { min: { x: 0, y: 0, z: -111 }, max: { x: 20, y: 12, z: -91 } };
  await act(() => state().updateModel('project', {
    geometryResult: { ...project.geometryResult!, coordinateInfo: { ...COORDINATES, shiftedBounds: box, originalBounds: box } },
  }));
  await choose(root, 100);
  const plan = getWorldwideContextPlanSnapshot('project', 100);
  assert.ok(loaded && plan);
  assert.ok(loaded.bounds[1] <= plan.bounds[1] && loaded.bounds[3] >= plan.bounds[3], 'the WGS84 boxes nest');
  assert.ok(plan.area.projected['EPSG:2154'][3] > loaded.area.projected['EPSG:2154'][3], 'the requested boxes do not');
  loader.gaps = ['HTTP 503 on page 3'];
  await loadAll(root);
  assert.deepEqual(scene().sort(), ['buildings-4', 'project', 'terrain-3']);
  expectSceneMatchesCategories();
});

test('a measured layer also stays when only an approximate source can be planned', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  await loadAll(root);
  const plan = getWorldwideContextPlanSnapshot('project', 100);
  const approximate = plan?.layers.find(layer => layer.kind === 'buildings')?.fallback;
  assert.ok(plan && approximate?.approximatePreview);
  await act(() => loadWorldwideContext('project', plan, 100, [approximate], 'source-heights', loader.addModel, removeFederatedModel, false));
  assert.equal(loader.calls.length, 2, 'the approximate source is not asked');
  assert.deepEqual(scene().sort(), ['buildings-2', 'project', 'terrain-1']);
  assert.match(issuesListed(root).at(-1)?.[0] ?? '', /detailed layer already loaded stays/);
});

test('before loading, the panel names the source that may stand in and the datum grid behind the position', async () => {
  const { root } = await openReady(await projectAt(PARIS));
  assert.ok(root.textContent?.includes(standIn('siteContext.source.buildingsWorldwide')));
  assert.ok(root.textContent?.includes(standIn('siteContext.source.terrainWorldwide')));
  assert.match(root.textContent ?? '', /Overture Maps Foundation/, 'with its credit under Data');
  assert.doesNotMatch(root.textContent ?? '', /Datum grid/, 'Lambert-93 needs none');
  await loadAll(root);
  assert.equal(root.textContent?.includes(standIn('siteContext.source.buildingsWorldwide')), false, 'a detailed layer that is loaded stays');
  assert.match(root.textContent ?? '', /Loaded from ign-france/);
  assert.doesNotMatch(root.textContent ?? '', /Overture Maps Foundation|BD TOPO/, 'only the loaded source is credited');

  await choose(root, 300);
  assert.ok(root.textContent?.includes(standIn('siteContext.source.buildingsWorldwide')), 'it does not cover a wider area');
  assert.ok(root.textContent?.includes(next('siteContext.source.buildingsMeasured')));
  assert.match(root.textContent ?? '', /Loaded from ign-france[^]*BD TOPO[^]*Overture Maps Foundation/, 'all three are credited under Data');
});

test('a layer keeps its credit while it is loaded again, and when that fails', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  await loadAll(root);
  const both = () => assert.deepEqual([credited(root, 'terrain'), credited(root, 'buildings')], [['Loaded from ign-france'], ['Loaded from ign-france']]);
  both();
  const download = loader.holdDownload('buildings');
  loader.fail('buildings', 'report', 'HTTP 503 from the national service');
  pressLoad(root);
  await waitFor(() => loader.calls.length === 4, 'the buildings are requested again');
  both();
  await letGo(download, loader, 4);
  await waitFor(() => canLoad(root), 'the load is over');
  assert.deepEqual(alerts(root), [resolve('siteContext.worldwide.loadFailed')]);
  both();
});

test('a loaded credit that carries its date is not repeated for the next load', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  const [planned] = credited(root, 'buildings');
  assert.match(planned ?? '', /BD TOPO/);
  loader.credit = { datasetId: 'bd-topo-buildings', text: `${planned} (updated 2026-03-02)` };
  await loadAll(root);
  await choose(root, 300);
  assert.ok(root.textContent?.includes(next('siteContext.source.buildingsMeasured')), 'the wider area is planned');
  const texts = credited(root, 'buildings');
  assert.equal(texts[0], loader.credit.text);
  assert.equal(texts.filter(text => text?.includes('BD TOPO')).length, 1);
  assert.match(texts[1] ?? '', /Overture Maps Foundation/, 'the stand-in is still credited');
});

test('approximate layers keep their credits when loading them again fails', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  loader.fail('terrain', 'report', 'HTTP 503');
  loader.fail('buildings', 'throw', 'HTTP 503');
  await loadAll(root);
  assert.equal(alerts(root).length, 2);
  assert.deepEqual([credited(root, 'terrain'), credited(root, 'buildings')], [['Loaded from copernicus-pilot'], ['Loaded from prepared-footprints']]);
});

test('a layer that stands in is credited before the planned source, also when both fail on the next load', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  loader.fail('buildings', 'report', 'HTTP 503 from the national service');
  await loadAll(root);
  const before = credited(root, 'buildings');
  assert.equal(before[0], 'Loaded from prepared-footprints');
  assert.match(before[1] ?? '', /BD TOPO/);
  loader.failAlways('buildings', 'HTTP 503');
  await loadAll(root);
  assert.equal(says(root, 'siteContext.worldwide.loadFailed'), true);
  assert.deepEqual(credited(root, 'buildings'), before);
});

test('a detailed layer around one project does not hide what may stand in for another', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  await loadAll(root);
  const other = await projectAt({ ...PARIS, east: PARIS.east + 2_000 }, 'other');
  act(() => useViewerStore.setState(({ models }) => ({ models: new Map([...models, ['other', other]]) })));
  cleanup();
  const second = render(<WorldwideContextSection modelId="other" addModel={loader.addModel} removeModel={removeFederatedModel} />);
  await waitFor(() => canLoad(second), 'the other project is planned');
  assert.ok(second.textContent?.includes(next('siteContext.source.buildingsMeasured')));
  loader.failAlways('buildings', 'HTTP 503');
  await loadAll(second);
  assert.equal(credited(second, 'buildings')[0], 'Loaded from ign-france', 'it is still in the scene');
  assert.ok(second.textContent?.includes(standIn('siteContext.source.buildingsWorldwide')));
});

test('the panel credits the datum grid that places a Dutch project', async t => {
  const loaders = configureCrsLoaders({ gridFile: async () => datumGrid(WESTERTOREN) });
  t.after(() => { configureCrsLoaders(loaders); });
  const [east, north] = WESTERTOREN.projected;
  const { root } = await openReady(await projectAt({ crs: WESTERTOREN.crs, east, north, height: 2, verticalDatum: 'NAP' }));
  assert.match(root.textContent ?? '', /Datum grid nl_nsgi_rdtrans2018\.tif[^·]*NSGI/);
});

/** A project in Amsterdam, where the detailed buildings are 3DBAG's. */
async function amsterdam(t: TestContext) {
  const loaders = configureCrsLoaders({ gridFile: async () => datumGrid(WESTERTOREN) });
  t.after(() => { configureCrsLoaders(loaders); });
  const [east, north] = WESTERTOREN.projected;
  return openReady(await projectAt({ crs: WESTERTOREN.crs, east, north, height: 2, verticalDatum: 'NAP' }));
}
const TOO_MANY = 'The 3DBAG buildings of this area cannot be loaded completely. 3DBAG reported 2001 matches.';
const buildingCalls = (loader: Loader) => loader.calls.filter(call => call.kind === 'buildings').map(call => call.provider);

test('an area the detailed buildings cannot fill gets the worldwide ones throughout, and the panel says so', async t => {
  const { root, loader } = await amsterdam(t);
  loader.fail('buildings', 'report', TOO_MANY);
  await loadAll(root);
  assert.deepEqual(buildingCalls(loader), ['3dbag-area', 'prepared-footprints']);
  assert.deepEqual(contextKinds().filter(kind => kind === 'buildings'), ['buildings'], 'one source for the whole area');
  assert.ok(says(root, 'siteContext.worldwide.standsInWholeArea'), 'the panel says that others fill the area');
  assert.equal(says(root, 'siteContext.worldwide.standsIn'), false);
  assert.ok(says(root, 'siteContext.worldwide.caveat'), 'and that their heights are not measured');
  assert.deepEqual(issuesListed(root).at(-1), [TOO_MANY]);
  expectSceneMatchesCategories();

  // Nothing failed this time, so the detailed ones fill the area.
  await loadAll(root);
  assert.deepEqual(buildingCalls(loader).slice(2), ['3dbag-area']);
  assert.equal(says(root, 'siteContext.worldwide.standsInWholeArea'), false);
  expectSceneMatchesCategories();
});

for (const { cause, message, notice } of [
  { cause: 'cannot fill the area', message: TOO_MANY, notice: 'siteContext.worldwide.standsInWholeArea' },
  { cause: 'are unavailable', message: 'HTTP 503 from the national service', notice: 'siteContext.worldwide.standsIn' },
] as const) for (const chosen of ['source-heights', 'planar'] as const) {
  test(`simpler buildings have estimated heights where the detailed ones ${cause}, also after ${chosen} was chosen elsewhere`, async t => {
    const tokyo = await openReady(await projectAt(TOKYO));
    click(tokyo.root.querySelector(`input[type="radio"][value="${chosen}"]`)!);
    await loadAll(tokyo.root);
    assert.deepEqual(tokyo.loader.massing, [chosen], 'the choice applies where it was made');
    cleanup();
    act(() => state().clearAllModels());

    const { root, loader } = await amsterdam(t);
    assert.equal(state().worldwideContextChoice.massing, chosen, 'the choice is remembered');
    assert.equal(root.querySelector(`input[type="radio"][value="${chosen}"]`), null, 'and cannot be seen here');
    loader.fail('buildings', 'report', message);
    await loadAll(root);
    assert.deepEqual(loader.massing, ['estimated']);
    assert.ok(says(root, notice), 'the panel says that others stand in');
    expectSceneMatchesCategories();
  });
}

for (const reason of ['no-buildings', 'underground-only'] as const) {
  test(`an empty worldwide preview (${reason}) still lets partial 3DBAG buildings load (#14522)`, async t => {
    const { root, loader } = await amsterdam(t);
    loader.fail('buildings', 'report', TOO_MANY);
    loader.emptyPreview = reason;
    loader.gaps = ['Some buildings are missing'];
    await loadAll(root);
    assert.deepEqual(buildingCalls(loader), ['3dbag-area', 'prepared-footprints', '3dbag-area']);
    assert.deepEqual(loader.requireAll, [2]);
    const buildings = state().siteContextCategories.buildings;
    assert.equal(buildings?.status, 'partial');
    assert.ok(buildings?.modelId);
    assert.equal(state().siteContextModels.get(buildings.modelId)?.worldwideAnchor?.hasGaps, true);
    assert.deepEqual(buildings.issues.map(issue => issue.code), ['site-context-fallback', 'gap']);
    expectSceneMatchesCategories();
  });
}

test('an empty worldwide preview stays visible if the partial 3DBAG retry fails (#14522)', async t => {
  const { root, loader } = await amsterdam(t);
  loader.failEach('buildings', TOO_MANY, 'HTTP 503 on retry');
  loader.emptyPreview = 'underground-only';
  await loadAll(root);
  assert.deepEqual(buildingCalls(loader), ['3dbag-area', 'prepared-footprints', '3dbag-area']);
  const buildings = state().siteContextCategories.buildings;
  assert.ok(buildings);
  assert.equal(buildings.status, 'idle');
  assert.equal(buildings.issues[0]?.message, `${TOO_MANY} HTTP 503 on retry`);
  assert.deepEqual(buildings.issues.map(issue => issue.code), ['site-context-load-failed', 'overture-buildings-underground-only']);
  assert.equal(buildings.issues.at(-1)?.count, 3);
  expectSceneMatchesCategories();
});

test('detailed buildings with gaps are loaded when the worldwide source fails too, and give way to it later', async t => {
  const { root, loader } = await amsterdam(t);
  loader.failEach('buildings', TOO_MANY, 'HTTP 503 from the worldwide source');
  await loadAll(root);
  assert.deepEqual(buildingCalls(loader), ['3dbag-area', 'prepared-footprints', '3dbag-area']);
  assert.deepEqual(loader.requireAll, [2], 'the last request takes what there is');
  assert.ok(says(root, 'siteContext.source.buildingsMeasured'), 'the detailed buildings are credited');
  assert.equal(says(root, 'siteContext.worldwide.standsInWholeArea'), false);
  assert.deepEqual(issuesListed(root).at(-1), [`${TOO_MANY} HTTP 503 from the worldwide source`]);
  expectSceneMatchesCategories();

  loader.fail('buildings', 'report', TOO_MANY);
  await loadAll(root);
  assert.deepEqual(buildingCalls(loader).slice(3), ['3dbag-area', 'prepared-footprints'], 'the layer with gaps does not stay');
  assert.ok(says(root, 'siteContext.worldwide.standsInWholeArea'), 'the panel says that others fill the area');
  expectSceneMatchesCategories();
});

test('the NYC terrain credit precedes loading and a failed USGS read gives way to marked worldwide ground', async () => {
  const { root, loader } = await openReady(await projectAt({
    crs: 'EPSG:32618', east: 585631, north: 4511327, height: 14, verticalDatum: 'NAVD88',
  }));
  assert.match(credited(root, 'terrain')[0] ?? '', /USGS 3DEP/);
  loader.fail('terrain', 'report', 'USGS terrain unavailable.');
  await loadAll(root);
  assert.deepEqual(loader.calls.filter(call => call.kind === 'terrain').map(call => call.provider), ['nyc-3dep', 'copernicus-pilot']);
  assert.ok(says(root, 'siteContext.worldwide.standsIn'));
  assert.deepEqual(issuesListed(root)[0], ['USGS terrain unavailable.']);
  expectSceneMatchesCategories();
});

test('Dutch terrain says beside the layer where its ground was not measured, and gives way when its service is down', async t => {
  const loaders = configureCrsLoaders({ gridFile: async () => datumGrid(WESTERTOREN) });
  t.after(() => { configureCrsLoaders(loaders); });
  const [east, north] = WESTERTOREN.projected;
  const { root, loader } = await openReady(await projectAt({ crs: WESTERTOREN.crs, east, north, height: 2, verticalDatum: 'NAP' }));
  assert.equal(credited(root, 'terrain')[0], 'Actueel Hoogtebestand Nederland (AHN4) via PDOK', 'the source is named before loading');
  assert.equal(says(root, 'siteContext.worldwide.groundInterpolated'), false, 'nothing is loaded yet');

  loader.issues = [{ code: 'ahn-ground-interpolated', severity: 'warning', message: '51 % of the ground was not measured' }];
  await loadAll(root);
  assert.equal(loader.calls[0].provider, 'pdok-ahn');
  assert.ok(says(root, 'siteContext.worldwide.groundInterpolated'), 'interpolated ground is named');
  assert.equal(says(root, 'siteContext.worldwide.groundMissing'), false, 'no ground is missing');
  assert.equal(issuesListed(root)[0][0], '51 % of the ground was not measured', 'the share is listed');

  loader.issues = [];
  await choose(root, 200);
  loader.fail('terrain', 'report', 'The Dutch terrain (AHN) was not loaded: PDOK answered with HTTP 503.');
  await loadAll(root);
  assert.deepEqual(loader.calls.filter(call => call.kind === 'terrain').map(call => call.provider), ['pdok-ahn', 'pdok-ahn', 'copernicus-pilot']);
  assert.ok(says(root, 'siteContext.worldwide.standsIn'), 'the panel says that another source stands in');
  assert.deepEqual(issuesListed(root)[0], ['The Dutch terrain (AHN) was not loaded: PDOK answered with HTTP 503.']);
  assert.equal(says(root, 'siteContext.worldwide.groundInterpolated'), false, 'the remark goes with its layer');
});

test('Austrian terrain says beside the layer that some of its ground is missing, and gives way when its service is down', async () => {
  const { root, loader } = await openReady(await projectAt({ crs: 'EPSG:25833', east: 602_012, north: 5_340_385, height: 171, verticalDatum: 'EVRF2000 Austria' }));
  assert.match(credited(root, 'terrain')[0] ?? '', /^Bundesamt für Eich- und Vermessungswesen \(BEV\)/, 'the source is named before loading');
  loader.issues = [{ code: 'bev-ground-missing', severity: 'warning', message: '59 % of this area has no ground' }];
  await loadAll(root);
  assert.equal(loader.calls[0].provider, 'bev-als');
  assert.ok(says(root, 'siteContext.worldwide.groundMissing'), 'missing ground is named');
  assert.equal(says(root, 'siteContext.worldwide.groundInterpolated'), false, 'nothing was filled in');

  loader.issues = [];
  await choose(root, 200);
  loader.fail('terrain', 'report', 'The Austrian terrain (BEV) was not loaded: The BEV answered with HTTP 503.');
  await loadAll(root);
  assert.deepEqual(loader.calls.filter(call => call.kind === 'terrain').map(call => call.provider), ['bev-als', 'bev-als', 'copernicus-pilot']);
  assert.ok(says(root, 'siteContext.worldwide.standsIn'), 'the panel says that another source stands in');
});

test('Austrian terrain for a project with Trieste heights names the conversion beside the layer', async t => {
  const loaders = configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
  t.after(() => { configureCrsLoaders(loaders); });
  const { root, loader } = await openReady(await projectAt({ crs: 'EPSG:25833', east: 602_012, north: 5_340_385, height: 171, verticalDatum: 'EPSG:5778' }));
  const note = 'Heights were converted from EVRF2000 Austria to Trieste 1875 (Adriatic), cadastre and construction (EPSG:5778) with the height grid of the BEV.';
  assert.equal(root.textContent?.includes(note), false, 'nothing is loaded yet');
  loader.issues = [{ code: 'bev-heights-converted', severity: 'info', message: 'converted, 5 cm' }];
  await loadAll(root);
  assert.equal(loader.calls[0].provider, 'bev-als-trieste');
  assert.ok(root.textContent?.includes(note), 'the conversion is named');
  assert.equal(issuesListed(root)[0][0], 'converted, 5 cm', 'its accuracy is listed');
});

test('Vienna in Trieste heights loads Vienna blocks with BEV terrain and names both the flat tops and the height shift', async t => {
  const loaders = configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
  t.after(() => { configureCrsLoaders(loaders); });
  const { root, loader } = await openReady(await projectAt({ crs: 'EPSG:25833', east: 602_012, north: 5_340_385, height: 175, verticalDatum: 'EPSG:5778' }));
  assert.ok(says(root, 'siteContext.source.buildingsBlocks'), 'planned buildings are named as blocks');
  assert.equal(says(root, 'siteContext.worldwide.heightsRaised'), false, 'nothing is loaded yet');
  loader.issues = [
    { code: 'vienna-blocks', severity: 'info', message: 'Flat tops at the eaves.' },
    { code: 'vienna-heights-converted', severity: 'info', message: 'plus 156.68 m' },
  ];
  await loadAll(root);
  assert.equal(loader.calls.find(call => call.kind === 'terrain')?.provider, 'bev-als-trieste');
  assert.equal(loader.calls.find(call => call.kind === 'buildings')?.provider, 'vienna-blocks-trieste');
  assert.ok(says(root, 'siteContext.worldwide.blocksOnly'));
  assert.ok(says(root, 'siteContext.worldwide.heightsRaised'));
});

test('an Austrian project without a height system can declare each Austrian one by a name of its own', async () => {
  const project = await projectAt({ crs: 'EPSG:3416', east: 625_810, north: 483_168, height: 171 });
  useViewerStore.setState({ models: new Map([[project.id, project]]), activeModelId: project.id, editEnabled: true, collabRole: null });
  const declared: string[] = [];
  const root = render(<WorldwideContextSection modelId={project.id} addModel={new Loader().addModel} removeModel={removeFederatedModel} onConfirmVerticalDatum={crs => declared.push(crs)} />);
  await waitFor(() => canLoad(root), 'the panel offers Load');
  const offers = [...root.querySelectorAll('button')].filter(element => element.textContent?.startsWith('Declare '));
  assert.deepEqual(offers.slice(0, 3).map(offer => offer.textContent), [
    'Declare Trieste 1875 (Adriatic), cadastre and construction (EPSG:5778)', 'Declare Wiener Null, City of Vienna (EPSG:8881)', 'Declare EVRF2000 Austria, geodesy (EPSG:9274)',
  ]);
  offers.forEach(offer => click(offer));
  assert.deepEqual(declared, ['EPSG:5778', 'EPSG:8881', 'EPSG:9274', 'EPSG:3855']);
});

test('English terrain at 500 m gives way when it cannot be read, and says beside the layer that it has a height every 2 m', async t => {
  registerLocale('de', de);
  const loaders = configureCrsLoaders({ gridFile: async () => datumGrid(LONDON) });
  t.after(() => { configureCrsLoaders(loaders); setLocale('en'); });
  const [east, north] = LONDON.projected;
  const { root, loader } = await openReady(await projectAt({ crs: LONDON.crs, east, north, height: 5, verticalDatum: 'ODN' }));
  await choose(root, 500);
  loader.fail('terrain', 'report', 'TQ37nw_DTM_1m: DTM tile has no 2 m overview');
  await loadAll(root);
  const asked = () => loader.calls.filter(call => call.kind === 'terrain').map(call => call.provider);
  assert.deepEqual(asked(), ['england-cog', 'copernicus-pilot']);
  assert.ok(says(root, 'siteContext.worldwide.standsIn'), 'the panel says that another source stands in');
  assert.deepEqual(issuesListed(root)[0], ['TQ37nw_DTM_1m: DTM tile has no 2 m overview']);

  const coarse = 'For an area this large the terrain has a height every 2 m, averaged from the 1 m survey. Where building heights are measured, that is done at 1 m.';
  const beside = () => [...root.querySelectorAll('p')].filter(line => !line.closest('details')).map(line => line.textContent);
  assert.equal(beside().includes(coarse), false, 'the worldwide terrain has no such remark');
  loader.issues = [{ code: 'england-terrain-2m', severity: 'info', message: coarse }];
  await loadAll(root);
  assert.deepEqual(asked().slice(2), ['england-cog']);
  assert.ok(beside().includes(coarse), 'the spacing is named beside the layer');
  act(() => setLocale('de'));
  assert.ok(beside().some(line => line?.startsWith('Bei einer so großen Fläche hat das Gelände alle 2 m einen Höhenwert')), 'also in German');
});

test('the panel says beside the buildings how many heights were measured and estimated, and why none was measured', async () => {
  registerLocale('de', de);
  const measured = { code: 'building-heights-measured', severity: 'info' as const, message: 'Building heights measured by lidar (Environment Agency): 96. Estimated, for lack of a usable measurement: 4.' };
  const failed = { code: 'building-heights-not-measured', severity: 'warning' as const, message: 'No building height could be measured by lidar, so missing heights are estimated: TQ37nw_FZ_DSM_1m: HTTP 503' };
  const { root, loader } = await openReady(await projectAt(TOKYO));
  const beside = (code: string) => root.querySelector(`fieldset > div:nth-of-type(2) > p[data-testid="${code}"]`)?.textContent;
  loader.issues = [measured, failed];
  await loadAll(root);
  assert.equal(beside(measured.code), measured.message);
  assert.equal(beside(failed.code), failed.message);
  try {
    act(() => setLocale('de'));
    assert.equal(beside(measured.code), 'Gebäudehöhen per Lidar gemessen (Environment Agency): 96. Geschätzt, weil keine brauchbare Messung vorliegt: 4.');
  } finally {
    act(() => setLocale('en'));
  }
});

test('a long list of issues is cut after ten, says how many are left, and shows them when asked', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  const messages = Array.from({ length: 13 }, (_, i) => `Issue ${i}`);
  act(() => useViewerStore.setState(({ siteContextCategories }) => {
    const { terrain } = siteContextCategories;
    assert.ok(terrain);
    const issues = [...messages, messages[0]].map(message => ({ code: 'test', severity: 'warning' as const, message }));
    return { siteContextCategories: { ...siteContextCategories, terrain: { ...terrain, issues } } };
  }));
  const list = [...root.querySelectorAll('details')].find(element => element.textContent?.includes('Issue 0'));
  assert.deepEqual([...list?.querySelectorAll('p') ?? []].map(element => element.textContent),
    [...messages.slice(0, 10), resolve('siteContext.card.issuesMore').replace('{count}', '3')]);
  const more = list?.querySelector('button');
  assert.ok(more);
  click(more);
  assert.deepEqual([...list?.querySelectorAll('p') ?? []].map(element => element.textContent), messages);
});

test('remarks of the sources are listed in the language of the user, unknown ones in their own words', async () => {
  registerLocale('de', de);
  setLocale('de');
  try {
    const { root, loader } = await openReady(await projectAt(TOKYO));
    loader.issues = [
      { code: 'footprint-preview-unplaced', severity: 'warning', message: '119 footprints lacked a usable ground sample or height and were omitted from the 3D preview.' },
      { code: 'new-code', severity: 'warning', message: 'Something new.' },
    ];
    await loadAll(root);
    assert.deepEqual(issuesListed(root)[1],
      ['119 Grundrisse haben keine brauchbare Gelände- oder Gebäudehöhe und fehlen in der 3D-Ansicht.', 'Something new.']);
  } finally {
    setLocale('en');
  }
});

test('surroundings that have to end at 180° longitude are marked as incomplete', async () => {
  // Taveuni, Fiji: 50 m west of the meridian.
  const { root, loader } = await openReady(await projectAt({ crs: 'EPSG:32760', east: 819_736, north: 8_140_149, height: 30 }));
  loader.issues = [{ code: 'own', severity: 'info', message: 'Heights are estimated' }];
  await loadAll(root);
  const issues = issuesListed(root);
  assert.equal(issues.length, 2);
  for (const listed of issues) {
    assert.match(listed[0] ?? '', /end at 180° longitude.*may be missing/);
    assert.equal(listed[1], 'Heights are estimated');
  }
  assert.deepEqual(Object.values(state().siteContextCategories).map(category => category?.status), ['partial', 'partial']);
  assert.deepEqual([...state().siteContextModels.values()].map(model => model.complete), [false, false]);
});

// ---- The project is moved ---------------------------------------------------

test('moving the project after a load takes the surroundings away, and they can be loaded again', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  assert.equal(state().siteContextModels.size, 2);

  act(() => useViewerStore.setState({ georefMutations: new Map([['another-model', { mapConversion: { eastings: 1 } }]]) }));
  await settle();
  assert.equal(state().siteContextModels.size, 2, 'an edit to another model changes nothing');

  act(moveProject);
  await waitFor(() => state().siteContextModels.size === 0, 'the surroundings of the old position are removed');
  assert.deepEqual(scene(), ['project']);
  expectSceneMatchesCategories();

  // Panels are shown the edit a moment after the store has it; until then Load belongs to the old position.
  await settle();
  await waitFor(() => canLoad(root), 'the new position is planned');
  await loadAll(root);
  assert.deepEqual(scene(), ['project', 'terrain-3', 'buildings-4']);
});

test('moving the project just after a layer appears, while its load is still finishing, removes that layer', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  const finishing = loader.holdAfterArrival('terrain');
  pressLoad(root);
  await waitFor(() => state().siteContextModels.has('terrain-1'), 'the terrain is in the scene');

  act(moveProject);
  await waitFor(() => !state().models.has('terrain-1'), 'it is removed without waiting for its load to finish');

  await letGo(finishing, loader, 1);
  assert.deepEqual(scene(), ['project']);
  assert.equal(state().siteContextModels.size, 0);
  assert.equal(state().siteContextAbort, null);
  assert.deepEqual(loader.calls.map(call => call.kind), ['terrain'], 'the buildings of the old position are not requested');
  await waitFor(() => canLoad(root), 'the new position can be loaded');
});

// ---- What the panel says before anything is loaded --------------------------

test('approximate layers carry their caveat before anything is loaded', async () => {
  const { root, loader } = await openReady(await projectAt(TOKYO));
  assert.ok(says(root, 'siteContext.worldwide.caveat'));
  assert.ok(says(root, 'siteContext.source.terrainWorldwide'));
  assert.ok(says(root, 'siteContext.source.buildingsWorldwide'));
  assert.match(root.textContent ?? '', /© Mapterhorn/, 'the browser asks its tiles');
  assert.equal(loader.calls.length, 0);
});

// Before any test that cuts a pad: the context engine is loaded once per process, and then no file can be missing.
test('#14702 the context engine is missing from the site: the pad says so each time, nothing reloads, all layers stay', async (t) => {
  const reload = t.mock.method(window.location, 'reload', () => {});
  // The tab's own version is the live one, as on the site that lacked the file.
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', '/assets/main-aaaa.js');
  const viewer = document.createElement('meta');
  viewer.setAttribute('name', 'ifclite-viewer');
  document.head.append(viewer, entry);
  t.after(() => { viewer.remove(); entry.remove(); });
  t.mock.method(globalThis, 'fetch', async () => new Response(document.head.innerHTML));
  // Node reads the engine from disk where a browser fetches it. This is what the engine says for a 404,
  // and Vite, which wraps its lazy import and start together, announces it before the caller hears of it.
  const readFile = fs.promises.readFile;
  t.mock.method(fs.promises, 'readFile', (async (path: Parameters<typeof readFile>[0], ...rest: unknown[]) => {
    if (String(path).endsWith('ifc_lite_context_bg.wasm')) {
      const missing = new Error("failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/ifc_lite_context_bg-DGIhe_QG.wasm'");
      window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: missing }));
      throw missing;
    }
    return Reflect.apply(readFile, fs.promises, [path, ...rest]);
  }) as typeof readFile);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  installWasmVersionSkewRecovery();
  installChunkVersionSkewRecovery();

  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  const terrain = [...state().siteContextModels].find(([, record]) => record.kind === 'terrain')?.[0];
  assert.ok(terrain);
  const ground = () => ({
    meshes: [{
      expressId: 1, color: [1, 1, 1, 1] as [number, number, number, number], indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      positions: new Float32Array([-50, 3, -50, 50, 3, -50, 50, 3, 50, -50, 3, 50]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    }],
    totalVertices: 4, totalTriangles: 2, coordinateInfo: COORDINATES,
  });
  state().updateModel(terrain, { name: 'Valley.glb', geometryResult: ground() });
  const before = scene();
  for (const click_ of ['first', 'second']) {
    await waitFor(() => button(root, 'siteContext.worldwide.cutPad')?.disabled === false, 'the pad can be cut');
    click(button(root, 'siteContext.worldwide.cutPad')!);
    await waitFor(() => alerts(root).includes(resolve('viewerShell.missingFile.message')), `the ${click_} click is answered`);
    await settle();
    assert.equal(reload.mock.callCount(), 0);
    assert.deepEqual(alerts(root), [resolve('viewerShell.missingFile.message')], 'no advice about the radius (#14742)');
    assert.equal(root.textContent?.includes('failed to fetch Wasm'), false, 'no raw engine text');
    assert.deepEqual(scene(), before);
  }

  // With several terrains the message stays the same, and the ones without the pad are named (#14746).
  act(() => useViewerStore.setState(s => ({
    models: new Map([...s.models, ['second', { ...fixtureModel('second'), name: 'Hill.glb', geometryResult: ground() }]]),
    siteContextModels: new Map([...s.siteContextModels, ['second', s.siteContextModels.get(terrain)!]]),
  })));
  click(button(root, 'siteContext.worldwide.cutPad')!);
  await waitFor(() => button(root, 'siteContext.worldwide.cutPad')?.disabled === false && issuesListed(root).length > 0, 'the cut is over');
  await settle();
  assert.deepEqual(alerts(root), [resolve('viewerShell.missingFile.message')]);
  assert.match(issuesListed(root).join(), /Valley\.glb.*Hill\.glb/s);
  assert.equal(root.textContent?.includes('failed to fetch Wasm'), false, 'no raw engine text');
  assert.equal(reload.mock.callCount(), 0);
});

test('the panel says when the pad was not cut into every terrain, and names the ones left out (#14746)', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  const first = state().siteContextCategories.terrain!.modelId!;
  act(() => useViewerStore.setState(s => ({
    models: new Map([...s.models, ['second', fixtureModel('second')]]),
    siteContextModels: new Map([...s.siteContextModels, ['second', s.siteContextModels.get(first)!]]),
  })));
  /** Ground around the 20 x 20 m project; vertices merged from several objects cannot be cut. */
  const show = (id: string, name: string, cuttable: boolean) => act(() => state().updateModel(id, {
    name,
    geometryResult: { totalVertices: 4, totalTriangles: 2, coordinateInfo: COORDINATES, meshes: [{
      expressId: 1, positions: new Float32Array([-40, 0, -40, -40, 0, 40, 40, 0, 40, 40, 0, -40]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 1, 1, 1], ...(cuttable ? {} : { entityIds: new Uint32Array(4) }),
    }] },
  }));
  const cutPad = async () => {
    click(button(root, 'siteContext.worldwide.cutPad')!);
    await waitFor(() => button(root, 'siteContext.worldwide.cutPad')?.disabled === false, 'the cut is over');
  };
  const leftOut = (terrains: string) => [resolve('siteContext.worldwide.cutPadIncomplete').replace('{terrains}', terrains)];

  show(first, 'Valley.glb', true);
  show('second', 'Hill.glb', false);
  await cutPad();
  assert.deepEqual(alerts(root), leftOut('Hill.glb'));
  assert.match(issuesListed(root).join(), /Hill\.glb: \S/, 'the reason is listed below, with the name');
  assert.ok(state().models.get(first)!.geometryResult!.meshes[0]!.indices.length > 6, 'the other terrain is cut');

  show(first, 'Valley.glb', false);
  await cutPad();
  assert.deepEqual(alerts(root), leftOut('Valley.glb, Hill.glb'));

  // The same name twice: numbered in the order of the model list.
  show(first, 'Hill.glb', true);
  await cutPad();
  assert.deepEqual(alerts(root), leftOut('Hill.glb (2)'));
  // Another model is really called that: its name is not given to the terrain.
  const { name } = state().models.get('project')!;
  act(() => state().updateModel('project', { name: 'Hill.glb (2)' }));
  assert.deepEqual(alerts(root), leftOut('Hill.glb (3)'));
  act(() => state().updateModel('project', { name }));

  // The message follows the model list, and goes with the terrain it is about.
  act(() => state().updateModel('second', { name: 'Ridge.glb' }));
  assert.deepEqual(alerts(root), leftOut('Ridge.glb'));
  assert.match(issuesListed(root).join(), /Ridge\.glb: \S/);
  const second = { model: state().models.get('second')!, info: state().siteContextModels.get('second')! };
  act(() => state().removeModel('second'));
  assert.deepEqual(alerts(root), []);
  act(() => useViewerStore.setState(s => ({
    models: new Map([...s.models, ['second', second.model]]), siteContextModels: new Map([...s.siteContextModels, ['second', second.info]]),
  })));

  // Another radius is another plan. The message does not return with the old one either.
  show(first, 'Valley.glb', true);
  await cutPad();
  assert.equal(alerts(root).length, 1);
  const { radius } = state().worldwideContextChoice;
  for (const other of [radius === 200 ? 300 : 200, radius] as const) {
    act(() => state().setWorldwideContextChoice({ radius: other }));
    await waitFor(() => canLoad(root), 'the plan is there');
    assert.deepEqual(alerts(root), []);
  }
  await cutPad();
  assert.equal(alerts(root).length, 1);
  act(() => useViewerStore.setState({ siteContextAbort: new AbortController() }));
  act(() => useViewerStore.setState({ siteContextAbort: null }));
  assert.deepEqual(alerts(root), [], 'loading again clears it');

  show(first, 'Hill.glb', true);
  show('second', 'Hill.glb', true);
  await cutPad();
  assert.deepEqual(alerts(root), [], 'a complete cut clears the message');

  // The only terrain changes while it is being cut: it is left alone, and there is nothing to say.
  act(() => state().removeModel('second'));
  show(first, 'Valley.glb', true);
  click(button(root, 'siteContext.worldwide.cutPad')!);
  show(first, 'Valley.glb', true);
  await waitFor(() => button(root, 'siteContext.worldwide.cutPad')?.disabled === false, 'the cut is over');
  assert.equal(state().models.get(first)!.geometryResult!.meshes[0]!.indices.length, 6);
  assert.deepEqual(alerts(root), []);
});

test('measured layers carry no such caveat, and come from the national source', async () => {
  const { root, loader } = await openReady(await projectAt(PARIS));
  assert.equal(says(root, 'siteContext.worldwide.caveat'), false);
  assert.ok(says(root, 'siteContext.source.terrainMeasured'));
  assert.ok(says(root, 'siteContext.source.buildingsMeasured'));

  await loadAll(root);
  assert.deepEqual(loader.calls, [{ kind: 'terrain', provider: 'ign-france' }, { kind: 'buildings', provider: 'ign-france' }]);
});

for (const [datasetId, official, worldwide, other] of [
  ['gsi-dem10b', 'siteContext.source.terrainOfficial', 'siteContext.source.terrainWorldwide', 'siteContext.source.buildingsWorldwide'],
  ['5zhs-2jue', 'siteContext.source.buildingsOfficial', 'siteContext.source.buildingsWorldwide', 'siteContext.source.terrainWorldwide'],
] as const) {
  test(`only the layer that ${datasetId} supplies is labelled official, and only once loaded`, async () => {
    const { root, loader } = await openReady(await projectAt(BERLIN));
    await choose(root, 500);
    assert.ok(says(root, worldwide), 'the plan names the worldwide source');
    assert.equal(says(root, official), false);
    loader.credit = { datasetId, text: 'Official source' };
    await loadAll(root);
    assert.ok(says(root, official));
    assert.equal(says(root, worldwide), false);
    assert.ok(says(root, other), 'the other layer keeps its label');
  });
}

test('beyond the reach of the detailed sources the panel names the radius that brings them', async () => {
  const { root, loader } = await openReady(await projectAt(BERLIN));
  const lines = () => (['terrain', 'buildings'] as const).map(kind => root.querySelector(`[data-testid="worldwide-detailed-within-${kind}"]`)?.textContent);
  await choose(root, 500);
  assert.ok(says(root, 'siteContext.source.terrainWorldwide'), 'the worldwide terrain stands in');
  assert.deepEqual(lines(), [
    'Detailed terrain model of this region: available up to a radius of 300 m.',
    'Detailed buildings of this region: available up to a radius of 300 m.',
  ]);
  await loadAll(root);
  assert.equal(lines().filter(Boolean).length, 2, 'it stays useful once the worldwide layers are loaded');

  await choose(root, 300);
  assert.deepEqual(lines(), [undefined, undefined]);
  await loadAll(root);
  assert.deepEqual(loader.calls.slice(-2).map(call => call.provider), ['berlin-dgm1', 'berlin-lod2'], 'the named radius does bring them');
});

test('the same place without a height system falls back to the approximate layers and their caveat', async () => {
  const { root } = await openReady(await projectAt({ ...PARIS, verticalDatum: undefined }));
  assert.ok(says(root, 'siteContext.worldwide.caveat'));
  assert.ok(says(root, 'siteContext.worldwide.heightRequired'));
  assert.match(root.textContent ?? '', /vertical datum under Site → Location/, 'the hint names the place where it is set');
});

test('a position that cannot be worked out is explained, and Try again picks it up once it can', async t => {
  // A code the bundled list does not have, so its definition is looked up online.
  let definition: string | null = null;
  const loaders = configureCrsLoaders({ epsgDefinition: async () => definition });
  t.after(() => { configureCrsLoaders(loaders); });
  const { root } = open(await projectAt({ crs: 'EPSG:99999', east: 583_960, north: 4_507_380, height: 5 }));
  const failed = () => alerts(root).includes(resolve('siteContext.worldwide.locationFailed'));
  const tryAgain = () => {
    const retry = button(root, 'siteContext.worldwide.retry');
    assert.ok(retry);
    click(retry);
    assert.equal(failed(), false, 'the panel is planning again');
  };

  await waitFor(failed, 'the failure is shown');
  assert.equal(button(root, 'siteContext.section.load'), undefined, 'there is nothing to load yet');

  tryAgain();
  await waitFor(failed, 'still offline: the failure is shown again');

  definition = '+proj=utm +zone=18 +datum=WGS84 +units=m +no_defs';
  tryAgain();
  await waitFor(() => canLoad(root), 'the position is known now');
  // #16114: EPSG:99999 has no independent offline control even though the fetched definition says +datum=WGS84.
  const warning = resolve('properties.locationMap.unknownDatumError');
  await waitFor(() => alerts(root).includes(warning), 'the offline verification warning is shown');
  assert.equal(failed(), false, 'the successful retry clears the location failure');
  assert.deepEqual(alerts(root), [warning]);
  await loadAll(root);
  assert.deepEqual(contextKinds(), ['terrain', 'buildings']);
});

test('a refused EPSG:2000 model displays only the plain refusal without retry when planning fails (#16114)', async () => {
  const { root } = open(await projectAt({ crs: 'EPSG:2000', east: 450_000, north: 2_015_000, height: 10 }));
  const refusal = resolve('properties.locationMap.unsupportedCoordinateSystem');
  await waitFor(
    () => alerts(root).includes(refusal),
    'the plain refusal notice appears',
  );
  assert.deepEqual(alerts(root), [refusal]);
  assert.equal(root.querySelector('[role="alert"]')?.classList.contains('px-3'), false, 'Layers tab refusal notice aligns flush left');
  assert.equal(button(root, 'siteContext.worldwide.retry'), undefined);
  assert.equal(getWorldwideContextPlanSnapshot('project', state().worldwideContextChoice.radius), null);
  assert.equal(button(root, 'siteContext.section.load'), undefined);
});

test('a building pad that cannot be cut is explained in plain words, and a later cut clears the message (#14742)', async () => {
  const { root } = await openReady(await projectAt(TOKYO));
  await loadAll(root);
  const terrain = state().siteContextCategories.terrain!.modelId!;
  // Ground around the 20 x 20 m project; vertices merged from several objects cannot be cut.
  const ground = { expressId: 1, positions: new Float32Array([-40, 0, -40, -40, 0, 40, 40, 0, 40, 40, 0, -40]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    color: [1, 1, 1, 1] as [number, number, number, number] };
  const show = (mesh: typeof ground & { entityIds?: Uint32Array }) => act(() => state().updateModel(terrain, {
    geometryResult: { meshes: [mesh], totalVertices: 4, totalTriangles: 2, coordinateInfo: COORDINATES },
  }));
  const cut = async () => {
    const pad = button(root, 'siteContext.worldwide.cutPad');
    assert.ok(pad);
    click(pad);
    await waitFor(() => button(root, 'siteContext.worldwide.cutPad')?.disabled === false, 'the cut is over');
  };

  show({ ...ground, entityIds: new Uint32Array(4) });
  await cut();
  assert.deepEqual(alerts(root), [resolve('siteContext.worldwide.cutPadFailed')]);

  show(ground);
  await cut();
  assert.deepEqual(alerts(root), []);
  assert.ok(state().models.get(terrain)!.geometryResult!.meshes[0]!.indices.length > 6, 'the pad is cut');
});
