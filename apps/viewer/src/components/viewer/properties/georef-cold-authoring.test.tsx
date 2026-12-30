/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Georeference writes asked for while the authoring runtime is still loading:
 * what the user withdraws is never written, what they entered is written
 * complete, and a runtime that does not load is reported.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { useViewerStore } from '@/store';
import { cleanup, click, press, render, settle, type, waitFor } from '@/test/render.js';
import { georefCheckFixture, seedGeorefModel } from '@/test/georef-check-fixture.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { stubTerrainTiles } from '@/test/terrain-tiles.js';

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

/** The runtime as the georeference panel sees it; the store itself is the real, loaded one. */
const runtime = {
  loaded: false,
  loading: deferred(),
};
Object.assign(globalThis, { __georefRuntime: runtime });
const STUB = `data:text/javascript,${encodeURIComponent(`
const runtime = globalThis.__georefRuntime;
export const isMutationAuthoringRuntimeLoaded = () => runtime.loaded;
export const ensureMutationAuthoringRuntime = () => runtime.loading.promise;
`)}`;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const stubbed = specifier === '@/store/slices/mutationSlice.entry' && context.parentURL?.includes('/georef-authoring.ts');
  return stubbed ? { url: STUB, format: 'module', shortCircuit: true } : nextResolve(specifier, context);
} });
const { GeoreferencingPanel } = await import('./GeoreferencingPanel');
const { withGeorefMutationRuntime } = await import('./georef-authoring');
const { default: GeorefSiteSection } = await import('./georef-site-section');
const { default: GeorefDiagnosisSection } = await import('./georef-diagnosis-section');
hooks.deregister();

async function arrive() {
  runtime.loaded = true;
  runtime.loading.resolve();
  await settle();
}
async function failToLoad() {
  runtime.loading.reject(new TypeError('Failed to fetch dynamically imported module'));
  await settle();
}

const initial = useViewerStore.getState();
let tiles: ReturnType<typeof stubTerrainTiles> | undefined;
beforeEach(() => { runtime.loaded = false; runtime.loading = deferred(); });
afterEach(async () => {
  cleanup();
  tiles?.restore();
  tiles = undefined;
  for (const { id } of getToasts()) dismiss(id);
  resetMapWebglSupportForTests();
  initial.storeEditors.clear(); // cached in place, so a plain reset keeps the last test's editor
  useViewerStore.setState(initial, true);
  await settle();
});

const messages = () => getToasts().map(({ message }) => message);
const NOT_SAVED = resolve('properties.georef.changeNotSaved');
const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label));
async function choose(label: string) {
  await waitFor(() => !!button(label), label);
  click(button(label)!);
}

/** The sample model; its IfcSite has no location unless `angles` gives RefLatitude and RefLongitude. */
async function parseSample(angles = '$,$') {
  const file = await readFile(new URL('../../../../public/samples/hello-wall.ifc', import.meta.url), 'utf8');
  const site = "'My Site',$,$,#53,$,$,$,";
  const bytes = new TextEncoder().encode(file.replace(`${site}$,$,`, () => `${site}${angles},`));
  return new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
}

async function seed() {
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: await parseSample() }),
    editEnabled: false, workspaceMode: 'view', georefMutations: new Map(),
  });
}

/** Asks for the city to be placed, with the runtime still loading. */
async function askToPlace(city: string) {
  markMapWebglUnsupported('probe_no_context');
  await seed();
  tiles = stubTerrainTiles(null, { status: 503 });
  const ui = render(<GeoreferencingPanel georef={null} modelId="m" schemaVersion="IFC4" enableEditing lengthUnitScale={0.001} />);
  await choose('Add Georeferencing');
  await choose(city);
  await choose(`Place at ${city}`);
  assert.equal(useViewerStore.getState().georefMutations.size, 0, 'nothing is written before the runtime is there');
  return ui;
}

function assertUntouched() {
  const state = useViewerStore.getState();
  assert.equal(state.georefMutations.size, 0);
  assert.equal(state.workspaceMode, 'view');
  assert.equal(state.cesiumPlacementEditMode, false);
}

it('a placement cancelled while the runtime loads is never written', async () => {
  await askToPlace('Paris');
  await choose('Cancel');
  await arrive();
  assertUntouched();
  assert.deepEqual(messages(), [], 'the user withdrew it, so there is nothing to report');
});

it('a placement whose panel was closed while the runtime loads is never written', async () => {
  await askToPlace('Paris');
  cleanup();
  await arrive();
  assertUntouched();
});

