/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A document table with a custom grouping follows edits to the Lens that defines the grouping. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcTypeEnum } from '@ifc-lite/data';
import type { ListDefinition } from '@ifc-lite/lists';
import { Rule, type FilterGroup } from '@ifc-lite/rules';
import { useViewerStore } from '@/store';
import { blankDocument } from '@/lib/document/presets';
import type { DocumentSpec } from '@/lib/document/types';
import type { TableState } from '@/lib/document/resolve-table';
import { FACADE, and, facadeModel, lensRule } from '@/test/facade-grouping-fixture';
import { cleanup, render, waitFor } from '@/test/render';
import { useDocumentTables } from './useDocumentTables';

const original = useViewerStore.getState();
beforeEach(async () => {
  const model = await facadeModel();
  act(() => useViewerStore.setState({ models: new Map([[model.id, model]]), activeModelId: model.id,
    mutationViews: new Map(), mutationVersion: 0 }));
  act(() => { assert.ok(useViewerStore.getState().createLens(FACADE).ok); });
});
afterEach(() => { cleanup(); act(() => useViewerStore.setState(original, true)); localStorage.clear(); });

const NAME: ListDefinition['columns'][number] = { id: 'name', source: 'attribute', propertyName: 'Name' };
const GROUP: ListDefinition['columns'][number] = { id: 'g', source: 'customGrouping', psetName: FACADE.id, propertyName: 'Facade' };
const list = (columns: ListDefinition['columns'], groups: FilterGroup[] = []): ListDefinition =>
  ({ id: 'l', name: 'L', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], groups, columns });

/** Mounts one table block per list; `rows` reads what a block's table holds. */
function mount(lists: Record<string, ListDefinition>) {
  const document: DocumentSpec = { ...blankDocument(),
    blocks: Object.entries(lists).map(([id, l]) => ({ kind: 'table', id, source: { kind: 'list', list: l } })) };
  let latest: ReadonlyMap<string, TableState> = new Map();
  function Probe() { latest = useDocumentTables(document); return null; }
  render(<Probe />);
  const rows = (id: string): string => {
    const state = latest.get(id);
    if (state?.status !== 'ok' || state.kind === 'validation' || state.kind === 'comparison') return state?.status ?? 'none';
    return state.model.rows.map((row) => row.join('=')).sort().join();
  };
  return { rows, state: (id: string) => latest.get(id) };
}
const settled = (rows: () => string) => waitFor(() => rows() !== 'resolving', 'the list run');
const editFacade = (name: string, prefix: string) => act(() => { assert.ok(useViewerStore.getState().updateLens(FACADE.id, {
  rules: [lensRule('r1', name, [and(Rule.name('startsWith', prefix))])] }).ok); });

test('a grouping column shows the new group name after its Lens is edited', async () => {
  const table = mount({ grouped: list([NAME, GROUP]), plain: list([NAME]) });
  await settled(() => table.rows('grouped'));
  await settled(() => table.rows('plain'));
  assert.equal(table.rows('grouped'), 'W-Ext-1=Exterior,W-Int-1=Interior,W-Int-2=Interior');
  const plain = table.state('plain');
  editFacade('Outside', 'W-');
  await settled(() => table.rows('grouped'));
  assert.equal(table.rows('grouped'), 'W-Ext-1=Outside,W-Int-1=Outside,W-Int-2=Outside');
  assert.equal(table.state('plain'), plain, 'a list without a grouping is not run again');
});

test('a grouping rule selects the new members after its Lens is edited', async () => {
  const table = mount({ scoped: list([NAME], [and(Rule.customGrouping({ name: 'Facade' }, 'in', ['Exterior']))]) });
  await settled(() => table.rows('scoped'));
  assert.equal(table.rows('scoped'), 'W-Ext-1');
  editFacade('Exterior', 'W-Int');
  await settled(() => table.rows('scoped'));
  assert.equal(table.rows('scoped'), 'W-Int-1,W-Int-2');
});
