/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { readFileSync } from 'node:fs';
import { initSync } from '@ifc-lite/wasm/solar';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, lazy } from 'react';
import { Results } from './Results';
import { captureAnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { resetFeaturesForTest } from '@/lib/features';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useAnalysisHost, type ResolvedSite } from '@/lib/solar-analysis/host';
import { emptySurroundings, installSolarWorker } from '@/test/solar-worker-fixture';
import { clearStudy, updateStudy, useAnalysis } from '@/lib/solar-analysis/session';
import type { Study } from '@/lib/solar-analysis/types';
import { toGlobalIdFromModels, useViewerStore } from '@/store';
import { studyShadowsEnabled } from '@/store/slices/solarSlice';
import { resolve } from '@/i18n/registry';
import { __resetStaleDeploymentForTests, reportStaleDeployment } from '@/lib/stale-deployment';
import { IDBFactory } from 'fake-indexeddb';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { deleteStudy, loadStudy, saveStudy } from '@/lib/solar-analysis/library';
import { useLibrary } from '@/lib/solar-analysis/library-actions';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { SolarChunkBoundary } from '../SolarChunkBoundary';
import { SolarToolbar } from '../solar/SolarToolbar';
import { PanelEditor } from './PanelEditor';
import SolarMap, { latestPick, pickSolarCell } from './SolarMap';
import { Library } from './Library';
import { Setup } from './Setup';
import { SolarStudyControls } from '../solar/SolarStudyControls';
import { Surroundings } from './Surroundings';

const site: ResolvedSite = {
  latitude: 47, longitude: 8, zone: 'Europe/Zurich', north: [0, 0, -1], east: [1, 0, 0],
  assumed: false, projected: false,
};

function roofStudy(): Study {
  return {
    version: 1, name: 'Roof', created: '2026-06-21', options: { site, year: 2026, month: 6, step: 1, minutes: 10 },
    models: ['roof'], fingerprint: '', viewpoint: null, metric: 'hours', active: 'face',
    faces: [{
      key: 'face', id: 7, model: 'roof', guid: '', name: 'Roof', origin: [0, 0, 0],
      u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0], width: 1.5, height: 1.5, nx: 2, ny: 2,
      areas: [1, 0.5, 0.5, 0.25], triangles: [0, 0, 0, 1.5, 1.5, 1.5, 0, 0, 1.5, 1.5, 1.5, 0],
      values: { hours: [1, 1, 1, 1], shadow: [0, 0, 0, 0], ac: [1, 1, 1, 1] },
    }],
    spec: { width: 0.1, height: 0.1, watts: 100, count: 1, margin: 0, gap: 0 },
    placements: [], excluded: [], pinned: [],
  };
}

/** A missing chunk says so. The reload is offered only once a newer version is known (#14702). */
function assertMissingChunkRecovery(root: HTMLElement) {
  const alert = root.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.ok(alert.textContent?.includes(resolve('viewerShell.missingFile.message')));
  assert.equal(alert.querySelector('button'), null);
  act(() => reportStaleDeployment());
  assert.ok(button(root, 'Reload'));
}

function button(root: HTMLElement, label: string) {
  return [...root.querySelectorAll('button')].find(element => element.textContent?.trim() === label);
}

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  useViewerStore.setState(useViewerStore.getInitialState(), true);
  useAnalysis.setState(useAnalysis.getInitialState(), true);
  useLibrary.setState(useLibrary.getInitialState(), true);
  useAnalysisHost.setState(useAnalysisHost.getInitialState(), true);
  modelIndices(useViewerStore.getState().models);
});

test('#13846 blocks surroundings acquisition when third-party access is disabled', () => {
  useAnalysis.setState({ error: 'Preserve the current session' });
  const root = render(<Surroundings site={site} />);
  const load = button(root, 'Load surroundings');
  assert.ok(load);

  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  click(load);
  assert.equal(useAnalysis.getState().error, 'Preserve the current session');
  assert.equal(Boolean(button(root, 'Load surroundings')), false);
  assert.equal(Boolean(root.querySelector('input[type=file]')), false);
  act(() => resetFeaturesForTest());
  assert.equal(Boolean(button(root, 'Load surroundings')), true);
  assert.equal(Boolean(root.querySelector('input[type=file]')), true);
});

function surroundingsContext(): NonNullable<Study['context']> {
  const grid = { size: 3, step: 50, heights: Array(9).fill(0) };
  return {
    count: 0, estimated: 0, duplicates: 0, observerHeight: 0, horizon: [],
    snapshot: { ...site, acquired: '2026-06-21', hash: 'abc', osm: '{"elements":[]}',
      terrain: { near: grid, far: grid, elevation: 0, attribution: '' },
      settings: { origin: [-10, 0, 0], radius: 500, terrainRadius: 2000, horizonRadius: 50000, excluded: [], overrides: {} } },
  };
}

