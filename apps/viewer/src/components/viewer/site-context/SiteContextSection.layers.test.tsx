/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import proj4 from 'proj4';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { loadEpsgIndexByCode } from '@ifc-lite/data';
import { IfcParser, extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { resolve } from '@/i18n/registry';
import { resetFeaturesForTest } from '@/lib/features';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { pendingGeorefSectionFocus } from '@/lib/site-context/georef-section-focus';
import { getSiteWorkspaceRequest } from '@/lib/site-workspace/navigation';
import { commitPlacements, placementFor } from '@/lib/model-placement/state';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import { watchWorldwideContextPlacement, worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { useViewerStore, type FederatedModel } from '@/store';
import { captureSiteContextAnchorInputs, resolveSiteContextAnchor, siteContextAnchorInputsCurrent } from '@/lib/site-context/site-context-anchor';
import { SiteContextSection, useSiteContextAnchor } from './SiteContextSection';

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

function georeferencedModel(
  id: string,
  crs: string,
  eastings: number,
  northings: number,
  orthogonalHeight: number,
  verticalDatum?: string,
  wellKnownText?: string,
): FederatedModel {
  const base = fixtureModel(id);
  return {
    ...base,
    ifcDataStore: null,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORD_INFO },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo: COORD_INFO,
      lengthUnitScale: 1,
      projectedCRS: { id: 3, name: crs, mapUnitScale: 1, verticalDatum, wellKnownText },
      mapConversion: {
        id: 1,
        sourceCRS: 2,
        targetCRS: 3,
        eastings,
        northings,
        orthogonalHeight,
        xAxisAbscissa: 1,
        xAxisOrdinate: 0,
        scale: 1,
      },
    }),
  };
}

async function editableBuilding() {
  const step = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('site.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    "#1=IFCPROJECT('0proj00000000000000000',$,'Project',$,$,$,$,$,$);",
    "#25=IFCBUILDING('0bldg00000000000000000',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);",
    "#40=IFCRELAGGREGATES('0relagg100000000000000',$,$,$,#1,(#25));",
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  const model = georeferencedModel('building', 'EPSG:2056', 2_600_000, 1_200_000, 500, 'LN02');
  model.ifcDataStore = store;
  const view = new MutablePropertyView(store.properties, model.id);
  useViewerStore.setState({
    models: new Map([[model.id, model]]), activeModelId: model.id, editEnabled: true,
    mutationViews: new Map([[model.id, view]]),
  });
  return { store, view, model };
}

async function pendingFootprint() {
  const building = await editableBuilding();
  const { model, store } = building;
  let reads = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  setOpfsAnalysisBacking(store, {
    flatEvidence: [],
    async readMeshes() { reads++; await ready; return []; },
  });
  function Probe() {
    const anchor = useSiteContextAnchor(model.id);
    return <output>{anchor?.ok ? anchor.subject?.egid ?? 'located' : 'pending'}</output>;
  }
  const root = render(<Probe />);
  await waitFor(() => reads === 1, 'the building footprint is being read');
  return { ...building, root, release, reads: () => reads, inputs: captureSiteContextAnchorInputs(model.id) };
}

test('#15360 twenty unrelated edits keep one pending lookup and its answer', async () => {
  const { view, inputs, root, release, reads } = await pendingFootprint();
  for (let i = 0; i < 20; i++) {
    act(() => { view.setProperty(1, 'Pset_ProjectCommon', 'Note', String(i)); });
    assert.ok(siteContextAnchorInputsCurrent(inputs), `edit ${i} kept the original request current`);
  }
  release();
  await settle();
  assert.equal(root.textContent, 'located');
  act(() => { view.setProperty(25, 'Pset_BuildingCommon', 'Name', 'New name'); });
  assert.equal(root.textContent, 'located', 'the panel stays mounted');
  await settle();
  assert.equal(reads(), 1);
});

test('#15360 an EGID replaces a pending footprint, undo restores it, and deleting the building removes the ID', async () => {
  const { model, view, root, release, inputs, reads } = await pendingFootprint();
  const state = useViewerStore.getState;
  act(() => { assert.ok(state().setProperty(model.id, 25, 'Pset_BuildingCommon', 'EGID', '190012345')); });
  assert.equal(siteContextAnchorInputsCurrent(inputs), false);
  await settle();
  assert.equal(root.textContent, '190012345', 'the new lookup does not wait for stored geometry');
  release();
  await settle();
  assert.equal(root.textContent, '190012345', 'the old answer cannot replace the EGID');
  act(() => { state().undo(model.id); });
  await settle();
  assert.equal(root.textContent, 'located');
  assert.equal(reads(), 2);
  act(() => { state().redo(model.id); });
  await settle();
  assert.equal(root.textContent, '190012345');
  act(() => { view.deleteEntity(25); });
  await settle();
  assert.equal(root.textContent, 'located');
  assert.equal(reads(), 3);
  act(() => {
    view.restoreNewEntity({ expressId: 81, type: 'IfcBuilding', attributes: ['0bldg00000000000000001', null, 'Building B'] });
    view.setProperty(81, 'Pset_BuildingCommon', 'EGID', '390011111');
  });
  await settle();
  assert.equal(root.textContent, '390011111', 'an added building can supply the new EGID');
});

test('#15360 a model move invalidates the pending site lookup', async () => {
  const { model, inputs, root, release } = await pendingFootprint();
  const previous = resolveSiteContextAnchor(model.id);
  act(() => {
    useViewerStore.setState(({ modelPlacement }) => {
      const before = placementFor(modelPlacement, model.id);
      const after = { ...before, translation: [5, 0, 0] as const };
      return { modelPlacement: commitPlacements(modelPlacement, new Map([[model.id, before]]), new Map([[model.id, after]])) };
    });
  });
  assert.equal(siteContextAnchorInputsCurrent(inputs), false);
  release();
  assert.deepEqual(await previous, { ok: false, reason: 'stale' });
  await settle();
  assert.equal(root.textContent, 'located', 'the new placement gets its own answer');
});

test('#15360 the site panel refreshes its anchor after a property-only edit', async () => {
  const { view, model } = await editableBuilding();
  view.setProperty(25, 'Pset_BuildingCommon', 'EGID', '190012345');
  function Probe() {
    const anchor = useSiteContextAnchor(model.id);
    return <output>{anchor?.ok && anchor.subject?.egid}</output>;
  }
  const root = render(<Probe />);
  await settle();
  assert.equal(root.textContent, '190012345');
  act(() => { view.setProperty(25, 'Pset_BuildingCommon', 'EGID', '290099999'); });
  await settle();
  assert.equal(root.textContent, '290099999');
});

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
}

