/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The host answers the search shortcut until the real search window is there, and never both at once (#14702). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { runnableKeyboardBindings } from '@/lib/commands/dispatcher';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { SearchModalHost } from './ViewerLayoutLazyHosts.js';

const initial = useViewerStore.getState();
afterEach(async () => { await settle(); cleanup(); useViewerStore.setState(initial, true); });

const press = async () => {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
  await settle();
};
const owners = () => runnableKeyboardBindings().filter(({ id, layer }) => id === 'search.openAdvanced' && layer !== 'modal').length;

it('the shortcut opens, closes and opens the search window, with one owner all along', async () => {
  render(<SearchModalHost />);
  assert.equal(owners(), 1);
  await press();
  // The window's code arrives in its own time.
  for (let i = 0; i < 100 && !document.querySelector('[role="dialog"]'); i++) await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  for (const open of [true, false, true]) {
    assert.equal(document.querySelector('[role="dialog"]') !== null, open);
    assert.equal(useViewerStore.getState().searchModalOpen, open);
    assert.equal(owners(), 1);
    await press();
  }
});