test('#13857 cancelled and failed refreshes keep the previous surroundings available for review', async t => {
  useViewerStore.setState(fixtureModels(fixtureModel('roof')));
  useAnalysisHost.setState({ site });
  const { snapshot } = surroundingsContext();
  useAnalysis.setState({ snapshot });
  let rejectDownload!: (error: Error) => void;
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((_, reject) => { rejectDownload = reject; }));
  const root = render(<Setup />);
  for (const cancel of [true, false]) {
    click(button(root, 'Refresh surroundings')!);
    assert.equal(useAnalysis.getState().snapshot, snapshot);
    assert.equal(button(root, 'Review surfaces')?.disabled, true);
    if (cancel) click(button(root, 'Cancel download')!);
    await act(async () => { rejectDownload(new Error('Provider offline')); });
    assert.equal(useAnalysis.getState().error, cancel ? '' : 'Provider offline');
    assert.equal(useAnalysis.getState().snapshot, snapshot);
    assert.equal(button(root, 'Review surfaces')?.disabled, false);
  }
});

test('#13857 revoking third-party access aborts an active surroundings download', async t => {
  const signals: AbortSignal[] = [];
  let rejectRequest!: (error: Error) => void;
  t.mock.method(globalThis, 'fetch', (_url: URL, options: RequestInit) => {
    assert.ok(options.signal);
    signals.push(options.signal);
    return new Promise<Response>((_, reject) => { rejectRequest = reject; });
  });
  const root = render(<Surroundings site={site} />);
  click(button(root, 'Load surroundings')!);
  assert.equal(signals[0].aborted, false);
  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  assert.equal(signals[0].aborted, true);
  assert.equal(root.querySelector('fieldset')?.disabled, false);
  act(() => resetFeaturesForTest());
  await act(async () => { rejectRequest(new Error('Late failure after revocation')); });
  assert.equal(useAnalysis.getState().error, '');
  assert.equal(useAnalysis.getState().snapshot, null);
});

test('#13857 re-enabling third-party access downloads buildings when the picker is empty', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(String(url));
    throw new Error('Stop after identifying the source');
  });
  const root = render(<Surroundings site={site} />);
  const input = root.querySelector<HTMLInputElement>('input[type=file]');
  assert.ok(input);
  Object.defineProperty(input, 'files', { value: [new File(['invalid'], 'old.json')] });
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  act(() => resetFeaturesForTest());
  assert.equal(root.querySelector<HTMLInputElement>('input[type=file]')?.files?.length, 0);
  await act(async () => { click(button(root, 'Load surroundings')!); });
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]).hostname, 'overpass-api.de');
});

test('#13857 matches a solar cell against the renderer entity and its model', () => {
  const study = roofStudy();
  const roof = study.faces[0];
  const entity = { expressId: roof.id, type: 'IfcRoof' };
  const single = fixtureModels(fixtureModel(roof.model, { entities: [entity] }));
  useViewerStore.setState(single);
  const worldXYZ = {x:1.25,y:0,z:0.5};
  // #13857 an unstudied upper roof shares this IFC entity.
  assert.equal(pickSolarCell(study, { expressId: roof.id, worldXYZ:{...worldXYZ,y:3} }, modelIndices(single.models)), undefined);
  assert.equal(pickSolarCell(study, { expressId: roof.id }, modelIndices(single.models)), undefined);
  assert.deepEqual(pickSolarCell(study,
    { expressId: roof.id, worldXYZ }, modelIndices(single.models)), { key: roof.key, cell: 1, pick: { x: 1.25, y: 0.5 } });

  const federation = fixtureModels(
    fixtureModel('other', { entities: [entity] }),
    fixtureModel(roof.model, { idOffset: 1_000_000, entities: [entity] }),
  );
  useViewerStore.setState(federation);
  roof.id = toGlobalIdFromModels(federation.models, roof.model, entity.expressId);
  const indices = modelIndices(federation.models);
  const pick = (expressId: number, model: string) => pickSolarCell(study,
    { expressId, worldXYZ, modelIndex: indices.get(model) }, indices);
  assert.deepEqual(pick(roof.id, roof.model), { key: roof.key, cell: 1, pick: { x: 1.25, y: 0.5 } });
  roof.cellSize = 1;
  study.options.step = 0.5;
  assert.deepEqual(pick(roof.id, roof.model), { key: roof.key, cell: 1, pick: { x: 1.25, y: 0.5 } });
  assert.equal(pick(roof.id, 'other'), undefined);
  assert.equal(pick(entity.expressId, roof.model), undefined);
});

test('#13857 uses the study step to find a module at a clipped cell centre on older studies', () => {
  const study = roofStudy();
  study.placements = [{ key: study.active, x: 1.2, y: 0.45, width: 0.1, height: 0.1, energy: 1 }];
  useAnalysis.setState({ study, cell: 1 });
  const root = render(<PanelEditor study={study} />);
  assert.equal(button(root, 'Remove')?.disabled, false);
});

