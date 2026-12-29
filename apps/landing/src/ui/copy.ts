/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { make } from './dom.js';

/** Says the result aloud. The button keeps its name, so a screen reader would not notice the new word on it. */
const said = make('p', 'sr');

async function copy(button: HTMLElement, text: string): Promise<void> {
  if (button.dataset.busy) return;
  const label = [...button.childNodes];
  button.dataset.busy = 'true';
  button.style.minWidth = `${button.offsetWidth}px`;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    said.textContent = 'Copied';
  } catch (error) {
    console.warn('[copy] the browser refused the clipboard', error);
    button.textContent = 'Select and copy';
    said.textContent = 'Not copied. Select the text and copy it.';
  }
  setTimeout(() => {
    button.replaceChildren(...label);
    // The command can change width when the phone rotates.
    button.style.removeProperty('min-width');
    said.textContent = '';
    delete button.dataset.busy;
  }, 1600);
}

export function setUpCopying(): void {
  said.setAttribute('role', 'status');
  document.body.append(said);
  for (const button of document.querySelectorAll<HTMLElement>('[data-copy]')) {
    button.addEventListener('click', () => void copy(button, button.dataset.copy ?? ''));
  }
  for (const figure of document.querySelectorAll('.code')) {
    const button = make('button', 'copy', 'Copy');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-label', `Copy: ${figure.querySelector('figcaption')?.textContent ?? 'code'}`);
    button.addEventListener('click', () => void copy(button, figure.querySelector('pre')?.textContent ?? ''));
    figure.append(button);
  }
}