it('a placement is not written to a model that replaced the one it was asked for', async () => {
  await askToPlace('Paris');
  const ifcDataStore = await parseSample();
  act(() => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('m', { ...models.get('m')!, ifcDataStore }) })));
  await arrive();
  assertUntouched();
  assert.deepEqual(messages(), [NOT_SAVED]);
});

it('a placement that waited is written once, however often it was asked for', async () => {
  await askToPlace('Paris');
  await choose('Place at Paris');
  await arrive();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.projectedCRS?.name, 'EPSG:2154');
  act(() => useViewerStore.getState().undo('m'));
  assert.equal(useViewerStore.getState().georefMutations.size, 0, 'one undo step');
});

it('a runtime that does not load is reported, and the draft stays open to place again', async () => {
  await askToPlace('Paris');
  await failToLoad();
  assertUntouched();
  assert.deepEqual(messages(), [NOT_SAVED]);

  runtime.loading = deferred();
  await choose('Place at Paris');
  await arrive();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.projectedCRS?.name, 'EPSG:2154');
});

/** The site rows of the sample model. */
async function openSite(angles?: string) {
  seedGeorefModel(await parseSample(angles));
  return showSite();
}
function showSite() {
  const ui = render(<GeorefSiteSection modelId="m" editable />);
  click(ui.querySelector('button')!);
  const row = (label: string) => {
    const found = [...ui.querySelectorAll('span')].find((s) => s.textContent === label)?.parentElement;
    assert.ok(found, label);
    return found;
  };
  const enter = (label: string, value: string) => {
    click(row(label).querySelector('button')!);
    const input = row(label).querySelector('input');
    assert.ok(input);
    type(input, value);
    press(input, 'Enter');
  };
  return { row, enter };
}
const siteEdits = () => {
  const store = useViewerStore.getState().models.get('m')?.ifcDataStore;
  const [siteId] = store?.entityIndex.byType.get('IFCSITE') ?? [];
  return [...useViewerStore.getState().mutationViews.get('m')?.getPositionalMutationsForEntity(siteId) ?? []];
};

it('both site coordinates entered while the runtime loads are written together', async () => {
  const { row, enter } = await openSite();
  enter('RefLatitude', '47.5');
  enter('RefLongitude', '8.25');
  assert.match(row('RefLatitude').textContent ?? '', /47\.5/, 'shown while it waits');
  assert.deepEqual(siteEdits(), []);
  await arrive();
  assert.deepEqual(new Map(siteEdits()), new Map([[9, [47, 30, 0, 0]], [10, [8, 15, 0, 0]]]));
  assert.match(row('RefLatitude').textContent ?? '', /47\.5/);
  assert.match(row('RefLongitude').textContent ?? '', /8\.25/);
  assert.deepEqual(messages(), [], 'nothing is missing, so nothing is asked for');
  act(() => useViewerStore.getState().undo('m'));
  assert.deepEqual(siteEdits(), [], 'one undo step');
});

it('a site coordinate entered alone while the runtime loads is held for the other one', async () => {
  const { enter } = await openSite();
  enter('RefLatitude', '47.5');
  await arrive();
  assert.deepEqual(siteEdits(), []);
  assert.deepEqual(messages(), [resolve('properties.georef.site.needsBoth')]);
  enter('RefLongitude', '8.25');
  assert.equal(siteEdits().length, 2);
});

it('site coordinates are taken back and reported when the runtime does not load', async () => {
  const { row, enter } = await openSite();
  enter('RefLatitude', '47.5');
  enter('RefLongitude', '8.25');
  await failToLoad();
  assert.deepEqual(messages(), [NOT_SAVED]);
  assert.doesNotMatch(row('RefLatitude').textContent ?? '', /47\.5/, 'an unsaved value is not shown as edited');
  assert.doesNotMatch(row('RefLongitude').textContent ?? '', /8\.25/);

  runtime.loading = deferred();
  enter('RefLatitude', '47.5');
  enter('RefLongitude', '8.25');
  await arrive();
  assert.equal(siteEdits().length, 2, 'and can be entered again');
});

/** Loads the model again: another store under the same model id, with the same IfcSite id. */
async function replaceModel() {
  const ifcDataStore = await parseSample();
  act(() => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('m', { ...models.get('m')!, ifcDataStore }) })));
  await settle();
}