test('#13857 revoking solar analysis removes the heatmap and restores playback', () => {
  useViewerStore.setState({ solarEnabled: true });
  useAnalysis.setState({ study: roofStudy(), stamp: captureAnalysisStamp() });
  useAnalysisHost.setState({ showing: true, site });
  const root = render(<SolarMap toolbar={<SolarToolbar />} />);
  assert.ok(button(root, 'Hide heatmap'));
  act(() => resetFeaturesForTest({ default: 'all', disable: ['check.solar'] }));
  assert.ok(!button(root, 'Hide heatmap'));
  assert.ok(root.querySelector('[aria-label="Play sweep"]'));
  assert.equal(useAnalysisHost.getState().showing, false);
  act(() => resetFeaturesForTest());
  assert.ok(!button(root, 'Hide heatmap'));
});

test('#13857 heatmap follows Cesium availability while enabled', async () => {
  const { cesiumEnabled, cesiumAvailable } = useViewerStore.getState();
  try {
    useViewerStore.setState({ cesiumEnabled: true, cesiumAvailable: false });
    useAnalysis.setState({ study: roofStudy(), stamp: captureAnalysisStamp() });
    useAnalysisHost.setState({ showing: true, site });
    const root = render(<SolarMap toolbar={null} />);
    assert.ok(button(root, 'Hide heatmap'));
    assert.doesNotMatch(root.textContent ?? '', /3D overlay is unavailable/);
    useViewerStore.setState({ cesiumAvailable: true });
    await settle();
    assert.match(root.textContent ?? '', /3D overlay is unavailable/);
  } finally {
    useViewerStore.setState({ cesiumEnabled, cesiumAvailable });
  }
});

test('#13857 restores sun-study playback controls when an open heatmap becomes stale', async () => {
  useViewerStore.setState({ solarEnabled: true });
  useAnalysis.setState({ study: roofStudy(), stamp: captureAnalysisStamp() });
  useAnalysisHost.setState({ showing: true, site });
  const root = render(<SolarMap toolbar={<SolarToolbar />} />);
  assert.ok(button(root, 'Hide heatmap'));
  assert.ok(!root.querySelector('[aria-label="Play sweep"]'));

  const version = useViewerStore.getState().mutationVersion + 1;
  useViewerStore.setState({ mutationVersion: version });
  await settle();
  assert.equal(useViewerStore.getState().mutationVersion, version);
  assert.ok(!button(root, 'Hide heatmap'));
  assert.ok(root.querySelector('[aria-label="Play sweep"]'));
});

test('#13857 a cell pick supersedes a dropdown module selection', () => {
  const study = roofStudy();
  study.placements = [0.45, 1.2].map(x => ({ key: study.active, x, y: 0.45, width: 0.1, height: 0.1, energy: 1 }));
  useAnalysis.setState({ study, cell: 1 });
  const root = render(<PanelEditor study={study} />);
  const picker = root.querySelector('[role="combobox"]');
  assert.ok(picker);
  press(picker, 'ArrowDown');
  const [clear, first, second] = document.body.querySelectorAll('[role="option"]');
  assert.ok(clear && first && second);
  const firstLabel = first.textContent?.trim();
  const secondLabel = second.textContent?.trim();
  assert.notEqual(firstLabel, secondLabel);
  press(first, 'Enter');
  assert.equal(useAnalysis.getState().cell, null);
  assert.equal(picker.textContent?.trim(), firstLabel);
  act(() => useAnalysis.setState({ cell: 1 }));
  assert.equal(picker.textContent?.trim(), secondLabel);
});

test('#13857 comparison requires matching effective cell sizes', () => {
  const study = roofStudy(), compare = roofStudy();
  compare.name = 'Other roof grid';
  compare.faces[0].cellSize = 0.8;
  useAnalysis.setState({ study, compare, cell: 1 });
  const root = render(<Results study={study} stale={false} />);
  assert.doesNotMatch(root.textContent ?? '', /Other roof grid/);
  const wider = { ...study.faces[0], nx: study.faces[0].nx + 1 };
  act(() => useAnalysis.setState({ compare: { ...compare, faces: [wider] } }));
  assert.doesNotMatch(root.textContent ?? '', /Other roof grid/);
  act(() => useAnalysis.setState({ compare: { ...compare, faces: study.faces } }));
  assert.match(root.textContent ?? '', /Other roof grid/);
});

