/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, press, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import type { SearchResult } from '@/lib/search/tier0-scan';
import { SearchModalText } from './SearchModal.text.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function result(expressId: number, name: string): SearchResult {
  return {
    modelId: 'm1', expressId, typeName: 'IfcWall', name, globalId: `g${expressId}`,
    description: '', objectType: '', matchField: 'name', score: 1,
  };
}

const RESULTS = [result(10, 'Wall Alpha'), result(11, 'Wall Gamma')];

function seed() {
  const model = fixtureModel('m1', {
    idOffset: 1000,
    entities: [
      { expressId: 10, type: 'IfcWall', name: 'Wall Alpha' },
      { expressId: 11, type: 'IfcWall', name: 'Wall Gamma' },
    ],
  });
  useViewerStore.setState({ ...fixtureModels(model), searchHighlightIndex: 0 });
}

function shiftToggle(container: HTMLElement, index: number) {
  const listbox = container.querySelector<HTMLElement>('[role="listbox"]');
  assert.ok(listbox, 'expected the results listbox');
  act(() => useViewerStore.setState({ searchHighlightIndex: index }));
  press(listbox, 'Enter', { shiftKey: true });
}

describe('SearchModalText additive toggle', () => {
  it('keeps the renderer highlight in step when Shift+Enter removes and re-adds a result', () => {
    seed();
    // A viewport Ctrl-click multi-selection already holds both walls in both channels.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(['m1:10', 'm1:11']),
      selectedEntity: { modelId: 'm1', expressId: 11 },
      selectedEntityIds: new Set([1010, 1011]),
      selectedEntityId: 1011,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 1);
    let state = useViewerStore.getState();
    assert.strictEqual(state.isEntitySelected({ modelId: 'm1', expressId: 11 }), false);
    assert.deepStrictEqual([...state.selectedEntityIds], [1010]);
    assert.strictEqual(state.selectedEntityId, 1010);

    shiftToggle(container, 1);
    state = useViewerStore.getState();
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 11 }));
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1010, 1011]);
    assert.strictEqual(state.selectedEntityId, 1011);
  });

  it('moves the scalar highlight to the new primary when the removed result was never in the renderer set', () => {
    seed();
    // "Select all" writes only the EntityRef channel; the scalar id still names Wall Gamma.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(['m1:10', 'm1:11']),
      selectedEntity: { modelId: 'm1', expressId: 11 },
      selectedEntityIds: new Set(),
      selectedEntityId: 1011,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 1);
    const state = useViewerStore.getState();
    assert.deepStrictEqual(state.selectedEntity, { modelId: 'm1', expressId: 10 });
    assert.strictEqual(state.selectedEntityIds.size, 0);
    assert.strictEqual(state.selectedEntityId, 1010);
  });

  it('clears the renderer highlight when the last toggled result is removed', () => {
    seed();
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 0);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds], [1010]);
    assert.strictEqual(useViewerStore.getState().selectedEntityId, 1010);

    shiftToggle(container, 0);
    const state = useViewerStore.getState();
    assert.strictEqual(state.selectedEntity, null);
    assert.strictEqual(state.selectedEntityIds.size, 0);
    assert.strictEqual(state.selectedEntityId, null);
  });

  it('highlights an assembly with its renderable parts and keeps parts another selected result still needs', () => {
    seed();
    // Wall Alpha stands in for a geometry-less assembly with parts 2001 and 2002;
    // Wall Gamma also resolves to the shared part 2002.
    const parts: Record<number, number[]> = { 1010: [2001, 2002], 1011: [2002] };
    useViewerStore.setState({
      cameraCallbacks: { resolveHighlightIds: (ids: number[]) => ids.flatMap((id) => parts[id] ?? []) },
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 0);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds].sort(), [1010, 2001, 2002]);
    shiftToggle(container, 1);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds].sort(), [1010, 1011, 2001, 2002]);

    shiftToggle(container, 0);
    let state = useViewerStore.getState();
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1011, 2002]);
    assert.strictEqual(state.selectedEntityId, 1011);

    shiftToggle(container, 1);
    state = useViewerStore.getState();
    assert.strictEqual(state.selectedEntityIds.size, 0);
    assert.strictEqual(state.selectedEntityId, null);
  });

  it('keeps a removed assembly\'s part highlighted when that part is itself a selected result', () => {
    seed();
    // Wall Gamma (1011) is one of Wall Alpha's renderable parts and is also selected on its own.
    const parts: Record<number, number[]> = { 1010: [1011, 2001] };
    let resolveCalls = 0;
    useViewerStore.setState({
      cameraCallbacks: {
        resolveHighlightIds: (ids: number[]) => {
          resolveCalls += 1;
          return ids.flatMap((id) => parts[id] ?? []);
        },
      },
      // Two more entities were already selected (both channels) from the viewport.
      selectedEntitiesSet: new Set(['m1:12', 'm1:13']),
      selectedEntity: { modelId: 'm1', expressId: 13 },
      selectedEntityIds: new Set([1012, 1013]),
      selectedEntityId: 1013,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 0);
    shiftToggle(container, 1);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds].sort(), [1010, 1011, 1012, 1013, 2001]);

    resolveCalls = 0;
    shiftToggle(container, 0);
    // One resolve for the removed result, one batched resolve for everything still selected.
    assert.strictEqual(resolveCalls, 2);
    const state = useViewerStore.getState();
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1011, 1012, 1013]);
    assert.strictEqual(state.selectedEntityId, 1011);
  });

  it('keeps a row-clicked assembly\'s part highlighted after Shift-toggling that part on and off', () => {
    seed();
    // Wall Gamma (1011) is one of Wall Alpha's renderable parts.
    const parts: Record<number, number[]> = { 1010: [1011, 2001] };
    // State a row click on Wall Alpha leaves (SearchModalText `commit`): renderer
    // channel holds the parts plus the assembly, the EntityRef set stays empty.
    useViewerStore.setState({
      cameraCallbacks: { resolveHighlightIds: (ids: number[]) => ids.flatMap((id) => parts[id] ?? []) },
      selectedEntitiesSet: new Set(),
      selectedEntity: { modelId: 'm1', expressId: 10 },
      selectedEntityIds: new Set([1011, 2001, 1010]),
      selectedEntityId: 1010,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 1);
    let state = useViewerStore.getState();
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 10 }), 'the row-clicked assembly joins the multi-selection');
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1010, 1011, 2001]);

    shiftToggle(container, 1);
    state = useViewerStore.getState();
    assert.strictEqual(state.isEntitySelected({ modelId: 'm1', expressId: 11 }), false);
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1010, 1011, 2001]);
    assert.deepStrictEqual(state.selectedEntity, { modelId: 'm1', expressId: 10 });
    assert.strictEqual(state.selectedEntityId, 1010);
  });

  it('keeps a scalar-only single selection highlighted when the first Shift-toggle adds another result', () => {
    seed();
    // A single selection lit only through the scalar id (e.g. a tree click), no renderer set.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(),
      selectedEntity: { modelId: 'm1', expressId: 10 },
      selectedEntityIds: new Set(),
      selectedEntityId: 1010,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 1);
    const state = useViewerStore.getState();
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 10 }));
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 11 }));
    assert.deepStrictEqual([...state.selectedEntityIds].sort(), [1010, 1011]);
    assert.strictEqual(state.selectedEntityId, 1011);
  });

  it('does not seed a stale single selection after the viewport was deselected', () => {
    seed();
    // Click Wall Alpha, then empty space: the deselect nulls the ids but keeps `selectedEntity`.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(),
      selectedEntity: { modelId: 'm1', expressId: 10 },
      selectedEntityIds: new Set(),
      selectedEntityId: null,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 1);
    const state = useViewerStore.getState();
    assert.deepStrictEqual([...state.selectedEntitiesSet], ['m1:11']);
    assert.deepStrictEqual([...state.selectedEntityIds], [1011]);
    assert.strictEqual(state.selectedEntityId, 1011);
  });

  it('keeps the single selection when its own row is ticked', () => {
    seed();
    // Wall Alpha is the single selection; its checkbox shows unticked because the set is empty.
    useViewerStore.setState({
      selectedEntitiesSet: new Set(),
      selectedEntity: { modelId: 'm1', expressId: 10 },
      selectedEntityIds: new Set([1010]),
      selectedEntityId: 1010,
    });
    const container = render(<SearchModalText results={RESULTS} availableModelIds={['m1']} onClose={() => {}} />);

    shiftToggle(container, 0);
    const state = useViewerStore.getState();
    assert.ok(state.isEntitySelected({ modelId: 'm1', expressId: 10 }));
    assert.deepStrictEqual([...state.selectedEntityIds], [1010]);
    assert.strictEqual(state.selectedEntityId, 1010);
  });
});
