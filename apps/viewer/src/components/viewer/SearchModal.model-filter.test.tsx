/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import type { SearchResult } from '@/lib/search/tier0-scan';
import { SearchModalText } from './SearchModal.text.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function makeResult(modelId: string, expressId: number, name: string): SearchResult {
  return {
    modelId,
    expressId,
    typeName: 'IfcWall',
    name,
    globalId: `${modelId}-${expressId}`,
    description: '',
    objectType: '',
    matchField: 'name',
    score: 1,
  };
}

describe('Advanced Search model filter lifecycle (#15626)', () => {
  it('#15626 removing the only included model reconciles searchModelFilter so the surviving model is searchable', () => {
    const modelA = fixtureModel('A', {
      idOffset: 0,
      entities: [{ expressId: 1, type: 'IfcWall', name: 'Wall A' }],
    });
    const modelB = fixtureModel('B', {
      idOffset: 1000,
      entities: [{ expressId: 2, type: 'IfcWall', name: 'Wall B' }],
    });
    useViewerStore.setState({
      ...fixtureModels(modelA, modelB),
      searchModelFilter: null,
      searchFieldFilter: 'all',
    });

    // Exclude B so filter becomes {A}.
    useViewerStore.getState().toggleSearchModelFilter('B', ['A', 'B']);
    assert.deepEqual([...(useViewerStore.getState().searchModelFilter ?? [])], ['A']);

    // Remove model A — only B remains, so stale {A} must reset to null.
    useViewerStore.getState().removeModel('A');
    assert.equal(useViewerStore.getState().searchModelFilter, null);

    const ui = render(
      <SearchModalText
        results={[makeResult('B', 2, 'Wall B')]}
        availableModelIds={['B']}
        onClose={() => {}}
      />,
    );
    assert.match(ui.textContent ?? '', /1 result/);
  });

  it('#15626 3-model removal preserves surviving exclusions, drops stale IDs, and collapses all/none to null', () => {
    const mA = fixtureModel('A', { idOffset: 0, entities: [{ expressId: 1, type: 'IfcWall', name: 'A1' }] });
    const mB = fixtureModel('B', { idOffset: 1000, entities: [{ expressId: 1, type: 'IfcWall', name: 'B1' }] });
    const mC = fixtureModel('C', { idOffset: 2000, entities: [{ expressId: 1, type: 'IfcWall', name: 'C1' }] });

    // Exclude C ({A, B}), then remove A -> surviving {B} still excludes C.
    useViewerStore.setState({ ...fixtureModels(mA, mB, mC), searchModelFilter: new Set(['A', 'B']) });
    useViewerStore.getState().removeModel('A');
    assert.deepEqual([...(useViewerStore.getState().searchModelFilter ?? [])], ['B']);

    // Exclude C ({A, B}), then remove C -> all surviving {A, B} included -> null.
    useViewerStore.setState({ ...fixtureModels(mA, mB, mC), searchModelFilter: new Set(['A', 'B']) });
    useViewerStore.getState().removeModel('C');
    assert.equal(useViewerStore.getState().searchModelFilter, null);

    // Include only A ({A}), then remove A -> no included survivors -> resets to null.
    useViewerStore.setState({ ...fixtureModels(mA, mB, mC), searchModelFilter: new Set(['A']) });
    useViewerStore.getState().removeModel('A');
    assert.equal(useViewerStore.getState().searchModelFilter, null);

    // clearAllModels resets any active model filter.
    useViewerStore.setState({ ...fixtureModels(mA, mB), searchModelFilter: new Set(['A']) });
    useViewerStore.getState().clearAllModels();
    assert.equal(useViewerStore.getState().searchModelFilter, null);
  });

  it('#15626 SearchModalText still shows the reset control when a non-null model filter exists with <= 1 model', () => {
    const modelB = fixtureModel('B', {
      idOffset: 1000,
      entities: [{ expressId: 2, type: 'IfcWall', name: 'Wall B' }],
    });
    useViewerStore.setState({
      ...fixtureModels(modelB),
      searchModelFilter: new Set(['A']),
      searchFieldFilter: 'all',
    });

    const ui = render(
      <SearchModalText
        results={[makeResult('B', 2, 'Wall B')]}
        availableModelIds={['B']}
        onClose={() => {}}
      />,
    );
    assert.match(ui.textContent ?? '', /0 results/);
    const resetBtn = [...ui.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim().toLowerCase() === 'reset',
    );
    assert.ok(resetBtn, 'reset button must remain visible when searchModelFilter is non-null');

    click(resetBtn);
    assert.equal(useViewerStore.getState().searchModelFilter, null);
    assert.match(ui.textContent ?? '', /1 result/);
  });
});