test('#13857 arrow navigation respects rows and switching roofs clears the inspected cell', () => {
  const study = roofStudy();
  study.faces.push({ ...study.faces[0], key: 'second', name: 'Second roof' });
  useAnalysis.setState({ study, cell: 1 });
  const root = render(<Results study={study} stale={false} />);
  const plan = root.querySelector('figure button');
  assert.ok(plan);
  const arrow = (key: string) => act(() => {
    plan.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  arrow('ArrowRight');
  assert.equal(useAnalysis.getState().cell, 1);
  arrow('ArrowUp');
  assert.equal(useAnalysis.getState().cell, 3);
  // Enter and Space activate a button with a zero-detail click.
  act(() => { plan.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); });
  assert.equal(useAnalysis.getState().cell, 3);
  const other = root.querySelector<HTMLButtonElement>('button[title="Second roof"]');
  assert.ok(other);
  click(other);
  assert.equal(useAnalysis.getState().study?.active, 'second');
  assert.equal(useAnalysis.getState().cell, null);
});

test('#13857 unloading the last model keeps the unsaved study and layout', async () => {
  useViewerStore.setState(fixtureModels(fixtureModel('roof')));
  const study = roofStudy();
  study.placements = [{ key: study.active, x: 0, y: 0, width: 1, height: 1, energy: 5 }];
  useAnalysis.setState({ study, stamp: captureAnalysisStamp() });
  useAnalysisHost.setState({ showing: true, site });
  render(<SolarMap toolbar={<SolarToolbar />} />);
  useViewerStore.setState({ models: new Map() });
  await settle();
  assert.equal(useAnalysis.getState().stamp, null);
  assert.equal(useAnalysis.getState().study?.placements[0].energy, 5);
  assert.equal(useAnalysisHost.getState().showing, false);
});

test('#13857 a rejected solar study chunk leaves the viewport mounted with reload recovery', async t => {
  t.after(__resetStaleDeploymentForTests);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const BrokenStudy = lazy(async () => {
    throw new Error('Failed to fetch dynamically imported module: SolarStudyActive.js');
  });
  const root = render(<>
    <canvas />
    <SolarChunkBoundary><BrokenStudy /></SolarChunkBoundary>
  </>);
  const viewport = root.querySelector('canvas');
  assert.ok(viewport);
  await act(async () => { await settle(); });
  assertMissingChunkRecovery(root);
  assert.equal(root.querySelector('canvas'), viewport);
});

test('#13857 map load failures expose recovery with and without the toolbar', t => {
  t.after(__resetStaleDeploymentForTests);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  function BrokenMap(): never {
    throw new Error('Failed to fetch dynamically imported module: SolarMap.js');
  }
  for (const enabled of [true, false]) {
    const root = render(<SolarChunkBoundary toolbar={enabled ? <span>Playback</span> : null}>
      <BrokenMap />
    </SolarChunkBoundary>);
    assertMissingChunkRecovery(root);
    assert.equal(root.textContent?.includes('Playback'), enabled);
    cleanup();
    __resetStaleDeploymentForTests();
  }
});

test('#13857 switching anchors at the same site updates the surroundings origin', () => {
  const zero = { x: 0, y: 0, z: 0 };
  const bounds = { min: zero, max: zero };
  const anchor = (id: string, x: number) => ({
    ...fixtureModel(id), geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0,
      coordinateInfo: { originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: true,
        originShift: { ...zero, x } } },
  });
  useViewerStore.setState({ ...fixtureModels(anchor('a', 10), anchor('b', 35)), anchorModelIdOverride: 'a' });
  const saved = roofStudy();
  saved.context = surroundingsContext();
  useAnalysis.setState({ study: saved });
  const root = render(<Surroundings site={site} />);
  const x = () => root.querySelector<HTMLInputElement>('input[type=number]')!.valueAsNumber;
  assert.equal(x(), -10);
  act(() => useViewerStore.setState({ anchorModelIdOverride: 'b' }));
  assert.equal(x(), -35);
  click(button(root, 'Reuse saved surroundings')!);
  assert.equal(x(), -35);
  assert.equal(useAnalysis.getState().snapshot?.settings.origin[0], -35);
  assert.equal(useAnalysis.getState().snapshot?.settings.radius, 500);
  assert.equal(saved.context.snapshot.settings.origin[0], -10);

  // #13857 ContextReview publishes revisions while the setup form stays mounted.
  const snapshot = useAnalysis.getState().snapshot!;
  const settings = { ...snapshot.settings, excluded: ['way/1'], overrides: { 'way/2': 18 } };
  act(() => useAnalysis.setState({ snapshot: { ...snapshot, settings } }));
  const input = root.querySelector<HTMLInputElement>('input[type=number]')!;
  act(() => {
    input.focus();
    input.value = '-40';
    input.blur();
  });
  assert.deepEqual(useAnalysis.getState().snapshot?.settings, { ...settings, origin: [-40, settings.origin[1], settings.origin[2]] });

  // A committed engineering XYZ translation must move the viewer's Y-up origin.
  act(() => useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['b', {
      translation: [100, 20, 30], locked: false,
    }]])),
  }));
  assert.equal(Boolean(useAnalysis.getState().snapshot), false);
  assert.equal(x(), 65);
  click(button(root, 'Reuse saved surroundings')!);
  assert.deepEqual(useAnalysis.getState().snapshot?.settings.origin, [65, 30, -20]);
});

test('#13857 stale results keep the snapshot save control', () => {
  useAnalysis.setState({ study: roofStudy() });
  assert.equal(Boolean(button(render(<Library stale />), 'Save study and view')), true);
});

