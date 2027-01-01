/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { setLocale } from '@/i18n';
import { EVENT_SHOW_SHORTCUTS } from '@/lib/tours/events';
import { cleanup, click, render, settle } from '@/test/render.js';
import { HelpMenu } from './HelpMenu';

afterEach(() => { cleanup(); setLocale('en'); });

const open = async (root: HTMLElement) => {
  const trigger = root.querySelector<HTMLButtonElement>('button[aria-label="Help"]');
  assert.ok(trigger, 'the title bar offers Help');
  act(() => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  await settle();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

it('Help opens the shortcuts, the tours, the news and About, each on its own page', async () => {
  const pages: string[] = [];
  const record = (event: Event) => pages.push((event as CustomEvent<{ tab: string }>).detail.tab);
  window.addEventListener(EVENT_SHOW_SHORTCUTS, record);
  try {
    const root = render(<HelpMenu />);
    assert.deepEqual((await open(root)).map((row) => row.textContent), ['Shortcuts', 'Guided Tours', "What's New", 'About']);
    for (let index = 0; index < 4; index++) {
      const rows = document.querySelector('[role="menuitem"]') ? [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')] : await open(root);
      click(rows[index]);
      await settle();
    }
    assert.deepEqual(pages, ['shortcuts', 'learn', 'whatsnew', 'about']);
  } finally {
    window.removeEventListener(EVENT_SHOW_SHORTCUTS, record);
  }
});
