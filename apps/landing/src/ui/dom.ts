/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The element the shell promises to have. Its absence is a mistake in index.html, not a state to handle. */
export function get<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`${selector} is missing from the page`);
  return found;
}

export function make(tag: string, className = '', text = ''): HTMLElement {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

const root = document.documentElement;
/** False in the plain document: no WebGL, or the picture gave up. */
export const isWorld = (): boolean => root.classList.contains('world');
export const setWorld = (state: 'live' | 'plain'): void => {
  root.classList.toggle('live', state === 'live');
  if (state === 'plain') root.classList.replace('world', 'gave-up');
};