test('#13857 cancelling review preserves the local extract', () => {
  useViewerStore.setState(fixtureModels(fixtureModel('roof')));
  useAnalysisHost.setState({ site });
  const root = render(<Setup />);
  const selector = 'input[accept=".json"]';
  const input = root.querySelector<HTMLInputElement>(selector);
  assert.ok(input);
  const file = new File(['{"elements":[]}'], 'local.json');
  Object.defineProperty(input, 'files', { value: [file] });
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  act(() => { useAnalysis.setState({ busy: true, preview: [] }); });
  click(button(root, 'Cancel')!);
  assert.equal(root.querySelector<HTMLInputElement>(selector)?.files?.[0] === file, true);
});

test('#13857 open sunlight controls respond to feature changes', () => {
  useViewerStore.setState({ solarEnabled: true });
  const root = render(<SolarStudyControls />);
  assert.ok(button(root, 'Analyse exposure'));
  act(() => resetFeaturesForTest({ default: 'all', disable: ['check.solar'] }));
  assert.equal(Boolean(button(root, 'Analyse exposure')), false);
});

test('#13382 Space toggles the solar export identifiers once per press', () => {
  useAnalysis.setState({ study: roofStudy() });
  const root = render(<Library stale={false} />);
  const identifiers = root.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(identifiers);
  assert.equal(identifiers.checked, false);
  press(identifiers, ' ');
  assert.equal(identifiers.checked, true);
  press(identifiers, ' ');
  assert.equal(identifiers.checked, false);
});

test('#13857 disabling file exports removes open library actions', () => {
  useAnalysis.setState({ study: roofStudy() });
  const root = render(<Library stale={false} />);
  assert.equal(Boolean(button(root, 'JSON')), true);
  act(() => resetFeaturesForTest({ default: 'all', disable: ['export.files'] }));
  assert.equal(Boolean(button(root, 'JSON')), false);
});

test('#13857 canvas padding cannot select a clipped edge cell', () => {
  const study = roofStudy();
  useAnalysis.setState({ study, cell: null });
  const root = render(<Results study={study} stale={false} />);
  const canvas = root.querySelector('figure canvas');
  assert.ok(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(10, 10, 100, 100);
  const pick = (clientX: number, clientY: number) => act(() => {
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX, clientY }));
  });
  pick(120, 80);
  pick(90, 5);
  assert.equal(useAnalysis.getState().cell, null);
  pick(100, 80);
  assert.equal(useAnalysis.getState().cell, 1);
});

test('#13857 Inspect shadows enables daylight study shadows without changing ordinary scene settings', () => {
  const study = roofStudy();
  useAnalysis.setState({ study });
  useAnalysisHost.setState({ showing: true, site });
  useViewerStore.setState({ solarEnabled: false, solarShowShadows: false, envShadowsEnabled: false });
  const root = render(<Results study={study} stale={false} />);
  click(button(root, 'Inspect shadows')!);
  const state = useViewerStore.getState();
  assert.equal(useAnalysisHost.getState().showing, false);
  assert.equal(state.solarEnabled, true);
  assert.equal(state.envShadowsEnabled, false);
  assert.equal(studyShadowsEnabled({ ...state, solarSunDirection: [0, 1, 0] }, state.envShadowsEnabled), true);
});

test('#13857 Inspect shadows follows Environment availability', () => {
  const study = roofStudy();
  useAnalysis.setState({ study });
  const root = render(<Results study={study} stale={false} />);
  assert.ok(button(root, 'Inspect shadows'));
  act(() => resetFeaturesForTest({ default: 'all', disable: ['view.environment'] }));
  assert.equal(Boolean(button(root, 'Inspect shadows')), false);
});

test('#13857 only the covered half of a triangular cell is selectable', () => {
  const study = roofStudy();
  Object.assign(study.faces[0], { width: 1, height: 1, nx: 1, ny: 1, areas: [0.5],
    triangles: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1], values: { hours: [1], shadow: [0] } });
  useAnalysis.setState({ study, cell: null });
  const root = render(<Results study={study} stale={false} />);
  const canvas = root.querySelector('figure canvas');
  assert.ok(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  const pick = (clientX: number, clientY: number) => act(() => {
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX, clientY }));
  });
  pick(75, 25);
  assert.equal(useAnalysis.getState().cell, null);
  pick(25, 75);
  assert.equal(useAnalysis.getState().cell, 0);
});

