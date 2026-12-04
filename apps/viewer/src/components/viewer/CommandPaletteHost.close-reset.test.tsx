/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: closing the palette clears the cold-load query and the IME
 * composition flag. That reset ran in an effect, so the closing commit still
 * showed the old query before a second commit cleared it.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { BimReactContext } from '@/sdk/BimProvider';
import { resetAgentBridgeStateForTests } from '@/lib/agent-bridge/state';
import { viewerBim, seed, model, parseHelloWall } from '@/test/agent-tools-fixture';
import { useViewerStore } from '@/store';
import { cleanup, renderCommits, advance, type as typeInto } from '@/test/render';
import { CommandPaletteHost } from './CommandPaletteHost';

const initial = useViewerStore.getState();
afterEach(async () => {
  cleanup();
  document.getElementById('palette-exit-animation')?.remove();
  resetAgentBridgeStateForTests();
  useViewerStore.setState(initial);
  await advance(0);
});

test('#12305 CommandPaletteHost clears the cold query on the commit that closes it', async () => {
  seed([model('hello', await parseHelloWall())]);
  let changeOpen!: (open: boolean) => void;
  function Harness() {
    const [open, setOpen] = useState(true);
    changeOpen = setOpen;
    return <BimReactContext.Provider value={viewerBim()}>
      <CommandPaletteHost open={open} onOpenChange={setOpen} />
    </BimReactContext.Provider>;
  }
  // Happy DOM doesn't load the viewer CSS. Give Radix an exit animation so
  // a stale cold dialog would still be visible on the closing commit.
  const animation = document.createElement('style');
  animation.id = 'palette-exit-animation';
  animation.textContent = '[data-state="closed"] { animation-name: palette-exit; }';
  document.head.appendChild(animation);
  const searchText = () => document.querySelector<HTMLInputElement>('input[type="search"]')?.value ?? null;
  const ui = renderCommits(<Harness />, searchText);
  const cold = document.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(cold, 'the cold-load dialog is up synchronously');
  typeInto(cold, 'stale cold query');
  act(() => cold.dispatchEvent(new window.Event('compositionstart', { bubbles: true })));
  await act(async () => { await import('./CommandPalette'); });
  assert.equal(searchText(), 'stale cold query', 'the composing cold input keeps the typed text');
  assert.equal(ui.during(() => changeOpen(false))[0], null, 'the loaded palette replaces the composing cold input on the closing commit');
});
