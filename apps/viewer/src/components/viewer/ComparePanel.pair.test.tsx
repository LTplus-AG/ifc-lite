/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Compare panel repairs its A/B pair whenever the loaded models change.
 * A pair that is still valid must survive that, in either order.
 */

import '@/test/setup-dom.js';
import '@/test/content-fixture.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ComparePanel } from './ComparePanel.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

function mount(): HTMLElement {
  act(() => useViewerStore.setState({
    ...fixtureModels(fixtureModel('model-a'), fixtureModel('model-b'), fixtureModel('model-c')),
    compareBaseModelId: null, compareHeadModelId: null, compareResult: null,
  }));
  return render(<ComparePanel />);
}

/** The panel labels its base picker "A" and its head picker "B", whatever the models are called. */
type Side = 'A' | 'B';
const picker = (root: HTMLElement, side: Side): HTMLSelectElement => {
  const select = root.querySelector<HTMLSelectElement>(`select[aria-label="${side}"]`);
  assert.ok(select);
  return select;
};
function pick(root: HTMLElement, side: Side, id: string): void {
  const select = picker(root, side);
  act(() => { select.value = id; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
}
const pair = (root: HTMLElement) => [picker(root, 'A').value, picker(root, 'B').value];

/** Base model-b, head model-a, picked the way a user swaps the default pair. */
function swapped(): HTMLElement {
  const root = mount();
  assert.deepEqual(pair(root), ['model-a', 'model-b'], 'the first two models are the default pair');
  pick(root, 'A', 'model-b');
  pick(root, 'B', 'model-a');
  assert.deepEqual(pair(root), ['model-b', 'model-a']);
  return root;
}

describe('Compare panel model pair', () => {
  it('keeps a swapped pair when a model is hidden', async () => {
    const root = swapped();
    act(() => useViewerStore.getState().setModelVisibility('model-c', false));
    await settle();
    assert.deepEqual(pair(root), ['model-b', 'model-a']);
  });

  it('keeps the first model as head when a model is hidden', async () => {
    const root = swapped();
    pick(root, 'A', 'model-c');
    act(() => useViewerStore.getState().setModelVisibility('model-b', false));
    await settle();
    assert.deepEqual(pair(root), ['model-c', 'model-a']);
  });

  it('keeps a swapped pair when the third model is removed', async () => {
    const root = swapped();
    act(() => useViewerStore.getState().removeModel('model-c'));
    await settle();
    assert.deepEqual(pair(root), ['model-b', 'model-a']);
  });

  it('keeps a swapped pair when the panel is closed and opened again', () => {
    swapped();
    cleanup();
    assert.deepEqual(pair(render(<ComparePanel />)), ['model-b', 'model-a']);
  });

  it('replaces only the removed side, never with the model on the other side', async () => {
    const root = swapped();
    act(() => useViewerStore.getState().removeModel('model-a'));
    await settle();
    assert.deepEqual(pair(root), ['model-b', 'model-c']);
  });
});