test('#13857 rotating north while importing weather keeps the EPW at the same location', async () => {
  initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
  useViewerStore.setState(fixtureModels(fixtureModel('roof')));
  useAnalysisHost.setState({ site });
  const input = render(<Setup />).querySelector<HTMLInputElement>('input[accept=".epw"]');
  assert.ok(input);
  const rows = Array.from({ length: 8760 }, (_, hour) => {
    const date = new Date(Date.UTC(2025, 0, 1, hour));
    return [2025, date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours() + 1, 60, '?',
      ...Array<number>(29).fill(0)].join(',');
  });
  const epw = ['LOCATION,Local Station,,,TMY,0,47,8,1,0', 'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0',
    'GROUND TEMPERATURES,0', 'HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0', 'COMMENTS 1,', 'COMMENTS 2,',
    'DATA PERIODS,1,1,Data,Wednesday,1/1,12/31', ...rows].join('\n');
  Object.defineProperty(input, 'files', { value: [new File([epw], 'local.epw')] });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    useAnalysisHost.setState({ site: { ...site, north: [1, 0, 0], east: [0, 0, 1] } });
  });
  for (let i = 0; input.disabled && i < 50; i++) await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
  assert.equal(useAnalysis.getState().weather?.data.station, 'Local Station', useAnalysis.getState().error);
});

test('#13857 places a module at the clicked point inside a partial cell', () => {
  initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
  const study = roofStudy();
  Object.assign(study.faces[0], { width: 1, height: 1, nx: 1, ny: 1, areas: [0.5],
    triangles: [0, 0, 1, 0, 0, 1], values: { hours: [1], shadow: [0], ac: [100] } });
  useAnalysis.setState({ study, cell: null });
  const root = render(<><Results study={study} stale={false} /><PanelEditor study={study} /></>);
  const canvas = root.querySelector('figure canvas');
  assert.ok(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  act(() => { canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 25, clientY: 75 })); });
  click(button(root, 'Add module')!);
  const panel = useAnalysis.getState().study?.placements[0];
  assert.ok(panel, useAnalysis.getState().error);
  assert.equal(panel.x, 0.2);
  assert.equal(panel.y, 0.2);
});

test('#13857 comparison positions stay pinned through optimisation', () => {
  initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
  const study = roofStudy(), compare = roofStudy();
  compare.placements = [{ key: compare.active, x: 0.37, y: 0.62, width: 0.1, height: 0.1, energy: 99 }];
  useAnalysis.setState({ study, compare });
  function Editor() {
    const current = useAnalysis(s => s.study);
    return current && <PanelEditor study={current} />;
  }
  const root = render(<Editor />);
  click(button(root, 'Use comparison positions')!);
  const copied = useAnalysis.getState().study?.placements;
  assert.equal(copied?.[0]?.x, 0.37, useAnalysis.getState().error);
  act(() => { root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  assert.ok(!useAnalysis.getState().error, useAnalysis.getState().error);
  assert.deepEqual(useAnalysis.getState().study?.placements, copied);
  assert.deepEqual(useAnalysis.getState().study?.pinned, copied);
});

test('#13857 only the latest roof click may update the study, in either completion order', async () => {
  const selected: number[] = [];
  const select = latestPick<number>(cell => selected.push(cell), error => { throw error; });
  let resolve!: (cell: number) => void;
  const first = select(Promise.resolve(1));
  const second = select(new Promise<number>(done => { resolve = done; }));
  await first;
  assert.deepEqual(selected, []);
  resolve(2);
  await second;
  const third = select(new Promise<number>(done => { resolve = done; }));
  await select(Promise.resolve(4));
  resolve(3);
  await third;
  assert.deepEqual(selected, [2, 4]);
});

test('#13857 a roof plan click supersedes a pending 3D pick', async () => {
  const study = roofStudy();
  useAnalysis.setState({ study, cell: null });
  const root = render(<Results study={study} stale={false} />);
  const canvas = root.querySelector('figure canvas');
  assert.ok(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(10, 10, 100, 100);
  const applied: number[] = [];
  const select = latestPick<number>(cell => applied.push(cell), error => { throw error; });
  const pending = select(Promise.resolve(0));
  act(() => { canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 100, clientY: 80 })); });
  await pending;
  assert.equal(useAnalysis.getState().cell, 1);
  assert.deepEqual(applied, []);
});

