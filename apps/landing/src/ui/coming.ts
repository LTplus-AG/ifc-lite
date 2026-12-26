/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Says when the page tells its visitor that what was chosen is still coming. How it says so is up to the title block. */
import type { WorldState } from '../world/api.js';
import type { Mode } from '../world/contract.js';
import { STOPS } from '../world/journey.js';

/** Milliseconds the visitor stands still, or after a click on a way of drawing, before anything is said. Most waits are over by then. */
export const AFTER = 1000;
/** Milliseconds it then stays at least while nothing else is chosen, or it would only flash. */
export const LEAST = 500;
/** Whoever moves less than this in that time, in stops, stands still. It need not be right at a stop: a scroll ends anywhere. */
const STEP = 0.02;
/** For the page itself it takes less: nothing but the visitor moves it. */
const SCROLL = 0.005;
/** How far apart two places are, the short way round. */
const between = (a: number, b: number): number => Math.min(Math.abs(a - b), STOPS.length - Math.abs(a - b));

export type Waiting = Pick<WorldState, 'stop' | 't' | 'scrolled' | 'mode' | 'coming' | 'flying'>;

export class Coming {
  private stop = -1;
  /** Where the visitor was when the time began. */
  private from: Pick<Waiting, 't' | 'scrolled'> = { t: 0, scrolled: 0 };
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
   * What it wrote then changes and goes with the rest.
   */
  constructor(private readonly show: (mode: Mode | null) => void, private readonly say: (mode: Mode) => void) {}

  /**
   * With every picture. None may come for a long time, so whatever has to happen in between has a timer. The world hands
   * over the same object every time, and keeps it up to date also when no picture comes.
   */
  frame(world: Readonly<Waiting>): void {
    const { stop, mode, coming, flying } = world;
    // It belongs to the sheet it was said of, and to a visitor who stands still there.
    if (stop !== this.stop || flying) this.end();
    this.stop = stop;
    if (flying) return;
    if (!coming) {
      // Of what is not chosen any more it says nothing, not even for the rest of its half second.
      if (mode === this.mode) this.over();
      else this.end();
      return;
    }
    const same = mode === this.mode;
    const moves = this.moves(world);
    this.mode = mode;
    if (this.since !== null) {
      // It may have been about to go.
      this.stopTimer();
      if (!same) this.show(mode);
    } else if (moves || !same || this.timer === undefined) {
      this.begin(world);
    }
  }

  /** Whether the visitor has gone on since the second began. */
  private moves({ t, scrolled }: Readonly<Waiting>): boolean {
    return Math.abs(t - this.from.t) >= STEP || between(scrolled, this.from.scrolled) >= SCROLL;
  }

  private begin(world: Readonly<Waiting>): void {
    this.stopTimer();
    this.from = { t: world.t, scrolled: world.scrolled };
    this.timer = setTimeout(() => {
      // While new shaders hold the page up no picture comes, and the visitor may have scrolled all the time. The browser
      // tells how far just before its next frame.
      this.look = requestAnimationFrame(() => {
        if (this.moves(world)) this.begin(world);
        else this.appear(world);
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

  private appear(world: Readonly<Waiting>): void {
    this.timer = this.look = undefined;
    const { stop } = this;
    // Something else may have begun since the last picture. The next one brings news of it.
    if (!world.coming || world.flying || world.stop !== stop || world.mode !== this.mode) return;
    this.since = performance.now();
    this.show(world.mode);
    if (this.told.has(stop)) return;
    this.told.add(stop);
    this.say(world.mode);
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
