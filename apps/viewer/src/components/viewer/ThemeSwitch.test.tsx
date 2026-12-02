/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The header's one theme control: its icon is hidden from assistive tech, so
 * its accessible name says what it is and the stored preference in words;
 * the menu offers the brand's three values.
 */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { THEME_STORAGE_KEY } from '@/lib/theme-preference';
import { ThemeSwitch } from './ThemeSwitch';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState({ theme: initial.theme, themePreference: initial.themePreference });
  localStorage.removeItem(THEME_STORAGE_KEY);
});

function themeButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[data-theme-switch]');
  assert.ok(button, 'the theme switch rendered');
  return button;
}

function openMenu(button: HTMLElement) {
  act(() => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
  });
}

it('names itself and states the stored preference in words', () => {
  useViewerStore.setState({ themePreference: 'system', theme: 'dark' });
  const button = themeButton(render(<ThemeSwitch />));
  assert.equal(button.getAttribute('aria-label'), resolve('ribbon.themeMenuSystemTooltip'));
  assert.equal(button.getAttribute('data-theme-switch'), 'system');
});

it('offers System, Light and Dark, and a choice stores and applies it', () => {
  useViewerStore.setState({ themePreference: 'system', theme: 'light' });
  const button = themeButton(render(<ThemeSwitch />));
  openMenu(button);
  const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  assert.deepEqual(items.map((el) => el.textContent?.trim()), [
    resolve('settings.general.themeSystem'),
    resolve('settings.general.themeLight'),
    resolve('settings.general.themeDark'),
  ]);
  assert.equal(items[0].getAttribute('aria-checked'), 'true');

  act(() => items[2].click());
  const state = useViewerStore.getState();
  assert.equal(state.themePreference, 'dark');
  assert.equal(state.theme, 'dark');
  assert.equal(localStorage.getItem(THEME_STORAGE_KEY), 'dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.equal(button.getAttribute('aria-label'), resolve('ribbon.themeMenuDarkTooltip'));
});
