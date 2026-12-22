/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';

installLayout();

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticDataStore } from '@ifc-lite/parser';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { SearchModalFilter } from './SearchModal.filter.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function seedSyntheticModel() {
  const store = createSyntheticDataStore({
    schemaVersion: 'IFC4',
    fileSize: 0,
    entities: [
      { expressId: 42, type: 'IfcWall', name: 'Wall A' },
      { expressId: 43, type: 'IfcWall', name: 'Wall B' },
    ],
  });
  return fixtureModels({
    ...fixtureModel('model-a', { idOffset: 1000 }),
    ifcDataStore: store,
    maxExpressId: 43,
  });
}

describe('SearchModalFilter extracted run bar, list draft, and result table', () => {
  it('freezes filter rows into a list draft with deduplicated property and quantity columns', () => {
    useViewerStore.setState({
      ...seedSyntheticModel(),
      searchFilter: {
        groups: [
          {
            combinator: 'AND',
            rules: [
              { kind: 'property', setName: 'Pset_WallCommon', propertyName: 'FireRating', op: 'isSet', value: '' },
              { kind: 'property', setName: 'Pset_WallCommon', propertyName: 'FireRating', op: 'eq', value: 'REI60' },
              { kind: 'quantity', setName: 'Qto_WallBaseQuantities', quantityName: 'NetVolume', op: 'gt', value: 1 },
            ],
          },
        ],
        limit: 500,
      },
      searchFilterResult: {
        columns: ['express_id', 'Name', 'IsExternal'],
        rows: [
          [42, 'Wall A', true],
          [43, 'Wall B', false],
        ],
        runMs: 12,
      },
      searchFilterRunning: false,
      searchFilterError: null,
      searchModalOpen: true,
      pendingListDraft: null,
      listPanelVisible: false,
    });

    const container = render(<SearchModalFilter />);
    const createListBtn = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('Create list'),
    );
    assert.ok(createListBtn, 'expected Create list button in FilterRunBar');
    click(createListBtn);

    const state = useViewerStore.getState();
    assert.strictEqual(state.listPanelVisible, true);
    assert.strictEqual(state.searchModalOpen, false);
    assert.ok(state.pendingListDraft, 'expected pendingListDraft to be populated');
    assert.deepStrictEqual(state.pendingListDraft.expressIdsByModel, { 'model-a': [42, 43] });
    assert.deepStrictEqual(
      state.pendingListDraft.columns.map((c) => `${c.source}:${c.psetName ?? ''}:${c.propertyName}`),
      [
        'attribute::Name',
        'attribute::Class',
        'property:Pset_WallCommon:FireRating',
        'quantity:Qto_WallBaseQuantities:NetVolume',
      ],
    );
  });

  it('renders FilterErrorBox and formats boolean/object cells in FilterResultTable', () => {
    useViewerStore.setState({
      ...seedSyntheticModel(),
      searchFilter: { groups: [{ combinator: 'AND', rules: [] }], limit: 500 },
      searchFilterResult: {
        columns: ['express_id', 'Flag', 'Meta'],
        rows: [[42, true, { tag: 'x' }]],
        runMs: 5,
      },
      searchFilterRunning: false,
      searchFilterError: 'Evaluator timed out',
    });

    const container = render(<SearchModalFilter />);
    const text = container.textContent ?? '';
    assert.match(text, /Filter failed/);
    assert.match(text, /Evaluator timed out/);
    assert.match(text, /true/);
    assert.match(text, /\{"tag":"x"\}/);
  });
});
