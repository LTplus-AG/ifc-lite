/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A chart filtered by a custom grouping follows edits to the Lens that defines the grouping. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { ChartSourceFilter, ChartSpec } from '@ifc-lite/charts';
import { Rule } from '@ifc-lite/rules';
import { useViewerStore } from '@/store';
import { FACADE, and, facadeModel, lensRule } from '@/test/facade-grouping-fixture';
import { cleanup, render, waitFor } from '@/test/render';
import { useChartSourceFilters, type ChartSourceFilters } from './useChartSourceFilters';

const original = useViewerStore.getState();
beforeEach(async () => {
  const model = await facadeModel();
  act(() => useViewerStore.setState({ models: new Map([[model.id, model]]), activeModelId: model.id,
    mutationViews: new Map(), mutationVersion: 0 }));
  act(() => { assert.ok(useViewerStore.getState().createLens(FACADE).ok); });
});
afterEach(() => { cleanup(); act(() => useViewerStore.setState(original, true)); localStorage.clear(); });

const chartWith = (filter: ChartSourceFilter): ChartSpec =>
  ({ id: 'c', title: 'C', source: 'elements', type: 'bar', dimension: 'Class', measure: { agg: 'count' }, filter });

function mount(filter: ChartSourceFilter) {
  const charts = [chartWith(filter)];
  let latest: ChartSourceFilters = new Map();
  function Probe() { latest = useChartSourceFilters(charts); return null; }
  render(<Probe />);
  return {
    filters: () => latest,
    ids: () => { const state = [...latest.values()][0]; return state?.status === 'ok' ? [...state.ids].sort().join() : state?.status; },
  };
}
const widenExterior = () => act(() => { assert.ok(useViewerStore.getState().updateLens(FACADE.id, {
  rules: [lensRule('r1', 'Exterior', [and(Rule.name('startsWith', 'W-'))])] }).ok); });

test('a chart filtered by a grouping rescans when its Lens is edited or deleted', async () => {
  const chart = mount({ selector: '', groups: [and(Rule.customGrouping({ name: 'Facade' }, 'in', ['Exterior']))] });
  await waitFor(() => chart.ids() === '101', 'the first scan');
  widenExterior();
  await waitFor(() => chart.ids() !== 'resolving', 'the scan after the edit');
  assert.equal(chart.ids(), '101,102,103');
  act(() => { assert.ok(useViewerStore.getState().deleteLens(FACADE.id).ok); });
  await waitFor(() => chart.ids() !== 'resolving', 'the scan after the deletion');
  assert.equal(chart.ids(), '');
});

test('a chart without a grouping does not rescan on a Lens edit', async () => {
  const chart = mount({ selector: '', groups: [and(Rule.name('startsWith', 'W-Int'))] });
  await waitFor(() => chart.ids() === '102,103', 'the first scan');
  const before = chart.filters();
  widenExterior();
  assert.equal(chart.filters(), before);
});
