/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { get, isWorld } from './dom.js';

/** The index: a footer in the plain document, a sheet laid over the picture otherwise. */
export class IndexSheet {
  private readonly footer = get('#index');
  private readonly closer = get<HTMLButtonElement>('[data-close-index]');
  private readonly dialog = document.createElement('dialog');

  constructor(private readonly onCover: (covered: boolean) => void) {
    this.dialog.className = 'sheet-index';
    this.dialog.setAttribute('aria-labelledby', 'index-h');
    this.closer.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.onCover(false));
  }

  lift(): void {
    this.footer.replaceWith(this.dialog);
    this.dialog.append(this.footer);
    this.closer.hidden = false;
  }

  drop(): void {
    if (this.dialog.open) this.dialog.close();
    if (this.dialog.isConnected) this.dialog.replaceWith(this.footer);
    this.closer.hidden = true;
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(at = 'index'): void {
    if (!isWorld()) return;
    if (!this.dialog.open) {
      const current = document.querySelector('#ruler [aria-current]')?.getAttribute('href');
      for (const link of this.footer.querySelectorAll('.register .t')) {
        if (link.getAttribute('href') === current) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
      this.dialog.showModal();
    }
    this.onCover(true);
    if (at === 'index') {
      this.dialog.scrollTop = 0;
      get('#index-h').focus({ preventScroll: true });
    } else {
      const heading = get(`#${at} h3`);
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      get(`#${at}`).scrollIntoView();
    }
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }
}

