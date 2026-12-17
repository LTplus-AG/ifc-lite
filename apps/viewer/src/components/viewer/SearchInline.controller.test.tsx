/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, press, render, type } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { clearRecentSearches, loadRecentSearches } from '@/lib/search/recent-searches';
import { SearchInline } from './SearchInline.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  clearRecentSearches();
  useViewerStore.setState(originalState, true);
});

function seedModels() {
  const model = fixtureModel('m1', {
    idOffset: 1000,
    entities: [
      { expressId: 10, type: 'IfcWall', name: 'Wall Alpha' },
      { expressId: 11, type: 'IfcWall', name: 'Wall Gamma' },
      { expressId: 20, type: 'IfcBeam', name: 'Beam Beta' },
    ],
  });
  useViewerStore.setState({
    ...fixtureModels(model),
    searchQuery: '',
    searchOpen: false,
    searchHighlightIndex: 0,
    searchVimCycle: null,
  });
}

describe('SearchInline controller behavior', () => {
  it('flushes live query on Enter inside the 80ms debounce window and resolves federated globalId', async () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    assert.ok(input, 'expected combobox search input');

    // Type "Wall" and let the 80ms debounce settle so debounced results hold the Wall matches.
    type(input, 'Wall');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });

    // Switch query to "Beam" and press Enter immediately (before the 80ms debounce settles).
    type(input, 'Beam');
    press(input, 'Enter');

    const state = useViewerStore.getState();
    assert.deepStrictEqual(state.selectedEntity, { modelId: 'm1', expressId: 20 });
    assert.strictEqual(state.selectedEntityId, 1020);
    assert.strictEqual(state.searchVimCycle?.query, 'Beam');
    assert.strictEqual(state.searchOpen, false);
    assert.strictEqual(loadRecentSearches()[0], 'Beam');
  });

  it('cycles highlight with ArrowDown and toggles additive selection with Shift+Enter without entering vim cycle', async () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    type(input, 'Wall');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });

    // Highlight starts at 0 (Wall Alpha, 10); ArrowDown moves to 1 (Wall Gamma, 11).
    press(input, 'ArrowDown');
    assert.strictEqual(useViewerStore.getState().searchHighlightIndex, 1);

    press(input, 'Enter', { shiftKey: true });

    const state = useViewerStore.getState();
    assert.strictEqual(state.searchVimCycle, null);
    assert.strictEqual(state.selectedEntityId, 1011);
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 11 }));
  });

  it('closes popover on first Escape press and keeps popover closed', () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    type(input, 'Wall');
    assert.strictEqual(useViewerStore.getState().searchOpen, true);

    press(input, 'Escape');
    assert.strictEqual(useViewerStore.getState().searchOpen, false);
  });
});