it('dropping what waited for a replaced model leaves the values entered for its replacement', async () => {
  const { row, enter } = await openSite();
  enter('RefLatitude', '47.5');
  const first = runtime.loading;
  await replaceModel();
  assert.doesNotMatch(row('RefLatitude').textContent ?? '', /47\.5/, 'not shown for the replacement');

  runtime.loading = deferred();
  enter('RefLatitude', '10.5');
  enter('RefLongitude', '20.25');
  first.reject(new TypeError('Failed to fetch dynamically imported module'));
  await settle();
  assert.deepEqual(messages(), [NOT_SAVED]);
  assert.match(row('RefLatitude').textContent ?? '', /10\.5/, 'still waiting');
  assert.match(row('RefLongitude').textContent ?? '', /20\.25/);
  await arrive();
  assert.deepEqual(new Map(siteEdits()), new Map([[9, [10, 30, 0, 0]], [10, [20, 15, 0, 0]]]));
});

it('a value that waited for a replaced model is not combined with one entered for its replacement', async () => {
  const { enter } = await openSite();
  enter('RefLatitude', '47.5');
  await replaceModel();
  enter('RefLongitude', '8.25');
  await arrive();
  assert.deepEqual(siteEdits(), []);
  assert.deepEqual(messages(), [NOT_SAVED, resolve('properties.georef.site.needsBoth')]);
});

it('a held coordinate is not combined with one entered for a replacement of its model', async () => {
  const { row, enter } = await openSite();
  await arrive();
  enter('RefLatitude', '47.5');
  await settle();
  assert.match(row('RefLatitude').textContent ?? '', /47\.5/, 'held for the longitude');
  await replaceModel();
  assert.doesNotMatch(row('RefLatitude').textContent ?? '', /47\.5/);
  enter('RefLongitude', '8.25');
  assert.deepEqual(siteEdits(), []);
  enter('RefLatitude', '10.5');
  assert.deepEqual(new Map(siteEdits()), new Map([[9, [10, 30, 0, 0]], [10, [8, 15, 0, 0]]]));
});

it('an editor left open when its model is replaced closes, and writes nothing to the replacement', async () => {
  const { row } = await openSite();
  await arrive();
  click(row('RefElevation').querySelector('button')!);
  const input = row('RefElevation').querySelector('input');
  assert.ok(input);
  type(input, '123');
  await replaceModel();
  const open = row('RefElevation').querySelector('input');
  press(open ?? input, 'Enter');
  await settle();
  assert.deepEqual(siteEdits(), []);
  assert.equal(open, null, 'the editor is gone');
  assert.doesNotMatch(row('RefElevation').textContent ?? '', /123/);
});

it('a coordinate held after its panel was closed is there when the panel opens again', async () => {
  const { enter } = await openSite();
  enter('RefLatitude', '47.5');
  cleanup();
  await arrive();
  assert.deepEqual(messages(), [resolve('properties.georef.site.needsBoth')]);
  assert.deepEqual(siteEdits(), []);

  const reopened = showSite();
  assert.match(reopened.row('RefLatitude').textContent ?? '', /47\.5/);
  reopened.enter('RefLongitude', '8.25');
  assert.deepEqual(new Map(siteEdits()), new Map([[9, [47, 30, 0, 0]], [10, [8, 15, 0, 0]]]));
});

it('a held coordinate survives closing the panel, but not the replacement of its model', async () => {
  const { enter } = await openSite();
  await arrive();
  enter('RefLatitude', '47.5');
  cleanup();
  assert.match(showSite().row('RefLatitude').textContent ?? '', /47\.5/);
  cleanup();
  await replaceModel();
  const replaced = showSite();
  assert.doesNotMatch(replaced.row('RefLatitude').textContent ?? '', /47\.5/);
  replaced.enter('RefLongitude', '8.25');
  assert.deepEqual(siteEdits(), []);
});

it('a coordinate of a closed panel is reported, not held, when its model was replaced', async () => {
  const { enter } = await openSite();
  enter('RefLatitude', '47.5');
  cleanup();
  await replaceModel();
  await arrive();
  assert.deepEqual(messages(), [NOT_SAVED]);
  assert.doesNotMatch(showSite().row('RefLatitude').textContent ?? '', /47\.5/);
});

it('a held coordinate gives way to a location the site got while the panel was closed', async () => {
  const { enter } = await openSite();
  await arrive();
  enter('RefLatitude', '46');
  enter('RefLongitude', '7');
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  assert.deepEqual(siteEdits(), []);
  enter('RefLatitude', '47.5');
  cleanup();
  act(() => useViewerStore.getState().redo('m'));
  await settle();

  const { row, enter: enterAgain } = showSite();
  assert.match(row('RefLatitude').textContent ?? '', /46°/);
  assert.match(row('RefLongitude').textContent ?? '', /7°/);
  enterAgain('RefElevation', '123');
  assert.deepEqual(new Map(siteEdits()), new Map<number, unknown>([[9, [46, 0, 0, 0]], [10, [7, 0, 0, 0]], [11, { real: 123 }]]));
});