test('SiteContextSection shows regional coverage before placement', async () => {
  const unplaced = fixtureModel('unplaced');
  useViewerStore.setState({ models: new Map([[unplaced.id, unplaced]]) });

  const root = render(<SiteContextSection modelId={unplaced.id} editable />);
  await settle();

  const refusal = root.querySelector('[data-testid="site-context-refusal"]');
  assert.ok(refusal, 'the refusal is shown');
  assert.equal(refusal.getAttribute('data-reason'), 'not-georeferenced');

  const coverage = root.querySelector('[data-testid="regional-coverage-summary"]');
  assert.ok(coverage, 'regional coverage must be visible before placement');
  assert.ok(coverage.hasAttribute('open'), 'the coverage list is open');
  assert.ok(coverage.querySelector('[data-region="netherlands"]'), 'netherlands is listed');
  assert.ok(coverage.querySelector('[data-region="england"]'), 'england is listed');
  assert.ok(coverage.querySelector('[data-region="france"]'), 'france is listed');
  assert.ok(coverage.querySelector('[data-region="austria"]'), 'austria is listed');
  assert.ok(coverage.querySelector('[data-region="switzerland"]'), 'switzerland is listed');
  assert.ok(coverage.querySelector('[data-region="global"]'), 'global is listed');
  await loadEpsgIndexByCode();
  await settle();
  const text = coverage.textContent ?? '';
  assert.ok(text.includes('EPSG:28992 / NAP height (EPSG:5709)'), 'shows EPSG:28992 / EPSG:5709');
  assert.ok(text.includes('EPSG:27700 / ODN height (EPSG:5701)'), 'shows EPSG:27700 / EPSG:5701');
  assert.ok(text.includes('EPSG:2154 / NGF-IGN69 height (EPSG:5720)'), 'shows EPSG:2154 / EPSG:5720');
  const vienna = coverage.querySelector('[data-region="vienna"]')?.textContent ?? '';
  assert.ok(vienna.includes('EPSG:31256 / Wiener Null, City of Vienna (EPSG:8881) / Trieste 1875 (Adriatic), cadastre and construction (EPSG:5778)'), vienna);
  assert.ok(vienna.includes('Terrain · Buildings'), vienna);
  assert.equal(coverage.querySelector('[data-region="montreal"]'), null, 'degraded Montréal datasets stay unlisted until a transport is configured');
});

test('SiteContextSection does not call a model that is only streamed, or still loading, not georeferenced', async () => {
  const { ifcDataStore: _unread, ...model } = fixtureModel('unplaced');
  for (const [state, reason] of [[{ isUnboundedStreaming: true }, 'streaming'], [{ loadState: 'streaming-geometry' }, 'loading']] as const) {
    useViewerStore.setState({ models: new Map([[model.id, { ...model, ...state } as unknown as FederatedModel]]) });
    const root = render(<SiteContextSection modelId={model.id} editable />);
    await settle();
    assert.equal(root.querySelector('[data-testid="site-context-waiting"]')?.getAttribute('data-reason'), reason);
    assert.equal(root.querySelector('[data-testid="site-context-refusal"]') === null, true, 'the position is not refused');
  }
});

test('SiteContextSection offers another try when the position cannot be worked out, and goes on from there', async (t) => {
  // A code the bundled list does not have, so its definition is looked up online.
  let definition: string | null = null;
  const loaders = configureCrsLoaders({ epsgDefinition: async () => definition });
  t.after(() => { configureCrsLoaders(loaders); });
  const model = georeferencedModel('new-york', 'EPSG:99999', 583_960, 4_507_380, 5);
  useViewerStore.setState({ models: new Map([[model.id, model]]) });
  const root = render(<SiteContextSection modelId={model.id} editable />);
  const failed = () => root.querySelector('[data-testid="site-context-refusal"][data-reason="position-unknown"] [role="alert"]') !== null;
  const tryAgain = () => {
    const retry = buttonByText(root, resolve('siteContext.worldwide.retry'));
    assert.ok(retry, 'another try is offered');
    click(retry);
    assert.equal(root.querySelector('[data-testid="site-context-waiting"]')?.getAttribute('data-reason'), 'loading');
  };

  await waitFor(failed, 'the failure is shown');
  assert.equal(root.textContent?.includes('LV95'), false, 'nothing is said about Swiss coordinates');

  tryAgain();
  await waitFor(failed, 'still offline: the failure is shown again');

  definition = '+proj=utm +zone=18 +datum=WGS84 +units=m +no_defs';
  tryAgain();
  await waitFor(() => root.querySelector('[data-testid="worldwide-context-section"]') !== null, 'the worldwide layers are offered');
  assert.equal(root.querySelector('[data-testid="site-context-refusal"]') === null, true, 'the position is not refused');
});

