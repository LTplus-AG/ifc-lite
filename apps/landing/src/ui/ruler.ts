/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { get } from './dom.js';
import { length, round } from './length.js';
import { nudges, place, type Reading } from './margin.js';

/** The margin of the sheet: ten sizes on a logarithmic scale, and a red hand at the present one. */
export class Ruler {
  private readonly list = get('#ruler ol');
  private readonly hand = get('#ruler .hand');
  private readonly items = [...this.list.querySelectorAll('li')];
  private readonly links = this.items.map((item) => get<HTMLAnchorElement>('a', item));
  private stop = -1;

  constructor() {
    new ResizeObserver(() => {
      if (!this.list.clientHeight) return;
      nudges(this.list.clientHeight).forEach((by, index) => this.items[index].style.setProperty('--nudge', `${by.toFixed(1)}px`));
    }).observe(this.list);
  }

  frame(state: Reading): void {
    const at = Math.min(1, Math.max(0, place(state.metresPerPixel * innerHeight)));
    this.hand.style.transform = `translateY(${(at * 100).toFixed(2)}%)`;
    if (state.stop === this.stop) return;
    this.links[this.stop]?.removeAttribute('aria-current');
    this.links[state.stop].setAttribute('aria-current', 'location');
    this.stop = state.stop;
  }
}

/** A round length and a bar as long as it is in the picture. */
export class ScaleBar {
  private readonly bar = get('#bar');
  private readonly label = get('b', this.bar);
  private shown = 0;

  frame(state: Reading): void {
    const longest = Math.min(220, innerWidth * 0.4) * state.metresPerPixel;
    if (!(longest > 0)) return;
    const metres = round(longest);
    this.bar.style.setProperty('--w', `${(metres / state.metresPerPixel).toFixed(1)}px`);
    if (metres === this.shown) return;
    this.shown = metres;
    this.label.textContent = length(metres);
  }
}