it('an elevation held with a coordinate is kept when only the location changed', async () => {
  const { row, enter } = await openSite();
  await arrive();
  enter('RefLatitude', '46');
  enter('RefLongitude', '7');
  act(() => useViewerStore.getState().undo('m'));
  enter('RefLatitude', '47.5');
  enter('RefElevation', '123');
  act(() => useViewerStore.getState().redo('m'));
  await settle();
  assert.match(row('RefLatitude').textContent ?? '', /46°/);
  assert.match(row('RefElevation').textContent ?? '', /123/);
  enter('RefLongitude', '8');
  assert.deepEqual(new Map(siteEdits()), new Map<number, unknown>([[9, [46, 0, 0, 0]], [10, [8, 0, 0, 0]], [11, { real: 123 }]]));
});

const LOCATED = '(46,0,0,0),(7,0,0,0)';

it('coordinates that waited for a located site are one undo step', async () => {
  const { row, enter } = await openSite(LOCATED);
  assert.match(row('RefLatitude').textContent ?? '', /46°/);
  enter('RefLatitude', '47');
  enter('RefLongitude', '8');
  await arrive();
  assert.deepEqual(new Map(siteEdits()), new Map([[9, [47, 0, 0, 0]], [10, [8, 0, 0, 0]]]));
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  assert.deepEqual(siteEdits(), []);
  assert.match(row('RefLatitude').textContent ?? '', /46°/);
  assert.match(row('RefLongitude').textContent ?? '', /7°/);
});

it('coordinates that waited are all refused when one of them is invalid', async () => {
  const { row, enter } = await openSite(LOCATED);
  enter('RefLatitude', '47');
  enter('RefLongitude', '181');
  await arrive();
  assert.deepEqual(siteEdits(), []);
  assert.match(row('RefLatitude').textContent ?? '', /46°/);
  assert.match(row('RefLongitude').textContent ?? '', /7°/);
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /The site location was not written/);
});

it('a held site coordinate stays discarded after Redo and a second Undo while the panel was closed (#15338)', async () => {
  const { enter } = await openSite();
  await arrive();
  enter('RefLatitude', '46');
  enter('RefLongitude', '7');
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  enter('RefLatitude', '47.5');
  cleanup();
  act(() => useViewerStore.getState().redo('m'));
  act(() => useViewerStore.getState().undo('m'));
  await settle();

  const { row, enter: enterAgain } = showSite();
  assert.doesNotMatch(row('RefLatitude').textContent ?? '', /47\.5/, 'superseded held latitude must not return');
  enterAgain('RefLongitude', '8');
  assert.deepEqual(siteEdits(), [], 'entering only longitude must not combine with discarded latitude');
  assert.deepEqual(messages().slice(-1), [resolve('properties.georef.site.needsBoth')]);
});

it('a held elevation survives Redo and a second Undo while a superseded held coordinate stays discarded (#15338)', async () => {
  const { enter } = await openSite();
  await arrive();
  enter('RefLatitude', '46');
  enter('RefLongitude', '7');
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  enter('RefLatitude', '47.5');
  enter('RefElevation', '123');
  cleanup();
  act(() => useViewerStore.getState().redo('m'));
  act(() => useViewerStore.getState().undo('m'));
  await settle();

  const { row } = showSite();
  assert.doesNotMatch(row('RefLatitude').textContent ?? '', /47\.5/, 'superseded latitude stays discarded');
  assert.match(row('RefElevation').textContent ?? '', /123/, 'untouched elevation remains held');
});

async function openGeorefPanel(georef: Parameters<typeof GeoreferencingPanel>[0]['georef']) {
  markMapWebglUnsupported('probe_no_context');
  await seed();
  const ui = render(<GeoreferencingPanel georef={georef} modelId="m" schemaVersion="IFC4" enableEditing lengthUnitScale={1} />);
  const row = (label: string) => {
    const found = [...ui.querySelectorAll('span')].find((s) => s.textContent === label || s.textContent === `*${label}`)?.closest('div.flex');
    assert.ok(found, label);
    return found;
  };
  const enter = (label: string, value: string) => {
    const btn = row(label).querySelector('button');
    assert.ok(btn, `${label} edit button`);
    click(btn);
    const input = row(label).querySelector('input');
    assert.ok(input, `${label} input`);
    type(input, value);
    press(input, 'Enter');
  };
  return { ui, row, enter };
}