test('a coordinate system that does not exist leads to Site → Location, on the model that declares it', async (t) => {
  const loaders = configureCrsLoaders({ epsgDefinition: async () => null });
  t.after(() => { configureCrsLoaders(loaders); });
  const main = { ...georeferencedModel('main', 'EPSG:999999', 583_960, 4_507_380, 5, 'IGN69'), loadedAt: 1 };
  const aligned = {
    ...georeferencedModel('aligned', 'EPSG:999999', 583_960, 4_507_380, 5, 'IGN69'), loadedAt: 2,
    alignmentReference: { spatialReference: main.spatialReference, coordinateInfo: COORD_INFO },
  } as FederatedModel;
  useViewerStore.setState({ models: new Map([[main.id, main], [aligned.id, aligned]]), activeModelId: aligned.id });
  const root = render(<SiteContextSection modelId={aligned.id} editable />);
  const says = () => root.querySelector('[data-reason="position-unknown"] [role="alert"]')?.textContent;
  await waitFor(() => says() !== undefined, 'the position is refused');
  await loadEpsgIndexByCode();
  await settle();
  assert.equal(says(), resolve('siteContext.worldwide.unknownCrs', { crs: 'EPSG:999999' }), 'the code is named as the problem');
  assert.ok(buttonByText(root, 'Try again'), 'a newer code may still be found online');
  const open = buttonByText(root, 'Open Location');
  assert.ok(open, 'the way to the correction is offered');
  click(open);
  assert.deepEqual([getSiteWorkspaceRequest().tab, getSiteWorkspaceRequest().modelId], ['location', main.id]);
  assert.equal(pendingGeorefSectionFocus()?.section, 'addGeoref');
});

test('a height reference is named with its code; one the index lacks keeps the code', async () => {
  const swiss = georeferencedModel('zurich', 'EPSG:2056', 2_683_000, 1_247_000, 410, 'EPSG:5729');
  useViewerStore.setState({ models: new Map([[swiss.id, swiss]]) });
  const refused = render(<SiteContextSection modelId={swiss.id} editable />);
  await waitFor(() => refused.querySelector('[data-reason="height-datum"]') !== null, 'the height system is refused');
  await loadEpsgIndexByCode();
  await settle();
  assert.match(refused.textContent ?? '', /this model declares LHN95 height \(EPSG:5729\)\./, 'the refusal names the height system');
  cleanup();

  const newYork = georeferencedModel('new-york', 'EPSG:32618', 583_960, 4_507_380, 5, 'EPSG:3855');
  useViewerStore.setState({ models: new Map([[newYork.id, newYork]]) });
  const root = render(<SiteContextSection modelId={newYork.id} editable />);
  await waitFor(() => root.textContent?.includes('EPSG:32618 / EPSG:3855') === true, 'the planned site shows the code it has');
});

test('the New York surroundings preview warns about the offline NAD83 shift (#16114)', async () => {
  // EPSG:2263 control (1,000,000 and 200,000 US survey feet) in renderer metres.
  const ny = georeferencedModel('ny', 'EPSG:2263', 304800.609601, 60960.121920, 5, 'NAVD88');
  useViewerStore.setState({ models: new Map([[ny.id, ny]]) });
  const root = render(<SiteContextSection modelId={ny.id} editable />);
  const preview = () => root.querySelector('[data-testid="worldwide-context-section"]');
  await waitFor(() => preview()?.textContent?.includes('EPSG:2263') === true, 'the surroundings are offered');
  assert.match(preview()?.textContent ?? '', /40\.715.*-73\.94/);
  const warning = resolve('properties.locationMap.knownDatumError', { metres: 4 });
  await waitFor(() => preview()?.textContent?.includes(warning) === true, 'the preview explains the approximation');
  const notice = preview()?.querySelector('[role="alert"]');
  assert.ok(notice, 'the datum warning renders as an alert');
  assert.equal(notice.classList.contains('px-3'), false, 'Layers tab datum notice aligns flush left');
});

for (const [label, name, wellKnownText] of [
  ['EPSG:2000', 'EPSG:2000', undefined],
  ['EPSG:9311', 'EPSG:9311', undefined],
  ['trimmed epsg:2000', ' epsg:2000 ', undefined],
  ['space-separated EPSG 2000', 'EPSG 2000', undefined],
  ['empty name with WKT authority 2000', '', 'PROJCRS["Grid",BASEGEOGCRS["Base",ID["EPSG",4326]],ID["EPSG",2000]]'],
  ['display name with WKT authority 9311', 'Island', 'PROJCRS["Grid",BASEGEOGCRS["Base",ID["EPSG",4326]],ID["EPSG",9311]]'],
] as const) {
  test(`a refused ${label} model in Layers shows only the plain refusal without retry, connection prompt, or LV95 text`, async () => {
    const model = georeferencedModel(`refused-${label}`, name, 450_000, 2_015_000, 10, undefined, wellKnownText);
    useViewerStore.setState({ models: new Map([[model.id, model]]) });
    const root = render(<SiteContextSection modelId={model.id} editable />);
    const alert = () => root.querySelector('[data-reason="position-unknown"] [role="alert"]');
    await waitFor(() => alert() !== null, 'the refused system notice is shown');
    assert.equal(alert()?.textContent, "No map position: this coordinate system isn't supported.");
    assert.equal(alert()?.classList.contains('px-3'), false, 'Layers tab refusal notice aligns flush left');
    assert.equal(root.textContent?.includes('Check your connection'), false);
    assert.equal(root.textContent?.includes('LV95'), false);
    assert.equal(buttonByText(root, 'Try again'), undefined);
    assert.equal(buttonByText(root, 'Open Location'), undefined);
  });
}

test('an aligned model with a stored EPSG:999999 frame keeps Open Location and Try again when the reference later changes to EPSG:2000 without realignment', async (t) => {
  const loaders = configureCrsLoaders({ epsgDefinition: async () => null });
  t.after(() => { configureCrsLoaders(loaders); });
  const staleFrame = georeferencedModel('stale-frame', 'EPSG:999999', 583_960, 4_507_380, 5).spatialReference!;
  const referenceNow2000 = { ...georeferencedModel('main', 'EPSG:2000', 450_000, 2_015_000, 10), loadedAt: 1 };
  const aligned = {
    ...georeferencedModel('aligned', 'EPSG:999999', 583_960, 4_507_380, 5), loadedAt: 2,
    alignmentReference: { spatialReference: staleFrame, coordinateInfo: COORD_INFO },
  } as FederatedModel;
  useViewerStore.setState({ models: new Map([[referenceNow2000.id, referenceNow2000], [aligned.id, aligned]]), activeModelId: aligned.id });
  const root = render(<SiteContextSection modelId={aligned.id} editable />);
  const says = () => root.querySelector('[data-reason="position-unknown"] [role="alert"]')?.textContent;
  await waitFor(() => says() !== undefined, 'the position is refused');
  await loadEpsgIndexByCode();
  await settle();
  assert.equal(says(), resolve('siteContext.worldwide.unknownCrs', { crs: 'EPSG:999999' }));
  assert.equal(root.textContent?.includes("this coordinate system isn't supported"), false);
  assert.ok(buttonByText(root, 'Open Location'), 'Open Location stays available for the stored unknown CRS frame');
  assert.ok(buttonByText(root, 'Try again'), 'Try again stays available for the stored unknown CRS frame');
});

