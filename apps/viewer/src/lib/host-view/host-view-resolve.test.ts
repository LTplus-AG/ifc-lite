/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Element and model resolution for saved views, case by case: a reference
 * resolves only in the model it names, never in another that shares the
 * GlobalId; a model that is not open (failed, skipped) or failed resolves
 * nothing; an unqualified reference resolves only when one model holds it.
 * Every miss carries its reason.
 */

import '@/test/setup-dom.js';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { resolveElements, resolveModelVisibility } from './host-view-resolve';

const SHARED = '3vB2YO$MX4xv5uCqZZG05x';
const ARCH_ONLY = '0K7w7JN4X3Ae9wq8z_zF2v';
const NOWHERE = '1hOSvn6df7F8_7GcBWlRGQ';

function model(id: string, idOffset: number, guids: Record<string, number>, extra: Partial<FederatedModel> = {}): FederatedModel {
  return {
    id, name: id, visible: true, idOffset, maxExpressId: 100, loadState: 'complete',
    ifcDataStore: { entities: { getExpressIdByGlobalId: (guid: string) => guids[guid] } } as unknown as IfcDataStore,
    ...extra,
  } as unknown as FederatedModel;
}

const ARCH = model('arch', 0, { [SHARED]: 5, [ARCH_ONLY]: 6 });
const STRUCT = model('struct', 1000, { [SHARED]: 5 });
const FAILED_STRUCT = model('struct', 1000, { [SHARED]: 5 }, { loadState: 'error' });
const SINGLE = model('processed:' + 'a'.repeat(64), 0, { [SHARED]: 7 });

type Row = {
  name: string;
  models: FederatedModel[];
  legacy?: Record<string, number>;
  element: { model?: string; globalId: string };
  expect: number | 'model-not-loaded' | 'not-in-model' | 'ambiguous';
};

const ROWS: Row[] = [
  { name: 'a qualified ref in its open model', models: [ARCH, STRUCT], element: { model: 'struct', globalId: SHARED }, expect: 1005 },
  { name: 'a qualified ref the other model also holds stays in its own', models: [ARCH, STRUCT], element: { model: 'arch', globalId: SHARED }, expect: 5 },
  { name: 'a qualified ref whose GlobalId its model lacks', models: [ARCH, STRUCT], element: { model: 'struct', globalId: ARCH_ONLY }, expect: 'not-in-model' },
  { name: 'a ref to a slot that never opened (skipped), though arch holds the GlobalId', models: [ARCH], element: { model: 'struct', globalId: SHARED }, expect: 'model-not-loaded' },
  { name: 'a ref to a slot that failed, though arch holds the GlobalId', models: [ARCH, FAILED_STRUCT], element: { model: 'struct', globalId: SHARED }, expect: 'model-not-loaded' },
  { name: 'a ref to a model id from another session, with one model open', models: [SINGLE], element: { model: 'some-old-id', globalId: SHARED }, expect: 'model-not-loaded' },
  { name: 'a ref to a single processed model by its stable id', models: [SINGLE], element: { model: SINGLE.id, globalId: SHARED }, expect: 7 },
  { name: 'an unqualified ref (older view) one open model holds', models: [ARCH, STRUCT], element: { globalId: ARCH_ONLY }, expect: 6 },
  { name: 'an unqualified ref two open models hold', models: [ARCH, STRUCT], element: { globalId: SHARED }, expect: 'ambiguous' },
  { name: 'an unqualified ref beside a failed slot resolves in the one open model', models: [ARCH, FAILED_STRUCT], element: { globalId: SHARED }, expect: 5 },
  { name: 'an unqualified ref no open model holds', models: [ARCH, STRUCT], element: { globalId: NOWHERE }, expect: 'not-in-model' },
  { name: 'an unqualified ref in the single-model store', models: [], legacy: { [SHARED]: 9 }, element: { globalId: SHARED }, expect: 9 },
  { name: 'a qualified ref with only the single-model store', models: [], legacy: { [SHARED]: 9 }, element: { model: 'arch', globalId: SHARED }, expect: 'model-not-loaded' },
];

beforeEach(() => {
  useViewerStore.setState({ models: new Map(), ifcDataStore: null });
});

describe('resolveElements', () => {
  for (const row of ROWS) {
    it(row.name, () => {
      useViewerStore.setState({
        models: new Map(row.models.map((m) => [m.id, m])),
        ifcDataStore: row.legacy ? ({ entities: { getExpressIdByGlobalId: (guid: string) => row.legacy![guid] } } as unknown as IfcDataStore) : null,
      });
      const { ids, skipped } = resolveElements([row.element]);
      if (typeof row.expect === 'number') {
        assert.deepEqual(ids, [row.expect]);
        assert.deepEqual(skipped, []);
      } else {
        assert.deepEqual(ids, [], 'resolves to nothing, never to another model');
        assert.deepEqual(skipped, [{ ...row.element, reason: row.expect }]);
      }
    });
  }

  it('an empty list resolves to nothing and skips nothing', () => {
    useViewerStore.setState({ models: new Map([[ARCH.id, ARCH]]) });
    assert.deepEqual(resolveElements([]), { ids: [], skipped: [] });
  });
});

describe('resolveModelVisibility', () => {
  const cases: Array<{ name: string; open: string[]; lists: { visible: string[]; hidden?: string[] }; target: Record<string, boolean>; notLoaded: string[]; failed?: string[] }> = [
    { name: 'shows and hides the models it names', open: ['arch', 'struct'], lists: { visible: ['arch'], hidden: ['struct'] }, target: { arch: true, struct: false }, notLoaded: [] },
    { name: 'leaves an open model it does not name as it is', open: ['arch', 'struct'], lists: { visible: ['arch'], hidden: [] }, target: { arch: true }, notLoaded: [] },
    { name: 'reports named models that are not open, and touches nothing for them', open: ['arch'], lists: { visible: ['arch', 'hvac'], hidden: ['struct'] }, target: { arch: true }, notLoaded: ['hvac', 'struct'] },
    { name: 'an older view without hidden hides every open model it does not show', open: ['arch', 'struct'], lists: { visible: ['arch'] }, target: { arch: true, struct: false }, notLoaded: [] },
    { name: 'reports a failed model as not open and leaves it as it is', open: ['arch', 'struct'], lists: { visible: ['arch', 'struct'], hidden: [] }, target: { arch: true }, notLoaded: ['struct'], failed: ['struct'] },
    { name: 'never matches a model by anything but its id', open: [SINGLE.id], lists: { visible: [], hidden: ['old-id'] }, target: {}, notLoaded: ['old-id'] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      useViewerStore.setState({ models: new Map(c.open.map((id) => [id, model(id, 0, {}, c.failed?.includes(id) ? { loadState: 'error' } : {})])) });
      const { target, notLoaded } = resolveModelVisibility(c.lists);
      assert.deepEqual(Object.fromEntries(target), c.target);
      assert.deepEqual(notLoaded, c.notLoaded);
    });
  }
});