const EXISTING_GEOREF = {
  hasGeoreference: true as const,
  projectedCRS: { id: 1, name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 },
  mapConversion: {
    id: 2, sourceCRS: 1, targetCRS: 1,
    eastings: 0, northings: 0, orthogonalHeight: 0,
    xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
  },
};

it('two waiting edits to the same georeference field keep separate undo steps (#15338)', async () => {
  const { enter } = await openGeorefPanel(EXISTING_GEOREF);
  await choose(resolve('properties.georef.coordinateOperationHeading'));
  enter('Eastings', '10');
  enter('Eastings', '20');
  assert.equal(useViewerStore.getState().georefMutations.size, 0, 'both edits wait for runtime');

  await arrive();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.eastings, 20);
  act(() => useViewerStore.getState().undo('m'));
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.eastings, 10, 'first Undo restores the first waiting edit');
  act(() => useViewerStore.getState().undo('m'));
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.eastings ?? 0, 0, 'second Undo restores the original value');
});

it('two waiting grid-north angle edits keep separate undo steps (#15338)', async () => {
  const { enter } = await openGeorefPanel(EXISTING_GEOREF);
  await choose(resolve('properties.georef.coordinateOperationHeading'));
  const angleLabel = resolve('properties.georef.angleToGridNorth');
  enter(angleLabel, '30');
  enter(angleLabel, '60');

  await arrive();
  const after = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.ok(after && Math.abs((after.xAxisOrdinate ?? 0) - Math.sin(Math.PI / 3)) < 1e-6);

  act(() => useViewerStore.getState().undo('m'));
  const middle = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.ok(middle && Math.abs((middle.xAxisOrdinate ?? 0) - Math.sin(Math.PI / 6)) < 1e-6, 'first Undo restores 30°');

  act(() => useViewerStore.getState().undo('m'));
  const original = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.ok(Math.abs((original?.xAxisOrdinate ?? 0) - 0) < 1e-6, 'second Undo restores 0°');
});

it('a waiting EPSG selection or Add Coordinates does not overwrite a position saved while loading (#15338)', async () => {
  const crsOnly = {
    hasGeoreference: true as const,
    projectedCRS: { id: 1, name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 },
  };
  await openGeorefPanel(crsOnly);
  // Queue a position write first (as a map pick arriving before EPSG / default init runs).
  withGeorefMutationRuntime('m', ((k: string) => k) as never, () => {
    const s = useViewerStore.getState();
    s.enterModelWorkspace({ modelId: 'm', startIn3D: true });
    s.setGeorefFields('m', 'mapConversion', [
      { field: 'eastings', value: 500 },
      { field: 'northings', value: 600 },
    ]);
  });
  // Now select a CRS and click Add Coordinates while the runtime is still loading.
  await choose(resolve('properties.georef.epsgButton'));
  await choose('3857');
  await choose(resolve('properties.georef.addCoordinates'));

  await arrive();
  const conv = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.equal(conv?.eastings, 500, 'saved eastings must not be overwritten with 0');
  assert.equal(conv?.northings, 600, 'saved northings must not be overwritten with 0');
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.projectedCRS?.name, 'EPSG:3857');
});

it('a georeference panel edit reports an error when the authoring runtime fails to load (#15338)', async () => {
  const { enter } = await openGeorefPanel(EXISTING_GEOREF);
  await choose(resolve('properties.georef.coordinateOperationHeading'));
  enter('Eastings', '10');
  await failToLoad();
  assert.deepEqual(messages(), [NOT_SAVED]);
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
});

it('a diagnosis fix that waited outside Edit mode enters it once the runtime is there (#15363)', async () => {
  seedGeorefModel(await georefCheckFixture('height-in-millimetres'));
  useViewerStore.setState({ editEnabled: false, workspaceMode: 'view' });
  const ui = render(<GeorefDiagnosisSection modelId="m" editable shownInPanel={{ doubleGeoref: false, scaleMismatch: false }} />);
  await waitFor(() => /1 warning/.test(ui.textContent ?? ''), 'the check finishes');
  await choose(resolve('properties.georef.check.heading'));
  await choose(resolve('properties.georef.check.applyFix'));
  assertUntouched();
  await arrive();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight, 540);
  assert.equal(useViewerStore.getState().workspaceMode, 'model');
});