test('an aligned model with a stored EPSG:2000 frame keeps the unsupported-system notice when another model becomes reference without realignment', async (t) => {
  const loaders = configureCrsLoaders({ epsgDefinition: async () => null });
  t.after(() => { configureCrsLoaders(loaders); });
  const staleRefusedFrame = georeferencedModel('stale-refused', 'EPSG:2000', 450_000, 2_015_000, 10).spatialReference!;
  const otherReference = { ...georeferencedModel('other', 'EPSG:2218', 674_000, 6_580_000, 20), loadedAt: 1 };
  const aligned = {
    ...georeferencedModel('aligned', 'EPSG:2000', 450_000, 2_015_000, 10), loadedAt: 2,
    alignmentReference: { spatialReference: staleRefusedFrame, coordinateInfo: COORD_INFO },
  } as FederatedModel;
  useViewerStore.setState({ models: new Map([[otherReference.id, otherReference], [aligned.id, aligned]]), activeModelId: aligned.id });
  const root = render(<SiteContextSection modelId={aligned.id} editable />);
  const says = () => root.querySelector('[data-reason="position-unknown"] [role="alert"]')?.textContent;
  await waitFor(() => says() !== undefined, 'the refused system notice is shown');
  await loadEpsgIndexByCode();
  await settle();
  assert.equal(says(), "No map position: this coordinate system isn't supported.");
  assert.equal(root.textContent?.includes('Check your connection'), false);
  assert.equal(buttonByText(root, 'Try again'), undefined);
  assert.equal(buttonByText(root, 'Open Location'), undefined);
});

test('a known coordinate system whose definition did not arrive only offers another try', async (t) => {
  const loaders = configureCrsLoaders({ epsgDefinition: async () => null });
  t.after(() => { configureCrsLoaders(loaders); });
  const sweden = georeferencedModel('stockholm', 'EPSG:2218', 674_000, 6_580_000, 20);
  useViewerStore.setState({ models: new Map([[sweden.id, sweden]]) });
  const root = render(<SiteContextSection modelId={sweden.id} editable />);
  const says = () => root.querySelector('[data-reason="position-unknown"] [role="alert"]')?.textContent;
  await waitFor(() => says() !== undefined, 'the position is refused');
  await loadEpsgIndexByCode();
  await settle();
  assert.equal(says(), resolve('siteContext.worldwide.locationFailed'));
  assert.equal(buttonByText(root, 'Open Location'), undefined);
  assert.ok(buttonByText(root, 'Try again'), 'another try is offered');
});

test('SiteContextSection preserves modelId, editable and onConfirmVerticalDatum for Paris worldwide flow', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');

  const parisNoHeight = georeferencedModel('paris', 'EPSG:2154', 653210, 6862010, 35);
  useViewerStore.setState({ models: new Map([[parisNoHeight.id, parisNoHeight]]) });

  const confirmed: string[] = [];
  const root = render(
    <SiteContextSection
      modelId={parisNoHeight.id}
      editable
      onConfirmVerticalDatum={crs => confirmed.push(crs)}
    />,
  );
  await settle();

  assert.ok(root.querySelector('[data-testid="site-context-section"]'), 'the section is shown');
  await waitFor(() => root.querySelector('[data-testid="worldwide-confirm-height"]') !== null, 'a height reference is offered');
  await loadEpsgIndexByCode();
  await settle();
  const confirmBtn = buttonByText(root, 'Declare NGF-IGN69 height (EPSG:5720)');
  assert.ok(confirmBtn, 'offers matching vertical datum declaration when verticalCrs is missing');
  click(confirmBtn);
  assert.deepEqual(confirmed, ['EPSG:5720']);

  // Now supply IGN69 and a loaded terrain layer with a partial issue + an active abort controller.
  const parisWithHeight = georeferencedModel('paris', 'EPSG:2154', 653210, 6862010, 35, 'IGN69');
  const terrainModel = { ...fixtureModel('ctx-terrain'), visible: true };
  const abortController = new AbortController();
  act(() => {
    clearWorldwideContextPlanCache();
    useViewerStore.setState({
      models: new Map([
        [parisWithHeight.id, parisWithHeight],
        [terrainModel.id, terrainModel],
      ]),
      siteContextAbort: abortController,
      siteContextCategories: {
        terrain: {
          status: 'partial',
          modelId: terrainModel.id,
          anchorModelId: parisWithHeight.id,
          issues: [{ code: 'partial-tile', severity: 'warning', message: 'Missing 2 edge samples' }],
          attribution: [{
            datasetId: 'rge-alti',
            text: 'IGN – RGE ALTI®',
            licence: 'Licence Ouverte / Open Licence 2.0',
            termsUrl: 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/',
            restrictions: [],
            termsVerifiedOn: '2026-12-16',
          }],
        },
      },
    });
  });
  await settle();

  const text = root.textContent ?? '';
  assert.ok(text.includes('Missing 2 edge samples'), 'shows Missing 2 edge samples');
  assert.ok(text.includes('IGN – RGE ALTI®'), 'shows IGN – RGE ALTI®');

  // Cancel aborts the active site-context request.
  const cancelBtn = buttonByText(root, 'Cancel');
  assert.ok(cancelBtn, 'the load can be cancelled');
  click(cancelBtn);
  assert.equal(abortController.signal.aborted, true);

  // Per-layer visibility toggle updates the loaded terrain model in store.
  const showTerrain = [...root.querySelectorAll('label')].find(el => el.textContent?.includes('Terrain visible in 3D'));
  const checkbox = showTerrain?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox, 'the terrain can be hidden');
  assert.equal(checkbox.checked, true);
  click(checkbox);
  assert.equal(useViewerStore.getState().models.get(terrainModel.id)?.visible, false);
});

