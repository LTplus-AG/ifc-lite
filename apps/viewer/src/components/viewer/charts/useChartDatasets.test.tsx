/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { elementFieldColumnId, type ChartDataset, type ChartScope, type ElementFieldBinding } from '@ifc-lite/charts';
import { IfcParser } from '@ifc-lite/parser';
import { Renderer } from '@ifc-lite/renderer/core';
import { chartElementFields } from '@/lib/charts/chart-fields';
import { modelOverviewDashboard, newChartSpec } from '@/lib/charts/presets';
import { coverSheetDocument } from '@/lib/document/presets';
import type { DocumentSpec } from '@/lib/document/types';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore, type ViewerState } from '@/store';
import { cleanup, render, renderCommits } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { useDocumentData } from '../document/useDocumentData';
import { useChartDatasets } from './useChartDatasets';

const initial = useViewerStore.getState();
const modelId = 'wall';
const wallId = 1222;
const name = { kind: 'attribute', attributeName: 'Name', valueKind: 'category' } as const;
const description = { ...name, attributeName: 'Description' };
const tag = { ...name, attributeName: 'Tag' };
const all = { kind: 'all' } as const;
const sample = new URL('../../../../public/samples/hello-wall.ifc', import.meta.url);

beforeEach(async () => {
  const bytes = await readFile(sample);
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const model = { ...fixtureModel(modelId), ifcDataStore: store, maxExpressId: 2000 };
  act(() => useViewerStore.setState({ models: new Map([[modelId, model]]), activeModelId: modelId, ifcDataStore: store, mutationVersion: 0 }));
});

afterEach(() => {
  cleanup();
  setGlobalRendererRef(null);
  act(() => useViewerStore.setState(initial, true));
  localStorage.clear();
});

test('#15259 editing a report heading keeps the chart without walking the entities again', (t) => {
  const store = useViewerStore.getState().ifcDataStore;
  assert.ok(store);
  const reads = t.mock.method(store.entities, 'getName');
  const document = coverSheetDocument();
  const chart = newChartSpec({ elementField: name, dimension: elementFieldColumnId(name) });
  const heading = document.blocks.find((block) => block.kind === 'text' && block.style === 'heading');
  assert.ok(heading?.kind === 'text');
  document.blocks = [heading, { id: 'chart', kind: 'chart', chart, snapshot: false }];
  let aggregation: ReturnType<typeof useDocumentData>['aggregations'] = new Map();
  function Probe({ spec }: { spec: DocumentSpec }) {
    aggregation = useDocumentData(spec).aggregations;
    return null;
  }

  const view = renderCommits(<Probe spec={document} />, () => aggregation.get('chart'));
  const before = aggregation.get('chart');
  assert.ok(before?.categories.some((bucket) => bucket.ids.includes(wallId)));
  assert.ok(reads.mock.callCount() > 0);
  reads.mock.resetCalls();
  const edited = { ...document, blocks: [{ ...heading, text: 'Site and buildings' }, document.blocks[1]] };
  assert.deepEqual(view.rerender(<Probe spec={edited} />), [before]);
  assert.equal(reads.mock.callCount(), 0);
});

function mountDashboard(scope: ChartScope) {
  const dashboard = modelOverviewDashboard();
  const chart = newChartSpec({ id: dashboard.charts[0].id, elementField: name, dimension: elementFieldColumnId(name) });
  act(() => { useViewerStore.getState().upsertDashboard({ ...dashboard, scope, charts: [chart], layout: dashboard.layout.slice(0, 1) }); });
  let latest: ChartDataset;
  function Probe() {
    const current = useViewerStore((state) => state.dashboards[0]);
    latest = useChartDatasets(current.scope, chartElementFields(current.charts)).elements;
    return null;
  }
  render(<Probe />);
  return {
    current: () => latest,
    save: () => act(() => {
      const state = useViewerStore.getState();
      state.upsertDashboard({ ...state.dashboards[0], charts: [{ ...chart, title: 'By Name', elementField: { ...name } }] });
    }),
  };
}

test('#15259 saving a dashboard chart with unchanged fields keeps the elements dataset', () => {
  const dashboard = mountDashboard(all);
  const before = dashboard.current();
  assert.ok(before.rows.length);
  dashboard.save();
  assert.ok(dashboard.current() === before, 'the chart save rebuilt the elements dataset');
});

function mountDataset(scope: ChartScope, fields: readonly ElementFieldBinding[]) {
  let latest: ChartDataset;
  function Probe(props: { fields: readonly ElementFieldBinding[] }) {
    latest = useChartDatasets(scope, props.fields).elements;
    return null;
  }
  return {
    ...renderCommits(<Probe fields={fields} />, () => latest),
    current: () => latest,
    withFields: (next: readonly ElementFieldBinding[]) => <Probe fields={next} />,
  };
}

