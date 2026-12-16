/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An imported list definition may repeat a column id (#13776). Every table
 * action on the second of two such columns has to act on that column: grouping,
 * sums, the schedule view's header sort, and a sort or colour-by that must not
 * move to the other column when this one is removed. The columns come through
 * the real import decoder, as they do in the app.
 */

import '@/test/setup-dom.js';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import type { ColumnDefinition, ListGrouping, ListResult } from '@ifc-lite/lists';
import { render, cleanup, click, activate } from '@/test/render.js';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { installLayout } from '@/test/dom-layout.js';
import { parseListDefinitionFile } from '@/lib/lists/persistence';
import { buildExportModel } from '@/lib/lists/export/model';
import { ListResultsTable } from './ListResultsTable.js';

/** Storey and Type share the id `storey`; Area and Volume share `area`. */
const AUTHORED: ColumnDefinition[] = [
  { id: 'storey', source: 'spatial', propertyName: 'Storey', label: 'Storey' },
  { id: 'storey', source: 'attribute', propertyName: 'ObjectType', label: 'Type' },
  { id: 'area', source: 'quantity', psetName: 'Qto', propertyName: 'Area', label: 'Area' },
  { id: 'area', source: 'quantity', psetName: 'Qto', propertyName: 'Volume', label: 'Volume' },
];

/** The columns as the list import hands them to the app. */
function importedColumns(): ColumnDefinition[] {
  const file = { id: 'l', name: 'Imported', createdAt: 1, updatedAt: 1, entityTypes: [], groups: [], columns: AUTHORED };
  return parseListDefinitionFile(JSON.stringify(file)).columns;
}

const ROWS = [
  { entityId: 1, modelId: 'm', values: ['L1', 'Wall', 6, 60] },
  { entityId: 2, modelId: 'm', values: ['L1', 'Slab', 4, 40] },
  { entityId: 3, modelId: 'm', values: ['L2', 'Wall', 2, 200] },
];

function resultOf(columns: ColumnDefinition[], pick: number[] = columns.map((_, i) => i)): ListResult {
  return {
    columns: pick.map((i) => columns[i]!),
    rows: ROWS.map((row) => ({ ...row, values: pick.map((i) => row.values[i]!) })),
    totalCount: ROWS.length,
    executionTime: 1,
  };
}

/** Renders the table with grouping held in state, as the list panel does; returns a re-run. */
function renderTable(initial: ListResult, initialGrouping?: ListGrouping) {
  let rerun: (next: ListResult) => void = () => {};
  function Table() {
    const [result, setResult] = useState(initial);
    const [grouping, setGrouping] = useState(initialGrouping);
    rerun = setResult;
    return <ListResultsTable result={result} grouping={grouping} onGroupingChange={setGrouping} modelUnits={new Map()} />;
  }
  render(<Table />);
  // The test store has no models, so show every row rather than only the visible ones.
  click(document.body.querySelector<HTMLElement>('[aria-label="Showing visible objects only"]')!);
  return (next: ListResult) => act(() => rerun(next));
}

const headerCell = (label: string) => {
  const header = document.body.querySelector('div.sticky.top-0');
  assert.ok(header, 'the header row renders');
  const span = [...header!.querySelectorAll('span.truncate')].find((s) => s.textContent === label);
  assert.ok(span, `a header for ${label} renders`);
  return span!.closest('div')!;
};
const sortArrow = (label: string) => {
  const cell = headerCell(label);
  if (cell.querySelector('svg.lucide-arrow-up')) return 'up';
  return cell.querySelector('svg.lucide-arrow-down') ? 'down' : null;
};
const isColoured = (label: string) => headerCell(label).className.includes('bg-primary/10');
/** Opens `label`'s column menu and picks the item with the `key` text. */
const menuAction = (label: string, key: Parameters<typeof resolve>[0]) => {
  activate(headerCell(label).querySelector<HTMLElement>('[aria-label="Column options"]')!);
  const item = [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent?.includes(resolve(key)));
  assert.ok(item, `the ${label} column menu offers ${resolve(key)}`);
  click(item!);
};
/** Each group header: its label and the sum shown under each column (null where none). */
const groupHeaders = () => [...document.body.querySelectorAll('button[aria-expanded]')].flatMap((toggle) => {
  const row = toggle.parentElement?.querySelector('button[aria-pressed]');
  if (!row) return [];
  return [{
    label: row.querySelector('span.truncate')?.textContent,
    sums: [...row.children].map((cell) => cell.querySelector('span.font-mono')?.textContent ?? null),
  }];
});

describe('ListResultsTable with an imported list that repeats column ids (#13776)', () => {
  let restoreLayout: () => void;
  const originalStore = useViewerStore.getState();
  before(() => { restoreLayout = installLayout(); });
  after(() => { restoreLayout(); });
  afterEach(() => { cleanup(); mock.restoreAll(); useViewerStore.setState(originalStore, true); });

  it('groups and sums by the second of two columns that share an id', () => {
    renderTable(resultOf(importedColumns()));
    menuAction('Type', 'lists.columnMenu.groupByThisColumn');
    menuAction('Volume', 'lists.columnMenu.sumThisColumn');

    assert.deepEqual(groupHeaders(), [
      { label: 'Wall', sums: [null, null, null, '260'] },
      { label: 'Slab', sums: [null, null, null, '40'] },
    ], 'buckets by Type, and totals Volume under Volume only');
  });

  it('sorts the schedule view by the second of two columns that share an id', () => {
    // By storey, Volume totals L1 100 and L2 200, while Area totals L1 10 and L2 2.
    const columns = importedColumns();
    renderTable(resultOf(columns), { columnId: columns[0]!.id, sumColumnIds: [columns[3]!.id], view: 'schedule' });
    /** Each schedule row's group values, read from their full-value titles. */
    const scheduleRows = () => [...document.body.querySelectorAll('button[aria-pressed]')]
      .map((row) => [...row.querySelectorAll('span[title]')].map((cell) => cell.getAttribute('title')))
      .filter((values) => values.length > 0);

    click(headerCell('Volume').querySelector('button')!);
    click(headerCell('Volume').querySelector('button')!);
    assert.equal(sortArrow('Volume'), 'down', 'the Volume header shows the sort');
    assert.deepEqual(scheduleRows(), [['L2'], ['L1']], 'rows run by their Volume total, descending, as its arrow says');
  });

  it('drops the sort and colour-by of a removed column rather than move them to the column that shared its id', () => {
    const columns = importedColumns();
    const rerun = renderTable(resultOf(columns));
    click(headerCell('Type').querySelector('button')!);
    menuAction('Type', 'lists.columnMenu.colourByThisColumn');

    rerun(resultOf(columns, [0, 2, 3]));
    assert.deepEqual(['Storey', 'Area', 'Volume'].map(sortArrow), [null, null, null], 'no column inherits the sort');
    assert.deepEqual(['Storey', 'Area', 'Volume'].map(isColoured), [false, false, false], 'nor the colour-by');
  });

  it('renders the columns without a duplicate React key', () => {
    const errors = mock.method(console, 'error', () => {});
    const columns = importedColumns();
    renderTable(resultOf(columns), { columnId: columns[1]!.id, sumColumnIds: [columns[3]!.id] });
    const keyWarnings = errors.mock.calls.filter((call) => String(call.arguments[0]).includes('same key'));
    assert.deepEqual(keyWarnings.length, 0, 'React reports no two children with the same key');
  });
});

describe('list export of an imported list that repeats column ids (#13776)', () => {
  it('groups and sums the export by the second of two columns that share an id', () => {
    const columns = importedColumns();
    const model = buildExportModel({
      title: 'Imported', columns, rows: ROWS, numericCols: [false, false, true, true], columnWidths: [120, 120, 120, 120], generatedAt: 'now',
      grouping: { columnId: columns[1]!.id, sumColumnIds: [columns[3]!.id] },
    });
    assert.deepEqual(model.groups?.map((group) => [group.label, Object.values(group.sums)]), [['Wall', [260]], ['Slab', [40]]],
      'sections by Type, with Volume totals');
  });
});
