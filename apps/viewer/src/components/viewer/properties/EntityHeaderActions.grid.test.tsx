/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14108: the Properties header's eye on a selected grid follows the same rule
 * as the hierarchy: a grid and its axes hide each other, and isolation does not
 * take them off screen.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { EntityHeaderActions } from './EntityHeaderActions.js';

const FIXTURE = new URL('../../../../../../rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc', import.meta.url);
const GRID = 80, SLAB = 96, AXES = [52, 55, 58, 62];
const originalState = useViewerStore.getState();

beforeEach(() => { setLocale('en'); useViewerStore.setState(originalState, true); });
afterEach(() => { cleanup(); useViewerStore.setState(originalState, true); });

async function mountHeader(selectedEntityId: number) {
  const bytes = await readFile(FIXTURE);
  const ifcDataStore = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  useViewerStore.setState({ ifcDataStore, selectedEntityId });
  const container = render(<EntityHeaderActions />);
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const press = async (label: string) => {
    const target = button(label);
    assert.ok(target, `${label} in ${[...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join(', ')}`);
    click(target);
    await settle();
  };
  const set = async (update: (state: typeof originalState) => void) => { act(() => update(useViewerStore.getState())); await settle(); };
  const hidden = () => [...useViewerStore.getState().hiddenEntities].sort((a, b) => a - b);
  return { press, set, hidden, button };
}

test('#14108 Show on a grid the hierarchy hid brings its axes back too', async () => {
  const { press, set, hidden, button } = await mountHeader(GRID);
  await set((s) => s.hideEntities([GRID, ...AXES]));
  await press('Show');
  assert.deepEqual(hidden(), []);
  assert.ok(button('Hide'));
});

test('#14108 Show on one axis of a hidden grid brings back that axis alone', async () => {
  const { press, set, hidden } = await mountHeader(55);
  await set((s) => s.hideEntities([GRID]));
  await press('Show');
  assert.deepEqual(hidden(), [52, 58, 62]);
});

test('#14108 a grid outside the isolation is drawn, so the header offers Hide; a slab offers Show', async () => {
  const { set, button } = await mountHeader(SLAB);
  await set((s) => s.isolateEntities([1]));
  await set(() => useViewerStore.setState({ selectedEntityId: GRID }));
  assert.ok(button('Hide'));
  await set(() => useViewerStore.setState({ selectedEntityId: SLAB }));
  assert.ok(button('Show'));
});
