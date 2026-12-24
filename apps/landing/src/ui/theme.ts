/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { get } from './dom.js';

const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const isDark = (): boolean => (root.dataset.theme ? root.dataset.theme === 'dark' : system.matches);

export function setUpTheme(): void {
  const button = get<HTMLButtonElement>('[data-theme-toggle]');
  const name = (): void => {
    button.textContent = isDark() ? 'Light paper' : 'Dark paper';
  };
  button.hidden = false;
  name();
  system.addEventListener('change', name);
  button.addEventListener('click', () => {
    const theme = isDark() ? 'light' : 'dark';
    root.dataset.theme = theme;
    try {
      localStorage.setItem('ifclite-theme', theme);
    } catch (error) {
      console.warn('[theme] could not be saved', error);
    }
    name();
  });
}
