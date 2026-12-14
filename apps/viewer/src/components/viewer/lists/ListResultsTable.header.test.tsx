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
import type { ListGrouping, ListResult } from '@ifc-lite/lists';
import { render, cleanup, click, activate } from '@/test/render.js';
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
/** The Type cell of each rendered data row, top to bottom. */
const typeColumn = () => [...document.body.querySelectorAll('button[aria-pressed] > span:nth-child(2)')].map((s) => s.textContent);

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
