/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STOPS } from '../world/journey.js';
import { placeOf } from './places.js';

/**
 * Browsers limit how often an address may change, and with each change they draw their own window anew, which can hold
 * the page up. So it waits until nobody has scrolled for this many turns of this many milliseconds. A page that hangs in
 * the middle of a scroll uses up one turn only, and then it hears that the scroll goes on.
 */
const TURNS = 4;
const TURN = 100;

/** What this needs of the browser. Replacing the address moves nothing and fires no `hashchange`. */
interface Bar {
  hash(): string;
  replace(address: string): void;
}

const browser: Bar = {
  hash: () => location.hash,
  replace: (address) => history.replaceState(null, '', address.startsWith('#') ? address : location.pathname),
};

/** What this needs of the page. */
interface Reading {
  /** The sheet that is being read, also while there is no picture yet and nobody has called `at`. */
  stop(): number;
  /** The address of a sheet, with the depth that is open. */
  addressOf(stop: number): string;
  /** Behind the index, or without the picture, the address stays. Whoever ends that says so with `uncovered`. */
  busy(): boolean;
}

/** The address names the sheet and the depth that are being read, so a copied link or a reload leads back to them. */
export class Address {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private shown: number;
  /** The visitor has gone somewhere that is not in the address yet. */
  private due = false;
  /** Flights that have not ended. A new one ends the one before a moment later. */
  private flights = 0;
  /** A flight has ended, and no frame has told its sheet yet. */
  private landed = false;

  constructor(private readonly reading: Reading, private readonly bar: Bar = browser) {
    this.shown = reading.stop();
  }

  /** The sheet in the picture, every frame. */
  at(stop: number): void {
    if (stop === this.shown && !this.landed) return;
    this.shown = stop;
    this.landed = false;
    this.changed();
  }

  /** The page has scrolled. The picture itself does not tell: near a stop it rests while the visitor scrolls on. */
  scrolled(): void {
    if (this.timer !== undefined) this.wait();
  }

  /** Under way the address stays: a link has set it to where the flight goes. */
  async during(flight: Promise<boolean>): Promise<boolean> {
    this.flights += 1;
    try {
      return await flight;
    } finally {
      this.flights -= 1;
      this.landed = true;
      this.wait();
    }
  }

  /** The visitor is at another sheet, or has opened or closed a depth. */
  changed(): void {
    this.due = true;
    this.wait();
  }

  /** The page goes out of sight, maybe for good. What waits is written now, so that coming back leads to the right sheet. */
  leave(): void {
    if (this.due) this.write();
  }

  /** The index was closed. Its own address goes at once; one that a link in it has set leads on. */
  uncovered(): void {
    const place = placeOf(this.bar.hash());
    if (place && 'index' in place) this.follow();
    else this.changed();
  }

  private wait(turns = TURNS): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (turns > 1) this.wait(turns - 1);
      else this.write();
    }, TURN);
  }

  private write(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.due = false;
    if (!this.flights && !this.reading.busy()) this.follow();
  }

  private follow(): void {
    const wanted = this.reading.addressOf(this.reading.stop());
    const [here, there] = [placeOf(this.bar.hash()), placeOf(wanted)];
    // Another name for the same place stays, such as an anchor of the page before this one.
    if (here && there && 'stop' in here && 'stop' in there && here.stop === there.stop && here.depth === there.depth) return;
    // The first sheet needs no name.
    const bare = wanted === `#${STOPS[0].id}`;
    if (bare && !this.bar.hash()) return;
    this.bar.replace(bare ? '' : wanted);
  }
}
