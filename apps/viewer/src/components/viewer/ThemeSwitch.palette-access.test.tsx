/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { activate, cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { getLocale, registerLocale, setLocale } from '@/i18n';
import { commandPaletteDe } from '@/i18n/locales/de/command-palette';
import { commandPaletteRu } from '@/i18n/locales/ru/command-palette';
import { THEME_STORAGE_KEY } from '@/lib/theme-preference';
import { paletteSurfaceCommands } from './surface-commands';
import { searchCommands } from './commandPaletteSearch';
import { RegisteredPaletteOption } from './command-palette-option';
import { ThemeSwitch } from './ThemeSwitch';

const initial = useViewerStore.getState();
const locale = getLocale();
const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
  document.documentElement.classList.toggle('dark', initial.theme === 'dark');
  document.documentElement.dataset.theme = initial.theme;
  if (savedTheme === null) localStorage.removeItem(THEME_STORAGE_KEY);
  else localStorage.setItem(THEME_STORAGE_KEY, savedTheme);
  setLocale(locale);
});
function rows() { return paletteSurfaceCommands({ canEditInSession: true }, () => {}); }
function themeRow() {
  const row = rows().find(c => c.id === 'pref:theme');
  assert.ok(row);
  return row;
}
it('the palette theme action and the mounted switch share one stored preference (#8947)', () => {
  useViewerStore.setState({ themePreference: 'system', theme: 'dark' });
  const ui = render(<ThemeSwitch />);
  assert.equal(ui.querySelector('button')?.getAttribute('data-theme-switch'), 'system');
  assert.equal(themeRow().stateKey, 'settings.general.themeDark');
  act(() => themeRow().action());
  // The palette pins the theme it switches to; the switch's icon follows.
  assert.equal(useViewerStore.getState().theme, 'light');
  assert.equal(ui.querySelector('button')?.getAttribute('data-theme-switch'), 'light');
  assert.equal(themeRow().stateKey, 'settings.general.themeLight');
  assert.equal(localStorage.getItem(THEME_STORAGE_KEY), 'light');
  assert.equal(document.documentElement.dataset.theme, 'light');
});
for (const [locale, catalogue, label, inlineAlias] of [
  ['en', {}, 'Theme', 'recent queries'],
  ['de', commandPaletteDe, 'Design', 'letzte Suchanfragen'],
  ['ru', commandPaletteRu, 'Тема', 'недавние запросы'],
] as const) it(`registry label reaches the palette theme row in ${locale} (#8947)`, () => {
  if (locale !== 'en') registerLocale(locale, catalogue);
  setLocale(locale);
  const ui = render(<RegisteredPaletteOption commandId="pref:theme" query="" id="theme" index={0} selected={false} onActivate={() => themeRow().action()} onHover={() => {}} />);
  assert.ok(ui.textContent?.includes(label));
  act(() => useViewerStore.setState({ themePreference: 'light', theme: 'light' }));
  activate(ui.querySelector('button')!, ' ');
  assert.equal(useViewerStore.getState().theme, 'dark');
  assert.ok(searchCommands(rows(), inlineAlias, []).some(row => row.id === 'search:inline'));
});
