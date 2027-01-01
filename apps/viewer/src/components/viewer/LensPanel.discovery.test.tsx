/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The color-by editor's dropdowns are discovered on demand. An edit or another
 * model drops what was discovered, and the open editor must get it back.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { tabularFixtureStore } from '@/test/tabular-store-fixture.js';
import { LensPanel } from './LensPanel.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

const PSET = 'Attribute User Text';
const model = (id: string, idOffset: number) =>
  ({ ...fixtureModel(id, { idOffset }), maxExpressId: 3, ifcDataStore: tabularFixtureStore() });

const button = (root: ParentNode, label: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
  assert.ok(found, `button "${label}"`);
  return found;
};

/** The property sets the open editor offers, read from its dropdown. */
async function offeredSets(root: HTMLElement): Promise<string[]> {
  const trigger = button(root, 'Select property set...');
  click(trigger);
  await advance(10);
  const popup = document.body.querySelector('[data-testid="searchable-select-popup"]');
  assert.ok(popup, 'the property set dropdown opens');
  const names = [...popup.querySelectorAll('button')].map((el) => el.textContent ?? '');
  click(trigger);
  await advance(10);
  return names;
}

/** A new color-by lens with source Property, its property sets discovered. */
async function openPropertyEditor(): Promise<HTMLElement> {
  act(() => useViewerStore.setState({ ...fixtureModels(model('A', 0)), discoveredLensData: null }));
  const root = render(<LensPanel />);
  click(button(root, 'New automatic coloring'));
  const source = root.querySelector('select');
  assert.ok(source);
  act(() => { source.value = 'property'; source.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await waitFor(() => !!useViewerStore.getState().discoveredLensData?.propertySets, 'the first discovery');
  assert.deepEqual(await offeredSets(root), [PSET]);
  return root;
}

describe('Lens panel color-by dropdowns', () => {
  it('fill again after an edit', async () => {
    const root = await openPropertyEditor();
    act(() => useViewerStore.setState((state) => ({ mutationVersion: state.mutationVersion + 1 })));
    await settle();
    await advance(20);
    assert.deepEqual(await offeredSets(root), [PSET]);
  });

  it('fill again after a second model is loaded', async () => {
    const root = await openPropertyEditor();
    act(() => useViewerStore.setState((state) => ({ models: new Map([...state.models, ['B', model('B', 100)]]) })));
    await settle();
    await advance(20);
    assert.deepEqual(await offeredSets(root), [PSET]);
  });
});
