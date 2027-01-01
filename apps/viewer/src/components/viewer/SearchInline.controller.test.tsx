/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, press, render, type } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { clearRecentSearches, loadRecentSearches, pushRecentSearch } from '@/lib/search/recent-searches';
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

  it('updates selectedEntityId to remaining primary or null when Shift+Enter deselects a result', async () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    type(input, 'Wall');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });

    // Add Wall Alpha (index 0 -> 1010); closeSearch resets searchHighlightIndex to 0.
    press(input, 'Enter', { shiftKey: true });
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1010);

    // Move to Wall Gamma (index 1) and add it (-> 1011); closeSearch resets highlight to 0.
    press(input, 'ArrowDown');
    press(input, 'Enter', { shiftKey: true });
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1011);

    // Move back to Wall Gamma (index 1) and deselect it: primary falls back to Wall Alpha (1010).
    press(input, 'ArrowDown');
    press(input, 'Enter', { shiftKey: true });
    assert.strictEqual(useViewerStore.getState().isEntitySelected({ modelId: 'm1', expressId: 11 }), false);
    assert.deepStrictEqual(useViewerStore.getState().selectedEntity, { modelId: 'm1', expressId: 10 });
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1010);

    // Highlight is back at index 0 (Wall Alpha); deselecting the final entity clears selectedEntityId to null.
    press(input, 'Enter', { shiftKey: true });
    assert.strictEqual(useViewerStore.getState().isEntitySelected({ modelId: 'm1', expressId: 10 }), false);
    assert.strictEqual(useViewerStore.getState().selectedEntity, null);
    assert.strictEqual(useViewerStore.getState().selectedEntityId, null);
  });

  it('drops a Shift+Enter-deselected result from an existing renderer multi-selection', async () => {
    seedModels();
    // A viewport Ctrl-click multi-selection already holds Wall Alpha and Wall Gamma in both sets.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(['m1:10', 'm1:11']),
      selectedEntity: { modelId: 'm1', expressId: 11 },
      selectedEntityIds: new Set([1010, 1011]),
      selectedEntityId: 1011,
    });
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    type(input, 'Wall');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });

    // Highlight Wall Gamma (index 1) and Shift+Enter to deselect it.
    press(input, 'ArrowDown');
    press(input, 'Enter', { shiftKey: true });

    const state = useViewerStore.getState();
    assert.strictEqual(state.isEntitySelected({ modelId: 'm1', expressId: 11 }), false);
    assert.deepStrictEqual([...state.selectedEntityIds], [1010]);
    assert.strictEqual(state.selectedEntityId, 1010);

    // Re-adding it with Shift+Enter puts it back in the renderer set too.
    press(input, 'ArrowDown');
    press(input, 'Enter', { shiftKey: true });
    const readded = useViewerStore.getState();
    assert.ok(readded.isEntitySelected({ modelId: 'm1', expressId: 11 }));
    assert.deepStrictEqual([...readded.selectedEntityIds].sort(), [1010, 1011]);
    assert.strictEqual(readded.selectedEntityId, 1011);
  });

  it('opens advanced search on Ctrl+Enter from the focused field', () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    act(() => input.focus());
    type(input, 'Beam');
    press(input, 'Enter', { ctrlKey: true });

    const state = useViewerStore.getState();
    assert.strictEqual(state.searchModalOpen, true);
    assert.strictEqual(state.searchModalTab, 'search');
    assert.strictEqual(state.searchOpen, false);
    assert.strictEqual(state.selectedEntity, null);
  });

  it('keeps the keyboard in the box after the recent searches are cleared', () => {
    seedModels();
    pushRecentSearch('Beam');
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => input.focus());
    const clear = [...document.querySelectorAll('#search-inline-popover button')].find((button) => button.textContent === 'Clear') as HTMLElement;
    act(() => clear.focus());
    click(clear);
    assert.deepStrictEqual(loadRecentSearches(), []);
    assert.strictEqual(document.activeElement, input);
  });

  it('ignores Enter, Escape, and Ctrl+Enter during IME composition (isComposing or keyCode 229)', () => {
    seedModels();
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    act(() => input.focus());
    type(input, 'Beam');
    assert.strictEqual(useViewerStore.getState().searchOpen, true);

    for (const imeInit of [{ isComposing: true }, { keyCode: 229 }]) {
      press(input, 'Enter', imeInit);
      assert.strictEqual(useViewerStore.getState().selectedEntity, null);
      assert.strictEqual(useViewerStore.getState().selectedEntityId, null);
      assert.strictEqual(useViewerStore.getState().searchOpen, true);
      assert.deepStrictEqual(loadRecentSearches(), []);

      press(input, 'Escape', imeInit);
      assert.strictEqual(useViewerStore.getState().searchOpen, true);

      press(input, 'Enter', { ctrlKey: true, ...imeInit });
      assert.strictEqual(useViewerStore.getState().searchModalOpen, false);
      assert.strictEqual(useViewerStore.getState().searchOpen, true);
    }

    // Ordinary Enter still commits normally.
    press(input, 'Enter');
    assert.deepStrictEqual(useViewerStore.getState().selectedEntity, { modelId: 'm1', expressId: 20 });
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1020);
    assert.strictEqual(useViewerStore.getState().searchOpen, false);
  });

  it('keeps a newer selection when the models or camera change while cycling, and still steps', async () => {
    seedModels();
    let framed = 0;
    const cameraCallbacks = () => ({ frameSelection: () => { framed += 1; } });
    useViewerStore.setState({ cameraCallbacks: cameraCallbacks() });
    const container = render(<SearchInline />);
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const settleTimers = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 110)); });

    type(input, 'Wall');
    press(input, 'Enter');
    await settleTimers();
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1010);
    assert.strictEqual(framed, 1);
    act(() => useViewerStore.getState().stepVimCycle(1));
    await settleTimers();
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1011, 'a step selects the next hit');
    assert.strictEqual(framed, 2);

    // The user picks another element, then toggles a model and the viewport re-registers its camera.
    act(() => useViewerStore.setState({ selectedEntity: { modelId: 'm1', expressId: 20 }, selectedEntityId: 1020 }));
    act(() => useViewerStore.setState((state) => ({ models: new Map(state.models), cameraCallbacks: cameraCallbacks() })));
    await settleTimers();
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1020, 'the newer selection stays');
    assert.strictEqual(framed, 2, 'the camera does not move');

    act(() => useViewerStore.getState().stepVimCycle(-1));
    await settleTimers();
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1010, 'stepping still works afterwards');
    assert.strictEqual(framed, 3);
  });
});
