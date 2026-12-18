/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14108: a file's IfcGrid was missing from the "By Class" tree, and its
 * IfcGridAxis curves could not be reached anywhere. Driven through the real
 * parser over a grid whose axes are IfcIndexedPolyCurve and IfcPolyline.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { makeHiddenOwnerPredicate } from '@/hooks/symbolic-owner-visibility.js';
import { collectAnnotationEntityIds } from './hierarchyGeometry.js';
import { hierarchyNodeVisibility } from './nodeVisibility.js';
import { buildTypeTree } from './treeDataBuilder.js';
import type { TreeNode } from './types.js';

const FIXTURE = new URL('../../../../../../rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc', import.meta.url);
const GRID = 80, SLAB = 96;
const AXES = [52, 55, 58, 62];

async function parseGrid(): Promise<IfcDataStore> {
  const bytes = await readFile(FIXTURE);
  return new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
}

/** The class tree once the slab's mesh has loaded, as useHierarchyTree feeds it. */
function classTree(store: IfcDataStore, expanded: string[], view?: MutablePropertyView): TreeNode[] {
  const drawn = new Set([SLAB, ...collectAnnotationEntityIds(new Map(), store)]);
  return buildTypeTree(new Map(), store, new Set(expanded), false, drawn, [], new Set(['legacy']), () => view);
}

const EXPANDED = ['type-IfcGrid', `element-legacy-${GRID}`];

test('#14108 IfcGrid is a class row and its axes nest under it by AxisTag', async () => {
  const rows = classTree(await parseGrid(), EXPANDED);
  assert.deepEqual(rows.map((r) => [r.depth, r.ifcType, r.name]), [
    [0, 'IfcGrid', 'IfcGrid'],
    [1, 'IfcGrid', 'Grid'],
    [2, 'IfcGridAxis', 'A'],
    [2, 'IfcGridAxis', 'B'],
    [2, 'IfcGridAxis', '1'],
    [2, 'IfcGridAxis', '2'],
    [0, 'IfcSlab', 'IfcSlab'],
  ]);
  assert.equal(rows[0].elementCount, 1, 'the badge counts grids, not axes');
  assert.deepEqual(rows.slice(2, 6).map((r) => r.expressIds[0]), AXES);
});

test('#14108 a collapsed grid offers to expand, and its class row acts on the grid and its axes', async () => {
  const rows = classTree(await parseGrid(), ['type-IfcGrid']);
  const grid = rows.find((r) => r.type === 'element' && r.ifcType === 'IfcGrid');
  assert.equal(grid?.hasChildren, true);
  assert.equal(grid?.isExpanded, false);
  assert.equal(rows.some((r) => r.ifcType === 'IfcGridAxis'), false);
  assert.deepEqual(rows[0].globalIds, [GRID, ...AXES]);
});

test('#14108 an axis deleted this session leaves the tree', async () => {
  const store = await parseGrid();
  const view = new MutablePropertyView(null, 'legacy');
  view.deleteEntity(AXES[1]);
  const names = classTree(store, EXPANDED, view).filter((r) => r.depth === 2).map((r) => r.name);
  assert.deepEqual(names, ['A', '1', '2']);
});

test('#14108 hiding a grid by its own id hides the axis lines it owns', async () => {
  const store = await parseGrid();
  const entry = { store, modelId: 'legacy', idOffset: 0, translation: [0, 0, 0] } as unknown as Parameters<typeof makeHiddenOwnerPredicate>[0];
  const lens = new Set<number>();
  const byGrid = makeHiddenOwnerPredicate(entry, { global: new Set([GRID]), lens });
  assert.deepEqual(AXES.map((id) => byGrid?.(id)), [true, true, true, true]);
  const byAxis = makeHiddenOwnerPredicate(entry, { global: new Set([AXES[0]]), lens });
  assert.deepEqual(AXES.map((id) => byAxis?.(id)), [true, false, false, false]);
  const bySlab = makeHiddenOwnerPredicate(entry, { global: new Set([SLAB]), lens });
  assert.deepEqual(AXES.map((id) => bySlab?.(id)), [false, false, false, false]);
});

test('#14108 grid and axis rows read as hidden when only the grid id is hidden, e.g. by its storey', async () => {
  const rows = classTree(await parseGrid(), EXPANDED).filter((r) => r.type === 'element' && r.ifcType !== 'IfcSlab');
  assert.equal(rows.length, 1 + AXES.length);
  const hidden = new Set([GRID]);
  for (const row of rows) {
    assert.deepEqual(hierarchyNodeVisibility(row, row.globalIds, hidden), { nodeHidden: true, visibilityAction: 'show' }, row.name);
  }
});

test('#14108 the class row follows its grids as well as their axes', async () => {
  const [group] = classTree(await parseGrid(), []);
  const state = (hidden: number[]) => hierarchyNodeVisibility(group, group.globalIds, new Set(hidden));
  assert.deepEqual(state([]), { nodeHidden: false, visibilityAction: 'hide' });
  assert.deepEqual(state([GRID]), { nodeHidden: true, visibilityAction: 'show' });
  assert.deepEqual(state(AXES), { nodeHidden: true, visibilityAction: 'show' });
  assert.deepEqual(state([AXES[0]]), { nodeHidden: false, visibilityAction: 'show' });
});
