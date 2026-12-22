/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A filter handed over from outside the search dialog (the Assistant can be in
 * its own window) while another filter still runs must replace that run.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';

installLayout();

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { EntityTableBuilder, StringTable } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { Rule } from '@ifc-lite/rules';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { SearchModalFilter } from './SearchModal.filter.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

type Filter = ReturnType<typeof useViewerStore.getState>['searchFilter'];
const byName = (...names: string[]): Filter =>
  ({ groups: [{ rules: names.map((name) => Rule.name('contains', name)), combinator: 'AND' }], limit: 100_000 });

/** Several evaluation chunks (20,000 entities each), so a run yields before it ends. Only the last wall is "Beta". */
function largeStore(): IfcDataStore {
  const count = 60_000;
  const strings = new StringTable();
  const builder = new EntityTableBuilder(count, strings);
  const ids: number[] = [];
  for (let id = 1; id <= count; id++) {
    builder.add(id, 'IFCWALL', `g${id}`, id === count ? 'Beta' : 'Alpha', '', '', false, false);
    ids.push(id);
  }
  return {
    fileSize: 0, schemaVersion: 'IFC4', entityCount: count, parseTime: 0, source: new Uint8Array(0),
    entityIndex: { byId: new Map(), byType: new Map([['IFCWALL', ids]]) },
    strings, entities: builder.build(),
    properties: { count: 0 }, quantities: { count: 0 }, relationships: { count: 0 },
  } as unknown as IfcDataStore;
}

/** Press Run for "Alpha" and hand over `next` while it is still running. */
async function handOverDuringRun(next: Filter): Promise<void> {
  act(() => useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('model-a'), ifcDataStore: largeStore() }),
    searchFilter: byName('Alpha'), searchFilterResult: null, searchFilterRunning: false,
    searchFilterError: null, searchModalOpen: true,
  }));
  const root = render(<SearchModalFilter />);
  const run = [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Run');
  assert.ok(run);
  click(run);
  assert.equal(useViewerStore.getState().searchFilterRunning, true, 'precondition: the first filter is still running');
  act(() => {
    useViewerStore.getState().setSearchFilter(next);
    useViewerStore.getState().setSearchFilterAutoRunPending(true);
  });
  await waitFor(() => !useViewerStore.getState().searchFilterRunning, 'filtering ends');
}

describe('filter handoff during a run', () => {
  it('runs the new filter instead of publishing the old one under its rules', async () => {
    await handOverDuringRun(byName('Beta'));
    assert.equal(useViewerStore.getState().searchFilterResult?.rows.length, 1);
  });

  it('with no rules left, shows no result of the old filter', async () => {
    await handOverDuringRun(byName());
    // The count, so a failure does not print 59,999 rows.
    assert.equal(useViewerStore.getState().searchFilterResult?.rows.length, undefined);
  });
});
