/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STOPS } from '../world/journey.js';
import { placeOf } from './places.js';

/** Browsers limit how often an address may change, so it waits until the visitor has stayed this long. */
const PAUSE = 400;

/** What this needs of the browser. Replacing the address moves nothing and fires no `hashchange`. */
interface Bar {
  hash(): string;
  replace(address: string): void;
}

const browser: Bar = {
  hash: () => location.hash,
  replace: (address) => history.replaceState(null, '', address.startsWith('#') ? address : location.pathname),
};

/** The address names the sheet and the depth that are being read, so a copied link or a reload leads back to them. */
export class Address {
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * `addressOf` a sheet as it is read now. While it is `busy`, under way or behind the index, the address stays: whoever
   * ends that says so with `changed` or `uncovered`.
   */
  constructor(
    private stop: number,
    private readonly addressOf: (stop: number) => string,
    private readonly busy: () => boolean,
    private readonly bar: Bar = browser,
  ) {}

  /** The sheet in the picture, every frame. */
  at(stop: number): void {
    if (stop === this.stop) return;
    this.stop = stop;
    this.changed();
  }

  /** A depth was opened or closed, or a flight has ended. */
  changed(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.busy()) this.follow();
    }, PAUSE);
  }

  /** The index was closed. Its own address goes at once; one that a link in it has set leads on. */
  uncovered(): void {
    const place = placeOf(this.bar.hash());
    if (place && 'index' in place) this.follow();
    else this.changed();
  }

  private follow(): void {
    const wanted = this.addressOf(this.stop);
    const [here, there] = [placeOf(this.bar.hash()), placeOf(wanted)];
    // Another name for the same place stays, such as an anchor of the page before this one.
    if (here && there && 'stop' in here && 'stop' in there && here.stop === there.stop && here.depth === there.depth) return;
    // The first sheet needs no name.
    const bare = wanted === `#${STOPS[0].id}`;
    if (bare && !this.bar.hash()) return;
    this.bar.replace(bare ? '' : wanted);
  }
}