test('#14190 Clear wins over an open or comparison that is still loading', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const wait = () => act(async () => { for (let i = 0; i < 20; i++) await settle(); });
  try {
    const study = roofStudy();
    study.faces[0].guid = 'roof-guid';
    await saveStudy(study);
    useAnalysis.setState({ study });
    const root = render(<Library stale={false} />);
    const list = root.querySelector('details')!;
    act(() => { list.open = true; list.dispatchEvent(new Event('toggle')); });
    await wait();
    for (const label of ['Open', 'Compare']) {
      act(() => useAnalysis.setState({ study, compare: null }));
      click(button(root, label)!);
      act(() => clearStudy());
      await wait();
      assert.equal(useAnalysis.getState().study, null);
      assert.equal(useAnalysis.getState().compare, null);
      assert.equal(useAnalysis.getState().tab, 'setup');
    }
    click(button(root, 'Open')!);
    await wait();
    assert.equal(useAnalysis.getState().study?.name, study.name, 'a later open still works');
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('#14190 Clear wins at every step after the solver has checked the surroundings', async () => {
  initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  let replied = () => {};
  const restoreWorker = installSolarWorker({ onReply: () => replied() });
  try {
    const study = roofStudy();
    study.faces[0].guid = 'roof-guid';
    const { latitude, longitude } = study.options.site;
    study.weather = { station: 'S', latitude, longitude, offset: 1, distanceKm: 0, hash: 'f'.repeat(64) };
    study.context = emptySurroundings(study.options.site);
    await saveStudy(study);
    useAnalysis.setState({ study: null });
    const root = render(<Library stale={false} />);
    const list = root.querySelector('details')!;
    act(() => { list.open = true; list.dispatchEvent(new Event('toggle')); });
    await act(async () => { for (let i = 0; i < 20; i++) await settle(); });
    // Clear one microtask later each time, until an open finishes before its Clear.
    let opened = false;
    for (let steps = 0; !opened && steps < 100; steps++) {
      const reply = new Promise<void>(resolve => { replied = resolve; });
      click(button(root, 'Open')!);
      await act(async () => {
        await reply;
        for (let i = 0; i < steps; i++) await Promise.resolve();
        opened = useAnalysis.getState().study !== null;
        clearStudy();
        for (let i = 0; i < 20; i++) await settle();
      });
      assert.equal(useAnalysis.getState().study, null, `cleared after ${steps} steps`);
      assert.equal(useAnalysis.getState().error, '');
    }
    assert.ok(opened, 'the last open finished before its Clear');
  } finally {
    restoreWorker();
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

/** A library with its own storage, whose panel can close and open again while the study worker is held. */
async function withLibrary(run: (library: {
  mount: () => Promise<HTMLElement>; wait: () => Promise<void>; hold: () => () => void; slow: Study;
}) => Promise<void>) {
  initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const wait = () => act(async () => { for (let i = 0; i < 20; i++) await settle(); });
  let restoreWorker = installSolarWorker();
  const slow = roofStudy();
  slow.faces[0].guid = 'roof-guid';
  slow.context = emptySurroundings(slow.options.site);
  try {
    await run({
      slow, wait,
      hold() {
        restoreWorker();
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        restoreWorker = installSolarWorker({ hold: () => held });
        return release;
      },
      async mount() {
        cleanup();
        const root = render(<Library stale={false} />);
        const list = root.querySelector('details')!;
        act(() => { list.open = true; list.dispatchEvent(new Event('toggle')); });
        await wait();
        return root;
      },
    });
  } finally {
    restoreWorker();
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
}
const names = (root: HTMLElement) => [...root.querySelectorAll('p[title]')].map(p => p.textContent);
const nameStudy = (root: HTMLElement, name: string) => type(root.querySelector('input')!, name);

test('#14190 a reopened panel waits for the open or comparison that is still loading', async () => {
  await withLibrary(async ({ mount, wait, hold, slow }) => {
    const other = { ...roofStudy(), name: 'Other', faces: slow.faces };
    await saveStudy(slow);
    await saveStudy(other);
    const ask = (root: HTMLElement, name: string, label: string) => {
      const row = [...root.querySelectorAll<HTMLElement>('div')].find(div => div.querySelector(':scope > p')?.textContent === name);
      click(button(row!, label)!);
    };
    for (const label of ['Open', 'Compare']) {
      const release = hold();
      act(() => useAnalysis.setState({ study: other, compare: null }));
      const shown = () => (label === 'Open' ? useAnalysis.getState().study : useAnalysis.getState().compare)?.name;
      ask(await mount(), slow.name, label);
      const root = await mount();
      assert.equal(root.querySelector('fieldset')!.disabled, true, label);
      ask(root, other.name, label);
      release();
      await wait();
      assert.equal(shown(), slow.name, label);
      ask(root, other.name, label);
      await wait();
      assert.equal(shown(), 'Other', label);
      assert.equal(useAnalysis.getState().error, '');
    }
  });
});

test('#14190 studies saved around a reopened panel keep their own names and contents', async () => {
  await withLibrary(async ({ mount, wait, hold, slow }) => {
    const release = hold();
    act(() => useAnalysis.setState({ study: slow }));
    let root = await mount();
    nameStudy(root, 'First');
    click(button(root, 'Save study and view')!);
    root = await mount();
    nameStudy(root, 'Second');
    click(button(root, 'Save study and view')!);
    act(() => updateStudy({ metric: 'shadow' })); // made while the first save is still being checked
    release();
    await wait();
    assert.deepEqual(names(root), ['First']);
    assert.equal(useAnalysis.getState().study?.name, 'First');
    assert.equal(useAnalysis.getState().study?.metric, 'shadow');
    nameStudy(root, 'Second');
    click(button(root, 'Save study and view')!);
    await wait();
    assert.equal((await loadStudy('First')).metric, 'hours');
    assert.equal((await loadStudy('Second')).metric, 'shadow');
    assert.equal(useAnalysis.getState().study?.name, 'Second');
  });
});

test('#14190 a reopened panel shows what a save or delete did after it opened', async () => {
  await withLibrary(async ({ mount, wait, hold, slow }) => {
    const release = hold();
    act(() => useAnalysis.setState({ study: { ...slow, name: 'First' } }));
    click(button(await mount(), 'Save study and view')!);
    let root = await mount();
    assert.deepEqual(names(root), []);
    release();
    await wait();
    assert.deepEqual(names(root), ['First']);
    assert.ok(button(root, 'Replace saved study'));
    // A save queued before the delete keeps the delete waiting too.
    const releaseSave = hold();
    const queued = saveStudy({ ...slow, name: 'Queued' });
    click(button(root, 'Delete')!);
    click(button(root, 'Confirm deletion')!);
    root = await mount();
    assert.deepEqual(names(root), ['First']);
    releaseSave();
    await queued;
    await wait();
    assert.deepEqual(names(root), ['Queued']);
  });
});

test('#14190 a failed save stays visible and keeps the edit in a reopened panel', async () => {
  await withLibrary(async ({ mount, wait, hold, slow }) => {
    await saveStudy(slow);
    hold();
    const workers: { onerror?: (event: { message: string }) => void }[] = [];
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
      onerror?: (event: { message: string }) => void;
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() {}
    } });
    act(() => useAnalysis.setState({ study: { ...slow, metric: 'shadow' } }));
    click(button(await mount(), 'Replace saved study')!);
    const root = await mount();
    click(button(root, 'Open')!);
    await wait();
    assert.equal(workers.length, 1);
    act(() => workers[0].onerror!({ message: 'The check failed.' }));
    await wait();
    assert.equal(workers.length, 1, 'the open was not queued');
    assert.equal(useAnalysis.getState().error, 'The check failed.');
    assert.equal(useAnalysis.getState().study?.metric, 'shadow');
    assert.equal(root.querySelector('fieldset')!.disabled, false);
  });
});

test('#14190 the leap-day note appears only for weather without February 29', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('roof')), solarDateMs: Date.UTC(2024, 5, 21) });
  useAnalysisHost.setState({ site });
  for (const [hours, shown] of [[8760, true], [8784, false]] as const) {
    const values = Array<number>(hours).fill(0);
    useAnalysis.setState({ weather: { site: `${site.latitude}/${site.longitude}`, hash: 'h', data: { station: 'S', latitude: 47, longitude: 8, offset: 1,
      distanceKm: 0, dni: values, dhi: values, ghi: values, temperature: values, wind: values } } });
    assert.equal(/February 29/.test(render(<Setup />).textContent ?? ''), shown, `${hours} hours`);
  }
});

