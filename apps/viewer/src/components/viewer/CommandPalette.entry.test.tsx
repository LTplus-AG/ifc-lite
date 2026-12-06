/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '0.0.0-test';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, renderCommits, type as typeInto, advance, waitFor, press } from '@/test/render.js';
import { renderViewerLayout } from '@/test/viewer-layout-harness.js';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { CommandPalette } from './CommandPalette.js';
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

test('the visible ribbon Commands button opens the palette (#5862)', async () => {
  const layout = renderViewerLayout();
  const button = [...layout.querySelectorAll('button')]
    .find((candidate) => candidate.textContent?.includes('Commands…'));
  assert.ok(button, 'the ribbon exposes the Commands button');
  button.focus();
  click(button);
  const pending = document.body.querySelector('[role="dialog"]');
  assert.ok(pending, 'first open mounts the loading dialog');
  assert.ok(pending.querySelector('output'), 'first open exposes the cancellable loading shell');
  const loadingInput = pending.querySelector('input');
  assert.ok(loadingInput, 'cold activation accepts typing before the chunk arrives (#8947)');
  typeInto(loadingInput, 'discard this query');
  press(pending, 'Escape');
  // Await the same module as React.lazy, then flush its settled render instead
  // of guessing how long the chunk takes (#8947, review5810158119).
  await act(async () => { await import('./CommandPalette.js'); });
  assert.equal(document.body.querySelector('[role="dialog"]'), null,
    'Escape cancels the pending open; a late chunk must not reopen it (#8947)');
  await waitFor(() => document.activeElement === button,
    'pending Escape restores the original Commands launcher');
  click(button);
  await waitFor(() => document.body.querySelector('[role="dialog"][aria-label="Command palette"]') !== null,
    'the first Commands activation must load and open the palette');
  await waitFor(() => document.activeElement?.getAttribute('role') === 'combobox',
    'the lazily mounted search input must receive keyboard focus');
  assert.equal(document.querySelector<HTMLInputElement>('[role="combobox"]')?.value, '',
    'cancelling the loading dialog must discard its query on reopen (#8947)');
});

test('Cost and AI Chat palette rows open their panels (#5862)', async () => {
  render(
    <BimReactContext.Provider value={{} as BimContext}>
      <CommandPalette open initialQuery="cost" onOpenChange={() => {}} />
    </BimReactContext.Provider>,
  );
  const input = document.body.querySelector('input') as HTMLInputElement;
  assert.equal(input.value, 'cost', 'the first-load query reaches the real command search (#8947)');
  await advance(0);
  assert.equal(input.selectionStart, input.value.length, 'cold-query handoff keeps the insertion caret (#8947)');
  assert.equal(input.selectionEnd, input.value.length, 'cold-query handoff does not select the buffered query (#8947)');
  const cost = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((row) => row.getAttribute('aria-label') === 'Cost');
  assert.ok(cost, 'Cost is searchable');
  click(cost);
  await advance(50);
  assert.equal(useViewerStore.getState().sidebarActivePanel, 'cost');

  cleanup();
  render(
    <BimReactContext.Provider value={{} as BimContext}>
      <CommandPalette open onOpenChange={() => {}} />
    </BimReactContext.Provider>,
  );
  typeInto(document.body.querySelector('input') as HTMLInputElement, 'chat');
  const chat = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((row) => row.getAttribute('aria-label') === 'AI Chat');
  assert.ok(chat, 'AI Chat is searchable');
  click(chat);
  await advance(50);
  const state = useViewerStore.getState();
  assert.equal(state.scriptPanelVisible, true);
  assert.equal(state.chatPanelVisible, true);
});

test('#12305 the command search commits a changed initial query immediately', () => {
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