test('SiteContextSection retains Swiss capabilities, per-layer visibility, partial errors and cancellation', async () => {
  proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');

  const zurich = georeferencedModel('zurich', 'EPSG:2056', 2683100, 1247900, 410, 'LN02');
  const parcelModel = { ...fixtureModel('swiss-parcel'), visible: true };
  const abortController = new AbortController();

  useViewerStore.setState({
    models: new Map([
      [zurich.id, zurich],
      [parcelModel.id, parcelModel],
    ]),
    siteContextAbort: abortController,
    siteContextCategories: {
      parcel: {
        status: 'partial',
        modelId: parcelModel.id,
        anchorModelId: zurich.id,
        issues: [{ code: 'terms-unverified', severity: 'warning', message: 'Cantonal parcel terms unverified' }],
        attribution: [],
      },
    },
    // The credits of the layer in the scene stay while its category is loading again.
    siteContextModels: new Map([[parcelModel.id, {
      kind: 'parcel',
      attribution: [{
        datasetId: 'cadastre',
        text: '© Canton of the loaded parcels',
        licence: 'Cantonal terms',
        termsUrl: 'https://www.cadastre.ch',
        restrictions: [],
        termsVerifiedOn: null,
      }],
      issues: [],
      complete: false,
      origin: [2683100, 1247900, 410],
    }]]),
  });

  let loaderInvoked = false;
  const root = render(
    <SiteContextSection
      modelId={zurich.id}
      editable
      loadContext={async () => ({
        loadSiteContext: async () => {
          loaderInvoked = true;
        },
      })}
    />,
  );
  await settle();

  assert.ok(root.querySelector('[data-testid="swiss-context-section"]'), 'the Swiss section is shown');
  await loadEpsgIndexByCode();
  await settle();
  const text = root.textContent ?? '';
  assert.ok(text.includes('EPSG:2056 / LN02 height (EPSG:5728)'), 'shows EPSG:2056 / EPSG:5728');
  assert.ok(text.includes('Cantonal parcel terms unverified'), 'shows Cantonal parcel terms unverified');
  assert.ok(text.includes('© Canton of the loaded parcels'), 'shows © Canton of the loaded parcels');

  // Cancel button aborts running Swiss request.
  const cancelBtn = buttonByText(root, 'Cancel');
  assert.ok(cancelBtn, 'the load can be cancelled');
  click(cancelBtn);
  assert.equal(abortController.signal.aborted, true);

  // Per-layer visibility toggle updates loaded Swiss parcel model.
  const showParcel = [...root.querySelectorAll('label')].find(el => el.textContent?.includes('Parcel visible in 3D'));
  const checkbox = showParcel?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox, 'the parcels can be hidden');
  click(checkbox);
  assert.equal(useViewerStore.getState().models.get(parcelModel.id)?.visible, false);

  // Clear abort state and verify canonical loadContext fires on Load click.
  act(() => useViewerStore.setState({ siteContextAbort: null }));
  await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'Swiss load button available');
  const loadBtn = buttonByText(root, 'Load site context');
  assert.ok(loadBtn, 'a load can be started');
  click(loadBtn);
  await waitFor(() => loaderInvoked, 'canonical Swiss loadContext invoked');
  assert.equal(loaderInvoked, true);

  // Privacy flag disables surface cleanly on re-render.
  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  cleanup();
  const blocked = render(<SiteContextSection modelId={zurich.id} editable />);
  await settle();
  assert.equal(blocked.querySelector('[data-testid="site-context-section"]') === null, true, 'the section is not shown');
});

test('the Swiss section keeps its settings and a failed load when it is mounted again', async () => {
  proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');
  const zurich = georeferencedModel('zurich', 'EPSG:2056', 2683100, 1247900, 410, 'LN02');
  useViewerStore.setState({ models: new Map([[zurich.id, zurich]]) });
  const mount = async () => {
    const root = render(<SiteContextSection modelId={zurich.id} editable loadContext={async () => { throw new Error('offline'); }} />);
    await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
    return root;
  };
  const box = (root: HTMLElement, label: string) => [...root.querySelectorAll('label')]
    .find(el => el.textContent?.trim() === label)?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const radius = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[type="radio"][value="500"]');

  const first = await mount();
  click(radius(first)!);
  click(box(first, 'Parcel')!);
  click(box(first, 'Drape aerial imagery')!);
  click(buttonByText(first, 'Load site context')!);
  await waitFor(() => first.querySelector('[role="alert"]')?.textContent === 'offline', 'the failure is shown');
  cleanup();

  const again = await mount();
  assert.equal(radius(again)?.checked, true);
  assert.deepEqual(['Terrain', 'Parcel', 'Buildings', 'Drape aerial imagery'].map(label => box(again, label)?.checked), [true, false, true, false]);
  assert.equal(again.querySelector('[role="alert"]')?.textContent, 'offline');
});

test('a Swiss attempt that fails late does not put an error over a newer one that loaded', async () => {
  proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');
  const zurich = georeferencedModel('zurich', 'EPSG:2056', 2683100, 1247900, 410, 'LN02');
  useViewerStore.setState({ models: new Map([[zurich.id, zurich]]) });
  let attempts = 0, loads = 0;
  let failFirst: (error: Error) => void = () => undefined;
  const root = render(<SiteContextSection modelId={zurich.id} editable loadContext={() => {
    attempts += 1;
    return attempts === 1 ? new Promise((_, reject) => { failFirst = reject; }) : Promise.resolve({ loadSiteContext: async () => { loads += 1; } });
  }} />);
  await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
  click(buttonByText(root, 'Load site context')!);
  await waitFor(() => attempts === 1, 'the first attempt prepares');
  click(buttonByText(root, 'Load site context')!);
  await waitFor(() => loads === 1, 'the second attempt loaded');
  await act(async () => { failFirst(new Error('offline')); });
  await settle();
  assert.equal(useViewerStore.getState().siteContextError, null);
  assert.equal(root.querySelector('[role="alert"]') === null, true, 'no error is shown');
});