function installInstanceScene(mock: TestContext['mock'], ids: Set<number>) {
  // Supply the occurrence inventory without a GPU upload. Geometry revisions
  // and notifications still come from the real renderer scene.
  const renderer = new Renderer(document.createElement('canvas'));
  const scene = renderer.getScene();
  mock.method(scene, 'getInstancedEntityCount', () => ids.size);
  mock.method(scene, 'getInstancedEntityIds', () => ids.values());
  setGlobalRendererRef({ current: renderer });
  useViewerStore.setState({ hasTypeGeometry: true, typeViewMode: 'model' });
  return scene;
}

test('#15259 a visible dashboard follows the Model and Types views before a save', (t) => {
  installInstanceScene(t.mock, new Set([wallId]));
  const dashboard = mountDashboard({ kind: 'visible' });
  assert.deepEqual(dashboard.current().rows.map((row) => row.ids), [[wallId]]);

  act(() => useViewerStore.getState().setTypeViewMode('types'));
  assert.equal(dashboard.current().rows.length, 0, 'Types view hides the instance before the next save');
  const types = dashboard.current();
  dashboard.save();
  assert.ok(dashboard.current() === types, 'the chart save rebuilt the elements dataset');

  act(() => useViewerStore.getState().setHasTypeGeometry(false));
  assert.deepEqual(dashboard.current().rows.map((row) => row.ids), [[wallId]]);
});

test('#15259 a visible dashboard includes late instances on the scene change event', async (t) => {
  const ids = new Set<number>();
  const scene = installInstanceScene(t.mock, ids);
  scene.setInstancedVisible(false);
  const dashboard = mountDashboard({ kind: 'visible' });
  const allRows = mountDataset(all, [name]);
  const basketRows = mountDataset({ kind: 'basket' }, [name]);
  const allBefore = allRows.current();
  const basketBefore = basketRows.current();
  assert.equal(dashboard.current().rows.length, 0);

  await act(async () => {
    ids.add(wallId);
    scene.setInstancedVisible(true);
  });
  assert.deepEqual(dashboard.current().rows.map((row) => row.ids), [[wallId]], 'the scene event updates the dashboard before the next save');
  assert.ok(allRows.current() === allBefore);
  assert.ok(basketRows.current() === basketBefore);
  const populated = dashboard.current();
  dashboard.save();
  assert.ok(dashboard.current() === populated, 'the chart save rebuilt the elements dataset');

  act(() => useViewerStore.getState().setTypeViewMode('types'));
  assert.equal(dashboard.current().rows.length, 0);
  assert.ok(allRows.current() === allBefore);
  assert.ok(basketRows.current() === basketBefore);
});

for (const [kind, next] of [
  ['added', [name, description, tag]],
  ['removed', [name]],
  ['reordered', [description, name]],
  ['new unit', [{ ...name, unit: 'mm' }, description]],
  ['new value kind', [{ ...name, valueKind: 'number' }, description]],
  ['new declared type', [{ ...name, dataType: 'IFCTEXT' }, description]],
] as const satisfies ReadonlyArray<readonly [string, readonly ElementFieldBinding[]]>) {
  test(`#15259 a binding change rebuilds the elements dataset: ${kind}`, () => {
    const view = mountDataset(all, [name, description]);
    const before = view.current();
    assert.ok(before?.rows.length);
    const [after] = view.rerender(view.withFields(next));
    assert.ok(after);
    assert.notStrictEqual(after, before);
    assert.deepEqual(after.columns.slice(4).map((column) => column.id), next.map(elementFieldColumnId));
  });
}

const changes: { kind: string; scope?: ChartScope; patch: (state: ViewerState) => Partial<ViewerState> }[] = [
  { kind: 'loaded models', patch: () => ({ models: new Map() }) },
  { kind: 'active model', patch: () => ({ activeModelId: null }) },
  { kind: 'mutation version', patch: (state) => ({ mutationVersion: state.mutationVersion + 1 }) },
  { kind: 'unit overrides', patch: () => ({ unitDisplayOverrides: { length: 'mm' } }) },
  { kind: 'basket', scope: { kind: 'basket' }, patch: () => ({ pinboardEntities: new Set([modelId + ':' + wallId]) }) },
  { kind: 'visibility', scope: { kind: 'visible' }, patch: () => ({ hiddenEntities: new Set([wallId]) }) },
];

for (const { kind, scope = all, patch } of changes) {
  test(`#15259 a store change rebuilds the elements dataset: ${kind}`, () => {
    const view = mountDataset(scope, [name, description]);
    const before = view.current();
    const [after] = view.during(() => {
      useViewerStore.setState(patch(useViewerStore.getState()));
      // Before the next input, the settled store releases the edit revision to the panels.
      if (kind === 'mutation version') window.dispatchEvent(new window.Event('keydown'));
    });
    assert.ok(after);
    assert.notStrictEqual(after, before);
    if (kind === 'loaded models') assert.equal(after.rows.length, 0);
    if (kind === 'basket') assert.deepEqual(after.rows.map((row) => row.ids), [[wallId]]);
    if (kind === 'visibility') assert.ok(!after.rows.some((row) => Array.from(row.ids).includes(wallId)));
  });
}
