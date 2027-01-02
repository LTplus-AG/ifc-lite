/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The nested-view column header of the mounted `ListResultsTable`
 * (`ListResultsHeaderRow`): clicking a header sorts and flips direction,
 * multi-level grouping marks each grouped column with its level, sums are
 * marked, and the column menu only exists when the table can write grouping
 * back to the definition.
 */

import '@/test/setup-dom.js';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, StrictMode, useState } from 'react';
import type { ListGrouping, ListResult } from '@ifc-lite/lists';
import { render, cleanup, click, activate, press } from '@/test/render.js';
import { recordListRun } from '@/lib/lists/run-provenance';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { installLayout } from '@/test/dom-layout.js';
import { ListResultsTable } from './ListResultsTable.js';

const result: ListResult = {
  columns: [
    { id: 'storey', source: 'spatial', propertyName: 'Storey', label: 'Storey' },
    { id: 'type', source: 'attribute', propertyName: 'ObjectType', label: 'Type' },
    { id: 'area', source: 'property', psetName: 'Pset_Test', propertyName: 'Area', label: 'Area' },
  ],
  rows: [
    { entityId: 1, modelId: 'm', values: ['L1', 'Slab', 6] },
    { entityId: 2, modelId: 'm', values: ['L2', 'Wall', 4] },
    { entityId: 3, modelId: 'm', values: ['L3', 'Door', 2] },
  ],
  totalCount: 3,
  executionTime: 1,
};

const headerCell = (label: string) => {
  const header = document.body.querySelector('div.sticky.top-0');
  assert.ok(header, 'the nested-view header row renders');
  const span = [...header!.querySelectorAll('span.truncate')].find((s) => s.textContent === label);
  assert.ok(span, `a header for ${label} renders`);
  return span!.closest('div')!;
};
/** The header's sort arrow: 'up', 'down' or null. Primitive, so a failure prints a short diff. */
const sortArrow = (label: string) => {
  const cell = headerCell(label);
  if (cell.querySelector('svg.lucide-arrow-up')) return 'up';
  return cell.querySelector('svg.lucide-arrow-down') ? 'down' : null;
};
/** The header's grouping-level marker label, or null. */
const levelMarker = (label: string) =>
  headerCell(label).querySelector('[aria-label^="grouping level"]')?.getAttribute('aria-label') ?? null;
/** Whether the header is highlighted as the colour-lens column. */
const isColoured = (label: string) => headerCell(label).className.includes('bg-primary/10');
const sortButton = (label: string) => headerCell(label).querySelector('button')!;
/** Opens `label`'s column menu and picks "Colour by this column". */
const colourByColumn = (label: string) => {
  activate(headerCell(label).querySelector<HTMLElement>('[aria-label="Column options"]')!);
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((el) => el.textContent?.includes(resolve('lists.columnMenu.colourByThisColumn')));
  assert.ok(item, 'the column menu offers colour-by');
  click(item!);
};
/** Shows every row: the test store has no models, so "visible only" would show none. */
const showAllRows = () => click(document.body.querySelector<HTMLElement>('[aria-label="Showing visible objects only"]')!);
/** The Type cell of each rendered data row, top to bottom. */
const typeColumn = () => [...document.body.querySelectorAll('button[aria-pressed] > span:nth-child(2)')].map((s) => s.textContent);
/** Renders a table over `initial`; the returned function re-runs it with another result. */
function renderRerunnable(initial: ListResult, onGroupingChange: (next: ListGrouping | undefined) => void = () => {}) {
  let setResult: (next: ListResult) => void = () => {};
  function Rerunnable() {
    const [current, setCurrent] = useState(initial);
    setResult = setCurrent;
    return <ListResultsTable result={current} modelUnits={new Map()} onGroupingChange={onGroupingChange} />;
  }
  render(<Rerunnable />);
  return (next: ListResult) => act(() => setResult(next));
}
/** `from` with its columns, and each row's values, picked in `order` by old index (from `columns`). */
const permute = (from: ListResult, order: number[], columns = from.columns): ListResult => ({
  ...from, columns: order.map((i) => columns[i]!), rows: from.rows.map((row) => ({ ...row, values: order.map((i) => row.values[i]!) })),
});