test('Unload stays disabled across a remount while a Swiss load is still preparing', async (t) => {
  proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');
  const zurich = georeferencedModel('zurich', 'EPSG:2056', 2683100, 1247900, 410, 'LN02');
  const parcelModel = { ...fixtureModel('swiss-parcel'), visible: true };
  useViewerStore.setState({
    models: new Map([[zurich.id, zurich], [parcelModel.id, parcelModel]]),
    siteContextCategories: {
      parcel: { status: 'done', modelId: parcelModel.id, anchorModelId: zurich.id, issues: [], attribution: [] },
    },
    siteContextModels: new Map([[parcelModel.id, {
      kind: 'parcel',
      anchorModelId: zurich.id,
      attribution: [],
      issues: [],
      complete: true,
      origin: [2683100, 1247900, 410],
    }]]),
  });
  let loads = 0;
  let releaseLoad: () => void = () => undefined;
  const pendingLoad = new Promise<{ loadSiteContext: () => Promise<void> }>((resolveLoader) => {
    releaseLoad = () => resolveLoader({ loadSiteContext: async () => { loads += 1; } });
  });
  t.after(async () => {
    releaseLoad();
    await settle();
  });
  const mount = async () => {
    const root = render(<SiteContextSection modelId={zurich.id} editable loadContext={() => pendingLoad} />);
    await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
    return root;
  };

  const first = await mount();
  const unloadBefore = buttonByText(first, 'Unload surroundings');
  assert.ok(unloadBefore && !unloadBefore.disabled, 'Unload starts enabled when layers are loaded');
  click(buttonByText(first, 'Load site context')!);
  await waitFor(() => buttonByText(first, 'Unload surroundings')?.disabled === true, 'Unload disables while preparing');

  // Simulate switching away from the Layers tab and returning while loadContext is still pending.
  cleanup();
  const remounted = await mount();
  const unloadAfterRemount = buttonByText(remounted, 'Unload surroundings');
  assert.ok(unloadAfterRemount, 'Unload is shown after remount');
  assert.equal(unloadAfterRemount.disabled, true, 'Unload stays disabled after remount while preparing');
  click(unloadAfterRemount);
  await settle();
  assert.equal(useViewerStore.getState().models.has(parcelModel.id), true, 'disabled Unload does not remove layers');

  await act(async () => {
    releaseLoad();
    releaseLoad = () => undefined;
  });
  await waitFor(() => loads === 1 && buttonByText(remounted, 'Unload surroundings')?.disabled === false, 'Unload re-enables once the load finishes');
});

test('one outage is reported once, and only for the model it was loaded for', async () => {
  const zurich = georeferencedModel('zurich', 'EPSG:2056', 2683100, 1247900, 410, 'LN02');
  const bern = georeferencedModel('bern', 'EPSG:2056', 2600000, 1199700, 540, 'LN02');
  useViewerStore.setState({ models: new Map([[zurich.id, zurich], [bern.id, bern]]) });
  const failRun = (anchorModelId: string, categories: ('terrain' | 'parcel' | 'buildings')[], reason: string) => act(() => {
    const run = new AbortController();
    const { beginSiteContextRequest, finishSiteContextRequest } = useViewerStore.getState();
    beginSiteContextRequest({ anchorModelId, centre: { x: 0, y: 0 }, radius: 100, categories, imagery: false, startedAt: 0 }, run);
    finishSiteContextRequest(run, { requests: 7, bytes: 0, cacheHits: 0, elapsedMs: 0 }, reason);
  });
  failRun(zurich.id, ['terrain', 'parcel', 'buildings'], 'offline');
  const alerts = async (modelId: string) => {
    cleanup();
    const root = render(<SiteContextSection modelId={modelId} editable />);
    await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
    return [...root.querySelectorAll('[role="alert"]')].map(el => el.textContent);
  };
  assert.deepEqual(await alerts(zurich.id), ['offline']);
  act(() => useViewerStore.setState({ siteContextError: 'offline' }));
  assert.deepEqual(await alerts(zurich.id), ['offline'], 'the reason of the whole run is not repeated per layer');
  assert.deepEqual(await alerts(bern.id), []);

  failRun(bern.id, ['terrain'], 'too slow');
  assert.deepEqual(await alerts(bern.id), ['too slow'], 'layers this run did not ask for keep the failure of their own model');
  assert.deepEqual(await alerts(zurich.id), ['offline']);

  act(() => useViewerStore.getState().setSiteContextError(null, zurich.id, null));
  assert.equal(useViewerStore.getState().siteContextStats, null, 'the figures of the other run are gone');
  assert.deepEqual(await alerts(bern.id), ['too slow']);
});

test('a Swiss layer kept because its reload was incomplete lists every gap (#15385)', async () => {
  const bern = georeferencedModel('bern', 'EPSG:2056', 2600000, 1199700, 540, 'LN02');
  const terrain = { ...fixtureModel('whole-terrain'), visible: true };
  const gaps = Array.from({ length: 12 }, (_, i) => `tile ${i} answered 503`);
  const issue = (message: string) => ({ code: 'gap', severity: 'warning' as const, message });
  const kept = 'The complete layer already loaded stays';
  useViewerStore.setState({
    models: new Map([[bern.id, bern], [terrain.id, terrain]]),
    siteContextCategories: { terrain: {
      status: 'error', modelId: terrain.id, anchorModelId: bern.id, requestedFor: bern.id, attribution: [],
      issues: [kept, ...gaps].map(issue),
    } },
  });
  const root = render(<SiteContextSection modelId={bern.id} editable />);
  await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
  assert.deepEqual([...root.querySelectorAll('[role="alert"]')].map(el => el.textContent), [kept]);
  const list = [...root.querySelectorAll('details')].find(el => el.textContent?.includes(gaps[0]));
  const lines = () => [...list?.querySelectorAll('p') ?? []].map(el => el.textContent);
  assert.deepEqual(lines().slice(0, 10), gaps.slice(0, 10));
  const more = list?.querySelector('button');
  assert.ok(more, 'the rest is offered');
  click(more);
  assert.deepEqual(lines(), gaps);
});