test('#14190 an open that fails after Clear leaves no error behind', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const wait = () => act(async () => { for (let i = 0; i < 20; i++) await settle(); });
  try {
    const study = roofStudy();
    study.faces[0].guid = 'roof-guid';
    await saveStudy(study);
    const root = render(<Library stale={false} />);
    const list = root.querySelector('details')!;
    act(() => { list.open = true; list.dispatchEvent(new Event('toggle')); });
    await wait();
    await deleteStudy(study.name);
    for (const clear of [true, false]) {
      act(() => useAnalysis.setState({ error: '' }));
      click(button(root, 'Open')!);
      if (clear) act(() => clearStudy());
      await wait();
      assert.equal(useAnalysis.getState().error !== '', !clear);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('#14190 a delete that fails after Clear still tells the user', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  const wait = () => act(async () => { for (let i = 0; i < 20; i++) await settle(); });
  try {
    const study = roofStudy();
    study.faces[0].guid = 'roof-guid';
    await saveStudy(study);
    useAnalysis.setState({ study, error: '' });
    const root = render(<Library stale={false} />);
    const list = root.querySelector('details')!;
    act(() => { list.open = true; list.dispatchEvent(new Event('toggle')); });
    await wait();
    click(button(root, 'Delete')!);
    factory.open = () => { throw new Error('Storage is blocked'); };
    click(button(root, 'Confirm deletion')!);
    act(() => clearStudy());
    await wait();
    assert.match(useAnalysis.getState().error, /Storage is blocked/);
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('#14190 a click on a thin roof plan selects the cell drawn there', () => {
  const study = roofStudy();
  // 800 px / 100 m makes the 0.13 m height 1.04 px, drawn on a 2 px canvas.
  Object.assign(study.faces[0], { width: 100, height: 0.13, nx: 1000, ny: 2, cellSize: 0.1, areas: Array(2000).fill(0.01),
    triangles: [0, 0, 100, 0, 100, 0.13, 0, 0, 100, 0.13, 0, 0.13],
    values: { hours: Array(2000).fill(1), shadow: Array(2000).fill(0) } });
  useAnalysis.setState({ study, cell: null });
  const root = render(<Results study={study} stale={false} />);
  const canvas = root.querySelector('figure canvas');
  assert.ok(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 200);
  const pick = (clientY: number) => act(() => {
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 400.4, clientY }));
  });
  pick(50); // empty canvas above the roof
  assert.equal(useAnalysis.getState().cell, null);
  pick(110); // 0.1125 m up: second row
  assert.equal(useAnalysis.getState().cell, 1500);
});
