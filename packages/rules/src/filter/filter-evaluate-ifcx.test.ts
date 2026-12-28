/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, parseIfcx } from '@ifc-lite/parser';
import { evaluateFilterRules } from './filter-evaluate.js';
import { Rule, type FilterRule } from './filter-rules.js';

// Hand-authored IFCX keeps the read contract independent of any writer's choice of child keys.
async function reopenWalls() {
  const wall = (path: string, name?: string, description?: string) => ({
    path,
    attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: '' },
      'bsi::ifc::prop::Name': name,
      'bsi::ifc::prop::Description': description,
    },
  });
  const bytes = new TextEncoder().encode(JSON.stringify({
    header: { id: 'walls', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'fixture', timestamp: '2026-01-01T00:00:00Z' },
    imports: [],
    schemas: {},
    data: [
      {
        path: 'level',
        attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } },
        children: { absent: 'absent', 'Empty fallback': 'empty', 'Old label': 'named', 'West gallery': 'edge', element_20: 'authored' },
      },
      wall('absent', undefined, 'Unlabelled wall'),
      wall('empty', '', ''),
      wall('named', '#12', "'A'"),
      wall('edge'),
      wall('authored'),
    ],
  })).buffer;
  const parsed = await parseIfcx(bytes);
  const store = buildIfcxDataStore(parsed, bytes);
  const matches = (rule: FilterRule, mutationView?: MutablePropertyView) =>
    evaluateFilterRules('m', store, [Rule.ifcType(['IfcWall']), rule], 'AND', { mutationView })
      .map(row => row.globalId).sort();
  return { matches, parsed, store };
}

it('keeps absent, empty, explicit and edge-derived names distinct on reopening IFCX (#14993)', async () => {
  const { matches } = await reopenWalls();
  assert.deepEqual(matches(Rule.attribute('Name', 'isNull', '')), ['absent']);
  assert.deepEqual(matches(Rule.name('ne', '')), ['absent', 'authored', 'edge', 'named']);
  for (const [name, path] of [['', 'empty'], ['#12', 'named'], ['West gallery', 'edge'], ['element_20', 'authored']] as const) {
    assert.deepEqual(matches(Rule.name('eq', name)), [path]);
    assert.deepEqual(matches(Rule.attribute('Name', 'eq', name)), [path]);
  }
});

it('reads IFCX descriptions independently of names and lets pending edits override both (#14993)', async () => {
  const { matches, parsed, store } = await reopenWalls();
  assert.deepEqual(matches(Rule.attribute('Description', 'eq', "'A'")), ['named']);
  assert.deepEqual(matches(Rule.attribute('Description', 'eq', 'Unlabelled wall')), ['absent']);
  assert.deepEqual(matches(Rule.attribute('Description', 'isNull', '')), ['authored', 'edge', 'empty']);

  const view = new MutablePropertyView(store.properties, 'm');
  const id = parsed.pathToId.get('named');
  assert.ok(id !== undefined);
  view.setAttribute(id, 'Name', 'East wall');
  view.setAttribute(id, 'Description', 'Revised');
  assert.deepEqual(matches(Rule.name('eq', 'East wall'), view), ['named']);
  assert.deepEqual(matches(Rule.attribute('Name', 'eq', 'East wall'), view), ['named']);
  assert.deepEqual(matches(Rule.attribute('Name', 'eq', '#12'), view), []);
  assert.deepEqual(matches(Rule.attribute('Description', 'eq', 'Revised'), view), ['named']);
  assert.deepEqual(matches(Rule.attribute('Description', 'eq', "'A'"), view), []);
  assert.deepEqual(matches(Rule.attribute('Description', 'eq', 'Unlabelled wall'), view), ['absent']);
});