test('a layer that fails after its old model was removed during the reload still says why', async () => {
  const bern = georeferencedModel('bern', 'EPSG:2056', 2600000, 1199700, 540, 'LN02');
  const oldTerrain = { ...fixtureModel('old-terrain'), visible: true };
  useViewerStore.setState({
    models: new Map([[bern.id, bern], [oldTerrain.id, oldTerrain]]),
    siteContextCategories: { terrain: { status: 'done', modelId: oldTerrain.id, anchorModelId: bern.id, requestedFor: bern.id, issues: [], attribution: [] } },
  });
  const root = render(<SiteContextSection modelId={bern.id} editable />);
  await waitFor(() => Boolean(buttonByText(root, 'Load site context')), 'the Swiss section is ready');
  act(() => {
    const run = new AbortController();
    useViewerStore.getState().beginSiteContextRequest({ anchorModelId: bern.id, centre: { x: 0, y: 0 }, radius: 100, categories: ['terrain'], imagery: false, startedAt: 0 }, run);
    useViewerStore.getState().removeModel(oldTerrain.id);
    assert.equal(useViewerStore.getState().siteContextCategories.terrain?.modelId, undefined, 'the removal reset the record');
    useViewerStore.getState().setSiteContextCategory(run, 'terrain', { status: 'error', issues: [{ code: 'site-context-failed', severity: 'error', message: 'no geometry' }] });
    useViewerStore.getState().finishSiteContextRequest(run, null);
  });
  await waitFor(() => Boolean(buttonByText(root, 'Load site context')) && !buttonByText(root, 'Cancel'), 'the section shows that the run has ended');
  assert.deepEqual([...root.querySelectorAll('[role="alert"]')].map(el => el.textContent), ['no geometry']);
});

test('SiteContextSection preserves Flat 2D plan-only option and keeps existing buildings layer on terrain outage', async () => {
  proj4.defs('EPSG:32654', '+proj=utm +zone=54 +datum=WGS84 +units=m +no_defs');
  const tokyo = georeferencedModel('tokyo', 'EPSG:32654', 388_000, 3_950_000, 12, 'EPSG:3855');
  const existingBuildings = { ...fixtureModel('tokyo-bldgs-existing'), visible: true };
  useViewerStore.setState({
    models: new Map([
      [tokyo.id, tokyo],
      [existingBuildings.id, existingBuildings],
    ]),
    siteContextCategories: {
      buildings: {
        status: 'error',
        modelId: existingBuildings.id,
        anchorModelId: tokyo.id,
        requestedFor: tokyo.id,
        issues: [{
          code: 'footprint-terrain-ground-unavailable',
          severity: 'warning',
          message: 'Context terrain ground unavailable. 3D building placement suppressed to avoid placing them at Z=0; existing placed layers were kept. Retry when terrain recovers or switch to Flat 2D.',
        }],
        attribution: [],
      },
    },
  });

  const root = render(<SiteContextSection modelId={tokyo.id} editable />);
  await settle();

  const radioFor = (value: string) => root.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
  await waitFor(() => Boolean(radioFor('planar')), 'Flat 2D plan-only massing control rendered');
  const planarRadio = radioFor('planar');
  assert.ok(planarRadio, 'Flat 2D is offered');
  assert.ok(radioFor('source-heights'), 'source heights are offered');
  assert.ok(radioFor('estimated'), 'estimated heights are offered');
  const text = root.textContent ?? '';
  assert.ok(text.includes('Source heights'), 'shows Source heights');
  assert.ok(text.includes('Estimated 3D'), 'shows Estimated 3D');
  assert.ok(text.includes('Flat 2D'), 'shows Flat 2D');
  assert.ok(text.includes('3D building placement suppressed'), 'shows 3D building placement suppressed');
  assert.ok(text.includes('Mapterhorn'), 'shows Mapterhorn');
  assert.ok(text.includes('ODbL-1.0'), 'shows ODbL-1.0');
  click(planarRadio);
  assert.equal(planarRadio.checked, true);

  // Existing placed buildings layer remains controllable despite the outage alert.
  const showBuildings = [...root.querySelectorAll('label')].find(el => el.textContent?.includes('Buildings visible in 3D'));
  const checkbox = showBuildings?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox, 'existing buildings layer visibility toggle must remain available');
  assert.equal(checkbox.checked, true);
  click(checkbox);
  assert.equal(useViewerStore.getState().models.get(existingBuildings.id)?.visible, false);
});

