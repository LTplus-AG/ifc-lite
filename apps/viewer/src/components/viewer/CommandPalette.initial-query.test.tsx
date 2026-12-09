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