describe('ListResultsTable — column header row', () => {
  // The row virtualizer renders nothing without a measured viewport.
  let restoreLayout: () => void;
  const originalStore = useViewerStore.getState();
  before(() => { restoreLayout = installLayout(); });
  after(() => { restoreLayout(); });
  afterEach(() => { cleanup(); useViewerStore.setState(originalStore, true); });

  it('clicking a header sorts ascending, then descending, on that column only', () => {
    render(<ListResultsTable result={result} modelUnits={new Map()} />);
    // The test store has no models, so show all rows instead of only the visible ones.
    click(document.body.querySelector<HTMLElement>('[aria-label="Showing visible objects only"]')!);
    assert.deepEqual(typeColumn(), ['Slab', 'Wall', 'Door'], 'result order at first');
    assert.equal(sortArrow('Type'), null, 'unsorted at first');

    click(sortButton('Type'));
    assert.equal(sortArrow('Type'), 'up', 'first click sorts ascending');
    assert.equal(sortArrow('Storey'), null, 'only the clicked column shows a sort arrow');
    assert.deepEqual(typeColumn(), ['Door', 'Slab', 'Wall'], 'rows sorted by Type, ascending');

    click(sortButton('Type'));
    assert.equal(sortArrow('Type'), 'down', 'second click flips to descending');
    assert.deepEqual(typeColumn(), ['Wall', 'Slab', 'Door'], 'rows sorted by Type, descending');
  });

  it('closes a stale column menu when another saved list reuses the same columns', () => {
    const run = (id: string) => recordListRun({ ...result }, {
      id, name: id, columns: result.columns, entityTypes: [], groups: [], createdAt: 1, updatedAt: 1,
    }, { mutationVersion: 0, geometryContentVersion: 0 });
    const changes: (ListGrouping | undefined)[] = [];
    const rerun = renderRerunnable(run('a'), (next) => changes.push(next));
    const openGroupItem = () => {
      activate(headerCell('Type').querySelector<HTMLElement>('[aria-label="Column options"]')!);
      const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((el) => el.textContent?.includes(resolve('lists.columnMenu.groupByThisColumn')));
      assert.ok(item);
      return item;
    };

    click(sortButton('Type'));
    const cell = headerCell('Type');
    const width = parseInt(cell.style.width, 10);
    press(cell.querySelector('button[title]')!, 'ArrowRight');
    const stale = openGroupItem();
    rerun(run('a'));
    assert.equal(stale.isConnected, true, 'rerunning the same list keeps the menu');
    rerun(run('b'));
    click(stale);
    assert.equal(changes.length, 0, 'a delayed click must not group the replacement list');
    assert.equal(stale.isConnected, false);
    assert.equal(sortArrow('Type'), 'up');
    assert.equal(headerCell('Type').style.width, `${width + 10}px`);

    click(openGroupItem());
    assert.deepEqual(changes.map((change) => change?.columnIds), [['type']]);
  });

  it('flips to descending on the second click under StrictMode too (#13689)', () => {
    render(<StrictMode><ListResultsTable result={result} modelUnits={new Map()} /></StrictMode>);
    showAllRows();

    click(sortButton('Type'));
    assert.equal(sortArrow('Type'), 'up', 'first click sorts ascending');
    click(sortButton('Type'));
    assert.equal(sortArrow('Type'), 'down', 'the second click flips once, not twice');
  });

  it('keeps the sort and colour-by on their column when the columns change (#13689)', () => {
    const rerun = renderRerunnable(result);
    showAllRows();
    click(sortButton('Type'));
    colourByColumn('Type');

    rerun(permute(result, [1, 0, 2]));
    assert.equal(sortArrow('Type'), 'up', 'the sort follows Type to its new position');
    assert.equal(sortArrow('Storey'), null, 'the column now at Type\'s old position is not sorted');
    assert.equal(isColoured('Type'), true, 'the colour-by highlight follows Type');
    assert.equal(isColoured('Storey'), false, 'and leaves the column now at its old position');

    rerun(permute(result, [0, 2]));
    assert.deepEqual(['Storey', 'Area'].map(sortArrow), [null, null], 'a removed column takes its sort with it');
    assert.deepEqual(['Storey', 'Area'].map(isColoured), [false, false], 'and its colour-by highlight');

    rerun(result);
    assert.equal(sortArrow('Type'), null, 'a column that comes back is not sorted again');
    assert.equal(isColoured('Type'), false, 'nor highlighted');
  });

  it('sorts and colours the clicked column when two columns share an id, and follows it when they swap (#13689)', () => {
    // A ListResult built directly can still repeat a column id (loading a list renames repeats, #13776); Storey and Type share one here.
    const shared: ListResult = { ...result, columns: result.columns.map((col) => (col.id === 'type' ? { ...col, id: 'storey' } : col)) };
    const rerun = renderRerunnable(shared);
    showAllRows();
    click(sortButton('Type'));
    colourByColumn('Type');

    assert.deepEqual(typeColumn(), ['Door', 'Slab', 'Wall'], 'the rows sort by Type');
    assert.deepEqual(['Storey', 'Type'].map(sortArrow), [null, 'up'], 'the arrow is on Type, not on the other column with its id');
    assert.deepEqual(['Storey', 'Type'].map(isColoured), [false, true], 'and so is the colour-by highlight');

    // A re-run hands back fresh column objects, with the measure type the engine derives each run.
    rerun(permute(shared, [1, 0, 2], shared.columns.map((col) => ({ ...col, dataType: 'IFCLABEL' }))));
    assert.deepEqual(['Storey', 'Type'].map(sortArrow), [null, 'up'], 'swapped, the sort follows Type rather than stay on its old position');
    assert.deepEqual(['Storey', 'Type'].map(isColoured), [false, true], 'and so does the colour-by highlight');
  });

  it('marks each grouped column with its level, and summed columns with the sum marker', () => {
    const grouping: ListGrouping = { columnId: 'storey', columnIds: ['storey', 'type'], sumColumnIds: ['area'] };
    render(<ListResultsTable result={result} modelUnits={new Map()} grouping={grouping} onGroupingChange={() => {}} />);

    assert.equal(levelMarker('Storey'), 'grouping level 1', 'the first grouped column shows level 1');
    assert.equal(levelMarker('Type'), 'grouping level 2', 'the second grouped column shows level 2');
    assert.equal(levelMarker('Area'), null, 'an ungrouped column shows no level');
    const marks = (label: string) => [...headerCell(label).querySelectorAll('button span')].map((s) => s.textContent);
    assert.ok(marks('Area').includes('Σ'), 'the summed column carries the sum marker');
    assert.ok(!marks('Type').includes('Σ'), 'an unsummed column does not');
  });

  it('lets a text column lose a saved sum without allowing it to be added again', () => {
    const changes: (ListGrouping | undefined)[] = [];
    function Harness() {
      const [grouping, setGrouping] = useState<ListGrouping | undefined>({
        columnId: 'storey', columnIds: ['storey'], sumColumnIds: ['type', 'area', 'area', 'deleted'],
      });
      return <ListResultsTable result={result} modelUnits={new Map()} grouping={grouping}
        onGroupingChange={(next) => { changes.push(next); setGrouping(next); }} />;
    }
    render(<Harness />);
    const openSum = () => {
      activate(headerCell('Type').querySelector<HTMLElement>('[aria-label="Column options"]')!);
      const item = document.body.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
      assert.ok(item);
      return item;
    };
    const saved = openSum();
    assert.equal(saved.getAttribute('aria-checked'), 'true');
    click(saved);
    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0]?.sumColumnIds, ['area']);
    assert.equal(changes[0]?.columnId, 'storey');

    const removed = openSum();
    assert.equal(removed.getAttribute('aria-checked'), 'false');
    assert.equal(removed.getAttribute('aria-disabled'), 'true');
    click(removed);
    assert.equal(changes.length, 1);
  });

  it('offers the column menu only when grouping can be written back', () => {
    render(<ListResultsTable result={result} modelUnits={new Map()} onGroupingChange={() => {}} />);
    assert.equal(document.body.querySelectorAll('[aria-label="Column options"]').length, 3, 'one menu per column');
    cleanup();

    render(<ListResultsTable result={result} modelUnits={new Map()} />);
    assert.equal(document.body.querySelectorAll('[aria-label="Column options"]').length, 0, 'read-only tables have no column menu');
    assert.match(headerCell('Area').querySelector('[title]')?.getAttribute('title') ?? '', /^Area: Drag to resize/, 'read-only tables keep the resize handle');
  });

  it('highlights the column chosen from its menu to drive the colour lens', () => {
    render(<ListResultsTable result={result} modelUnits={new Map()} onGroupingChange={() => {}} />);
    assert.ok(!isColoured('Area'), 'no colour-by column at first');

    activate(headerCell('Area').querySelector<HTMLElement>('[aria-label="Column options"]')!);
    const colourBy = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((el) => el.textContent?.includes(resolve('lists.columnMenu.colourByThisColumn')));
    assert.ok(colourBy, 'the column menu offers colour-by');
    click(colourBy);

    assert.ok(isColoured('Area'), 'the colour-by column is highlighted');
    assert.ok(!isColoured('Type'), 'other columns are not');
  });
});
