/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKSPACE_PANELS } from './registry';
import { DEFAULT_SIDEBAR_ORDER, migrateSidebarLayout } from './layout-migration';

test('#6927 old custom layouts keep ordering and unknown extension placements while adding all registered tools', () => {
  const input = { order: ['clash', 'extension:custom', 'ids', 'properties'], hiddenIds: ['extension:custom', 'ids'], mode: 'collapsed', widthPct: 30 };
  const result = migrateSidebarLayout(input);
  assert.equal(result.fromVersion, 1);
  assert.equal(result.layout.mode, 'collapsed');
  assert.ok(result.layout.order.indexOf('clash') < result.layout.order.indexOf('validation'));
  assert.ok(result.layout.hiddenIds.includes('validation'));
  assert.deepEqual(result.layout.preserved, [{ id: 'extension:custom', after: 'clash', hidden: true }]);
  assert.equal(new Set(result.layout.order).size, WORKSPACE_PANELS.length);
  assert.ok(result.changes.some(change => change.kind === 'renamed' && change.from === 'ids'));
  assert.deepEqual(input.order, ['clash', 'extension:custom', 'ids', 'properties']);
});

test('#6927 a versioned layout restores newly available panels at their preserved anchor', () => {
  const result = migrateSidebarLayout({ version: 2, mode: 'expanded', widthPct: 30, order: ['clash', 'properties'], hiddenIds: [],
    preserved: [{ id: 'assistant', after: 'clash', hidden: true }] });
  assert.equal(result.layout.order[result.layout.order.indexOf('clash') + 1], 'assistant');
  assert.ok(result.layout.hiddenIds.includes('assistant'));
  assert.ok(result.changes.some(change => change.kind === 'restored' && change.id === 'assistant'));
});

test('#6927 a newly shipped Assistant joins the final captured Coordinate panel instead of the rail tail', () => {
  const input = { order: [...WORKSPACE_PANELS.map(panel => panel.id).filter(id => id !== 'assistant' && id !== 'properties' && id !== 'compare'), 'properties', 'compare'],
    mode: 'expanded', hiddenIds: [] };
  const result = migrateSidebarLayout(input);
  assert.equal(result.layout.order[result.layout.order.indexOf('properties') + 1], 'assistant');
  assert.deepEqual(result.layout.order.filter(id => id !== 'assistant'), input.order);
});

test('untouched prior 6-group default order regroups cleanly into the current 7-group default', () => {
  const priorSixGroupOrder = [
    'hierarchy', 'properties', 'collab', 'sources', 'zones', 'placement', 'assistant', 'semantic', 'review',
    'compare', 'bcf', 'validation', 'lens', 'clash', 'layers', 'loadReport', 'changes', 'idsStudio',
    'gantt', 'lists', 'charts', 'cost', 'measurements',
    'extensions', 'script', 'flow',
    'appearance', 'document', 'environment', 'drawing', 'pointclouds', 'presentation', 'influx', 'render',
    'model', 'changeSets',
  ];
  const result = migrateSidebarLayout({ version: 2, mode: 'expanded', widthPct: 22, order: priorSixGroupOrder, hiddenIds: [], preserved: [] });
  assert.ok(result.changes.some((change) => change.kind === 'regrouped'));
  assert.deepEqual(result.layout.order, [...DEFAULT_SIDEBAR_ORDER]);
  assert.ok(Array.isArray(result.layout.pinnedIds));
  assert.equal(result.layout.pinnedIds.length, 6);
});

const HISTORICAL_PRE_CHANGES_ORDER = ['hierarchy', 'properties', 'compare', 'bcf', 'validation', 'lens', 'clash', 'extensions', 'script', 'gantt', 'lists', 'collab', 'sources', 'layers', 'zones', 'loadReport', 'appearance', 'charts'] as const;

test('#13299 untouched historical pre-changes default layout regroups to exact DEFAULT_SIDEBAR_ORDER and keeps curated pins', () => {
  const result = migrateSidebarLayout({ version: 1, mode: 'expanded', widthPct: 22, order: [...HISTORICAL_PRE_CHANGES_ORDER], hiddenIds: [] });
  assert.ok(result.changes.some((change) => change.kind === 'regrouped'));
  assert.deepEqual(result.layout.order, [...DEFAULT_SIDEBAR_ORDER]);
  assert.deepEqual(result.layout.pinnedIds, ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);
});

