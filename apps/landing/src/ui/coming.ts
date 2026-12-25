/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Says when the page tells its visitor that what was chosen is still coming. How it says so is up to the title block. */
import type { WorldState } from '../world/api.js';
import type { Mode } from '../world/contract.js';

/** Milliseconds the visitor stands still, or after a click on a way of drawing, before anything is said. Most waits are over by then. */
export const AFTER = 1000;
/** Milliseconds it then stays at least, or it would only flash. */
export const LEAST = 500;
/** Whoever moves less than this in that time, in stops, stands still. It need not be right at a stop: a scroll ends anywhere. */
const STEP = 0.02;
/** The same in screens the page was scrolled. */
const SCROLL = 0.05;

export type Waiting = Pick<WorldState, 'stop' | 't' | 'ready' | 'lost' | 'mode' | 'shown'>;

export class Coming {
  private stop = -1;
  /** Where the visitor was when the time began. */
  private from = 0;
  private mode: Mode | null = null;
  /** When it appeared, or null while it is not there. */
  private since: number | null = null;
  /** Until it appears, or until it may go. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  private look: number | undefined;
  /** Stops at which it was read out. */
  private readonly told = new Set<number>();

  /**
   * `show` gets the way of drawing that is on its way, or null. `say` is for those who listen, once for each stop.
   * `scrolled` is how far down the page is, in screens.
   */
  constructor(private readonly show: (mode: Mode | null) => void, private readonly say: (mode: Mode) => void, private readonly scrolled: () => number) {}

  /** With every picture. None may come for a long time, so whatever has to happen in between has a timer. */
  frame({ stop, t, ready, lost, mode, shown }: Waiting): void {
    // It belongs to the sheet it was said of.
    if (stop !== this.stop) this.end();
    this.stop = stop;
    if (lost || (ready && mode === shown)) {
      this.over();
      return;
    }
    const same = mode === this.mode;
    const moves = Math.abs(t - this.from) >= STEP;
    this.mode = mode;
    if (moves) this.from = t;
    if (this.since !== null) {
      // It may have been about to go.
      this.stopTimer();
      if (!same) this.show(mode);
    } else if (moves || !same || this.timer === undefined) {
      this.begin(mode);
    }
  }

  private begin(mode: Mode): void {
    this.stopTimer();
    const from = this.scrolled();
    this.timer = setTimeout(() => {
      // While new shaders hold the page up no picture comes, and the visitor may have scrolled all the time. The browser
      // knows how far with its next frame.
      this.look = requestAnimationFrame(() => {
        if (Math.abs(this.scrolled() - from) < SCROLL) this.appear(mode);
        else this.begin(mode);
      });
    }, AFTER);
  }

  /** At once, whatever it was waiting for. */
  end(): void {
    this.stopTimer();
    if (this.since === null) return;
    this.since = null;
    this.show(null);
  }

  private appear(mode: Mode): void {
    this.timer = this.look = undefined;
    this.since = performance.now();
    this.show(mode);
    if (this.told.has(this.stop)) return;
    this.told.add(this.stop);
    this.say(mode);
  }

  private over(): void {
    const left = this.since === null ? 0 : this.since + LEAST - performance.now();
    if (left <= 0) this.end();
    else this.timer ??= setTimeout(() => this.end(), left);
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    if (this.look !== undefined) cancelAnimationFrame(this.look);
    this.timer = this.look = undefined;
  }
}
