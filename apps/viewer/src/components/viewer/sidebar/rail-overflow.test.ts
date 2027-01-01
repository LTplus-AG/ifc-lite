/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKSPACE_PANELS } from '@/lib/panels/registry';
import { DEFAULT_SIDEBAR_ORDER } from '@/lib/panels/layout-migration';
import { layoutRail, railHeight, RAIL_NAMED_ITEM_PX, type RailEntry } from './rail-overflow';

const CURATED = new Set(['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);

function allEntries(): RailEntry<string>[] {
  const byId = new Map(WORKSPACE_PANELS.map((panel) => [panel.id, panel]));
  return DEFAULT_SIDEBAR_ORDER.map((id) => ({ id, group: byId.get(id)!.group }));
}

test('curated rail pins only the 6 everyday icons and routes all remaining panels to the directory', () => {
  const entries = allEntries();
  const result = layoutRail(entries, 640, {
    anchors: [null, 'properties'],
    rendered: new Set(['hierarchy', 'properties']),
    curated: CURATED,
  });

  assert.deepEqual(result.visible, ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);
  assert.deepEqual(result.activeSlot, []);
  assert.equal(result.overflow.length, entries.length - CURATED.size);
  // Every panel appears exactly once across visible, activeSlot, and overflow.
  const combined = [...result.visible, ...result.activeSlot, ...result.overflow];
  assert.equal(combined.length, entries.length);
  assert.equal(new Set(combined).size, entries.length);
});

test('opening a non-curated panel places it in activeSlot without shifting the curated pins', () => {
  const entries = allEntries();
  const result = layoutRail(entries, 640, {
    anchors: [null, 'pointclouds'],
    rendered: new Set(['hierarchy', 'pointclouds']),
    curated: CURATED,
  });

  assert.deepEqual(result.visible, ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);
  assert.deepEqual(result.activeSlot, ['pointclouds']);
  assert.ok(!result.overflow.includes('pointclouds'));
});

test('tour anchor targeting a non-curated panel mounts in activeSlot so the DOM anchor resolves', () => {
  const entries = allEntries();
  const result = layoutRail(entries, 640, {
    anchors: ['clash', 'properties'],
    rendered: new Set(['hierarchy', 'properties']),
    curated: CURATED,
  });

  assert.deepEqual(result.activeSlot, ['clash']);
  assert.ok(!result.overflow.includes('clash'));
});

test('empty viewer folds model-dependent curated icons into waiting directory rows', () => {
  const entries = allEntries();
  const waits = (id: string) => id === 'hierarchy' || id === 'properties' || id === 'measurements';
  const result = layoutRail(entries, 640, {
    waits,
    curated: CURATED,
  });

  assert.deepEqual(result.visible, ['review', 'bcf', 'lists']);
  assert.ok(result.waiting.includes('properties'));
  assert.ok(result.overflow.includes('properties'));
});

test('constrained height keeps all 6 curated pins stable and routes ordinary active-slot panels to the directory', () => {
  const entries = allEntries();
  // At 330px, all 6 curated icons fit beside the Panels button (264px <= 292px),
  // but adding a 7th row + divider (313px) would exceed the budget.
  const tight = layoutRail(entries, 330, {
    anchors: [null, 'measurements'],
    rendered: new Set(['hierarchy', 'properties', 'measurements', 'script']),
    curated: CURATED,
  });
  assert.deepEqual(tight.visible, ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);
  assert.deepEqual(tight.activeSlot, []);
  assert.ok(tight.overflow.includes('script'));

  // With room for the active slot (400px), Script mounts below the curated pins without shifting them.
  const roomy = layoutRail(entries, 400, {
    anchors: [null, 'measurements'],
    rendered: new Set(['hierarchy', 'properties', 'measurements', 'script']),
    curated: CURATED,
  });
  assert.deepEqual(roomy.visible, ['hierarchy', 'properties', 'review', 'bcf', 'lists', 'measurements']);
  assert.deepEqual(roomy.activeSlot, ['script']);

  // An active tour anchor keeps explicit priority even under the 330px height constraint.
  const tour = layoutRail(entries, 330, {
    anchors: ['clash', 'measurements'],
    rendered: new Set(['hierarchy', 'properties', 'measurements']),
    curated: CURATED,
  });
  assert.deepEqual(tour.activeSlot, ['clash']);
  assert.ok(!tour.overflow.includes('clash'));
});

test('ordered curated array preserves user pin order while keeping directory in clean 7-group order', () => {
  const entries = allEntries();
  const customPins = ['measurements', 'hierarchy', 'properties', 'clash'];
  const result = layoutRail(entries, 640, {
    anchors: [null, 'properties'],
    rendered: new Set(['hierarchy', 'properties']),
    curated: customPins,
  });

  assert.deepEqual(result.visible, customPins);
  assert.deepEqual(result.activeSlot, []);
  const expectedOverflow = entries.map((e) => e.id).filter((id) => !customPins.includes(id));
  assert.deepEqual(result.overflow, expectedOverflow);
});

test('names need taller rows, so a low window fits fewer of them than bare icons', () => {
  const options = { anchors: [null, 'properties'], rendered: new Set(['hierarchy', 'properties']), curated: CURATED };
  const entries = allEntries();
  const low = 360;
  assert.equal(layoutRail(entries, low, options).visible.length, 6);
  assert.ok(layoutRail(entries, low, { ...options, itemPx: RAIL_NAMED_ITEM_PX }).visible.length < 6);
  const named = layoutRail(entries, 640, { ...options, itemPx: RAIL_NAMED_ITEM_PX });
  assert.equal(named.visible.length, 6);
  assert.ok(railHeight(entries.filter((entry) => CURATED.has(entry.id)), RAIL_NAMED_ITEM_PX) + RAIL_NAMED_ITEM_PX <= 640);
});