test('pre-pin customized layout preserves uncurated full rail (pinnedIds === null)', () => {
  const customOrder = [...DEFAULT_SIDEBAR_ORDER];
  [customOrder[1], customOrder[2]] = [customOrder[2], customOrder[1]];
  const result = migrateSidebarLayout({ version: 2, mode: 'expanded', widthPct: 24, order: customOrder, hiddenIds: [], preserved: [] });
  assert.equal(result.layout.pinnedIds, null);
});

test('unknown future panel in pinnedIds survives save/reload via preserved and restores pinned in order', () => {
  const savedOnNewerBuild = {
    version: 2,
    mode: 'expanded',
    widthPct: 24,
    order: ['hierarchy', 'properties', 'futurePinned', 'review', 'bcf', 'lists', 'measurements'],
    hiddenIds: [],
    pinnedIds: ['hierarchy', 'properties', 'futurePinned', 'review', 'bcf', 'lists', 'measurements'],
    preserved: [],
  };
  const onCurrentBuild = migrateSidebarLayout(savedOnNewerBuild).layout;
  const savedPreserved = onCurrentBuild.preserved.find((p) => p.id === 'futurePinned');
  assert.ok(savedPreserved, 'unknown pinned panel is kept in preserved');
  assert.equal(savedPreserved.pinned, true);
  assert.equal(savedPreserved.pinnedAfter, 'properties');

  // Re-running migration on the saved current-build state preserves the pin metadata.
  const reloadedOnCurrentBuild = migrateSidebarLayout(onCurrentBuild).layout;
  assert.equal(reloadedOnCurrentBuild.preserved.find((p) => p.id === 'futurePinned')?.pinned, true);

  // When a newer build recognizes a previously-preserved pinned panel (e.g. 'clash'),
  // it returns pinned right after its recorded pinnedAfter anchor.
  const withoutClashInArrays = {
    ...onCurrentBuild,
    order: onCurrentBuild.order.filter((id) => id !== 'clash'),
    pinnedIds: onCurrentBuild.pinnedIds!.filter((id) => id !== 'clash'),
    preserved: [
      ...onCurrentBuild.preserved,
      { id: 'clash', after: 'properties', hidden: false, pinned: true, pinnedAfter: 'properties' },
    ],
  };
  const upgraded = migrateSidebarLayout(withoutClashInArrays).layout;
  assert.equal(upgraded.pinnedIds?.includes('clash'), true);
  assert.equal(upgraded.pinnedIds![upgraded.pinnedIds!.indexOf('properties') + 1], 'clash');
});

test('#13299 historical default order keeps top-pinned preserved panel at index 0 and restores reversed pin chains in anchor order', () => {
  const topPinned = migrateSidebarLayout({ version: 2, mode: 'expanded', widthPct: 24, order: [...HISTORICAL_PRE_CHANGES_ORDER], hiddenIds: [],
    preserved: [{ id: 'assistant', after: null, hidden: false, pinned: true, pinnedAfter: null }] });
  assert.equal(topPinned.layout.order[0], 'assistant');
  assert.equal(topPinned.layout.pinnedIds?.[0], 'assistant');

  const chained = migrateSidebarLayout({
    version: 2, mode: 'expanded', widthPct: 24,
    order: ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements'],
    hiddenIds: [],
    pinnedIds: ['properties', 'review'],
    preserved: [
      { id: 'clash', after: 'lens', hidden: false, pinned: true, pinnedAfter: 'lens' },
      { id: 'lens', after: 'properties', hidden: false, pinned: true, pinnedAfter: 'properties' },
    ],
  }).layout;
  assert.deepEqual(chained.pinnedIds, ['properties', 'lens', 'clash', 'review']);
  const pIdx = chained.order.indexOf('properties');
  assert.deepEqual(chained.order.slice(pIdx, pIdx + 3), ['properties', 'lens', 'clash']);
});
