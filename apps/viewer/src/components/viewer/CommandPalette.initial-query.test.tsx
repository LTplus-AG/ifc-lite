/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '0.0.0-test';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, renderCommits } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { CommandPalette } from './CommandPalette.js';
import { retryWebGPU } from '@/hooks/useWebGPU.js';
import type { BimContext } from '@ifc-lite/sdk';
import { BimReactContext } from '@/sdk/BimProvider.js';
import { formFactorState } from '@/test/form-factor-state';

beforeEach(() => {
  setLocale('en');
  localStorage.clear();
  useViewerStore.setState({
    ...formFactorState(false), models: new Map(),
    sidebarActivePanel: 'properties', scriptPanelVisible: false, chatPanelVisible: false,
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  useViewerStore.setState({
    sidebarActivePanel: 'properties', scriptPanelVisible: false, chatPanelVisible: false,
  });
});

test('#12305 the command search commits a changed initial query immediately', async () => {
  await retryWebGPU();
  const palette = (query: string) => (
    <BimReactContext.Provider value={{} as BimContext}>
      <CommandPalette open initialQuery={query} onOpenChange={() => {}} />
    </BimReactContext.Provider>
  );
  const search = () => document.body.querySelector<HTMLInputElement>('input[role="combobox"]')?.value;
  const view = renderCommits(palette('chat'), search);
  assert.equal(search(), 'chat');
  assert.equal(view.rerender(palette('cost'))[0], 'cost');

  view.rerender(palette(''));
  const input = document.body.querySelector('input[role="combobox"]');
  const first = document.body.querySelector('[role="option"]');
  assert.ok(first?.id, 'the browse list has a first option');
  assert.equal(input?.getAttribute('aria-activedescendant'), first.id, 'the old Cost match does not retain selection');
});

test('#13220 the open-time refocus leaves focus on a palette control the user moved to', async () => {
  await retryWebGPU();
  const frames: FrameRequestCallback[] = [];
  const realFrame = globalThis.requestAnimationFrame;
  const realCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = () => {};
  const flushFrames = () => { for (const callback of frames.splice(0)) callback(0); };
  try {
    const palette = (query: string) => (
      <BimReactContext.Provider value={{} as BimContext}>
        <CommandPalette open initialQuery={query} onOpenChange={() => {}} />
      </BimReactContext.Provider>
    );
    const view = renderCommits(palette(''), () => null);
    const close = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]');
    assert.ok(close, 'the palette has a close button');
    close.focus();
    flushFrames();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Close');
    // Lost focus, or focus on the panel itself, still moves to the search. (Focus outside the
    // dialog cannot be staged here: Radix's trap moves it back inside first.)
    const panel = close.closest<HTMLElement>('[data-dialog-panel]');
    assert.ok(panel, 'the palette renders a dialog panel');
    const option = () => document.body.querySelector<HTMLElement>('[role="option"]')!;
    assert.ok(option(), 'the browse list has an option');
    for (const [query, leave] of [['lost', () => close.blur()], ['panel', () => panel.focus()]] as const) {
      close.focus();
      leave();
      view.rerender(palette(query));
      flushFrames();
      assert.equal(document.activeElement?.getAttribute('aria-label'), 'Search commands', query);
    }
    // An option is not a control to stay on: arrow keys and Enter live on the search.
    cleanup();
    frames.length = 0;
    renderCommits(palette(''), () => null);
    option().focus();
    assert.equal(document.activeElement?.getAttribute('role'), 'option');
    flushFrames();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Search commands', 'option');
  } finally {
    cleanup();
    globalThis.requestAnimationFrame = realFrame;
    globalThis.cancelAnimationFrame = realCancel;
  }
});