test('real IFC with no vertical datum offers approximate visual-only preview first and switches cleanly to surveyed mode', async () => {
  proj4.defs('EPSG:32760', '+proj=utm +zone=60 +south +datum=WGS84 +units=m +no_defs');
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');

  // 1. Parse the real shipped building-architecture.ifc sample (EPSG:32760, no vertical datum).
  const raw = readFileSync(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const dataStore = await new IfcParser().parseColumnar(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const georef = extractGeoreferencingOnDemand(dataStore);
  assert.ok(georef?.mapConversion && georef?.projectedCRS, 'real IFC sample must carry IfcMapConversion and IfcProjectedCRS');
  assert.equal(georef.projectedCRS.name, 'EPSG:32760');
  assert.equal(georef.projectedCRS.verticalDatum, undefined, 'real IFC sample must start with no declared vertical datum');

  const realSpatialRef = spatialReferenceFromIfc({
    coordinateInfo: COORD_INFO,
    lengthUnitScale: 0.001,
    projectedCRS: georef.projectedCRS,
    mapConversion: georef.mapConversion,
  });
  assert.equal(realSpatialRef.horizontal?.id, 'EPSG:32760');
  assert.equal(realSpatialRef.vertical, undefined);

  const realModel: FederatedModel = {
    ...fixtureModel('real-building-arch'),
    name: 'building-architecture.ifc',
    ifcDataStore: dataStore,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: COORD_INFO },
    spatialReference: realSpatialRef,
  };
  useViewerStore.setState({ models: new Map([[realModel.id, realModel]]) });

  const root = render(<SiteContextSection modelId={realModel.id} editable onConfirmVerticalDatum={() => {}} />);
  await settle();
  await waitFor(
    () => (root.textContent ?? '').includes(resolve('siteContext.worldwide.caveat')),
    'pre-load approximate visual-only notice rendered for real IFC with no vertical datum',
  );
  // Must not invent or edit vertical datum on the real IFC model.
  assert.equal(useViewerStore.getState().models.get(realModel.id)?.spatialReference?.vertical, undefined);
  const realText = root.textContent ?? '';
  assert.ok(realText.includes('Mapterhorn'), 'shows Mapterhorn');
  assert.ok(realText.includes('ODbL-1.0'), 'shows ODbL-1.0');
  assert.ok(root.querySelector('input[type="radio"][value="planar"]'), 'Flat 2D plan-only option available');
  assert.ok(buttonByText(root, 'Declare EPSG:3855'), 'the height reference can be declared');

  // Disabling third-party consent immediately blocks surface rendering.
  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  cleanup();
  const deniedRoot = render(<SiteContextSection modelId={realModel.id} editable />);
  await settle();
  assert.equal(deniedRoot.querySelector('[data-testid="site-context-section"]') === null, true, 'the section is not shown');
  cleanup();
  resetFeaturesForTest();
  clearWorldwideContextPlanCache();

  // 2. Rehearse switching a real parsed IFC in Paris (EPSG:2154, no vertical datum) -> surveyed IGN69 mode.
  const parisNoDatum: FederatedModel = {
    ...georeferencedModel('paris-real-ifc', 'EPSG:2154', 653_210, 6_862_010, 35),
    ifcDataStore: dataStore,
  };
  useViewerStore.setState({ models: new Map([[parisNoDatum.id, parisNoDatum]]) });
  const oldDeclaration = worldwideAnchorDeclaration(parisNoDatum.id);
  assert.ok(oldDeclaration, 'the anchor has a declaration');
  const approxTerrainModel = { ...fixtureModel('approx-terrain'), visible: true };
  useViewerStore.setState({
    models: new Map([
      [parisNoDatum.id, parisNoDatum],
      [approxTerrainModel.id, approxTerrainModel],
    ]),
    siteContextModels: new Map([[approxTerrainModel.id, {
      kind: 'terrain',
      attribution: [],
      issues: [{ code: 'context-heights-approximate', severity: 'warning', message: 'Approximate terrain' }],
      complete: true,
      origin: [653_210, 6_862_010, 35],
      worldwideAnchor: { modelId: parisNoDatum.id, declaration: oldDeclaration, radius: 100, approximate: true },
    }]]),
  });
  watchWorldwideContextPlacement();

  const onConfirmVerticalDatum = (crs: string) => {
    const current = useViewerStore.getState().models.get(parisNoDatum.id);
    if (!current) return;
    const upgraded: FederatedModel = {
      ...georeferencedModel(parisNoDatum.id, 'EPSG:2154', 653_210, 6_862_010, 35, crs),
      ifcDataStore: dataStore,
    };
    const nextModels = new Map(useViewerStore.getState().models);
    nextModels.set(parisNoDatum.id, upgraded);
    useViewerStore.setState({ models: nextModels });
  };

  const parisRoot = render(
    <SiteContextSection modelId={parisNoDatum.id} editable onConfirmVerticalDatum={onConfirmVerticalDatum} />,
  );
  await settle();
  await waitFor(
    () => (parisRoot.textContent ?? '').includes(resolve('siteContext.worldwide.caveat')),
    'Paris IFC without vertical datum shows approximate visual-only preview before loading',
  );
  // Before declaring IGN69: NO measured IGN layers are planned in the layer selector (only approximate global preview).
  const layerRows = () => [...parisRoot.querySelectorAll('[data-testid="worldwide-context-section"] fieldset:not([role="radiogroup"]) > div')]
    .filter(row => !row.querySelector('[data-testid="site-plan-sources"]')).map(row => row.textContent).join(' ');
  assert.ok(layerRows().includes('Mapterhorn'), 'shows Mapterhorn');
  assert.ok(!layerRows().includes('IGN – RGE ALTI®'), 'does not show IGN – RGE ALTI®');
  assert.ok(!layerRows().includes('IGN – BD TOPO®'), 'does not show IGN – BD TOPO®');

  // Switch to surveyed mode by clicking Declare EPSG:5720.
  await loadEpsgIndexByCode();
  await settle();
  const declareBtn = buttonByText(parisRoot, 'Declare NGF-IGN69 height (EPSG:5720)');
  assert.ok(declareBtn, 'the surveyed height reference can be declared');
  click(declareBtn);
  await settle();

  await waitFor(
    () => layerRows().includes('IGN – RGE ALTI®'),
    'declaring EPSG:5720 switches planned layers to surveyed IGN France',
  );
  assert.equal((parisRoot.textContent ?? '').includes(resolve('siteContext.worldwide.caveat')), false, 'the approximate caveat clears with the declared height reference');
  assert.ok(layerRows().includes('IGN – RGE ALTI®'), 'shows IGN – RGE ALTI®');
  assert.ok(layerRows().includes('IGN – BD TOPO®'), 'shows IGN – BD TOPO®');
  assert.ok(layerRows().includes(resolve('siteContext.source.terrainMeasured')), 'the measured terrain is planned');
  // Approximate context layer loaded under the old undefined datum is evicted automatically.
  await waitFor(
    () => !useViewerStore.getState().models.has(approxTerrainModel.id),
    'stale approximate layer loaded before declaring vertical datum is evicted on surveyed switch',
  );
});
