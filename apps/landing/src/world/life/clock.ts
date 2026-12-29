/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Time for everything that moves while the visitor stands still. It runs after any input, slows down and stops when
 * there has been none for a while, so a page left open costs nothing, and picks up speed again on the next touch.
 */

/** Seconds of life after the last input. */
export const AWAKE = 20;
/** Seconds the world takes to come to a halt, and to get going again. */
export const SLOWING = 3.5;
export const WAKING = 1.2;
/** Longest step in seconds: after a pause the world goes on from where it was and does not jump. */
const LONGEST = 0.12;

const smooth = (x: number): number => x * x * (3 - 2 * x);

export class LifeClock {
  /** Seconds lived. Only grows while awake, so a motion never jumps. */
  time = 0;
  /** Seconds the last step added. */
  dt = 0;
  private pace = 0;
  private poked = Number.NEGATIVE_INFINITY;
  private last: number | null = null;

  /** `rate`: pictures per second at most. `still`: the visitor asked for no motion, so time never runs. */
  constructor(private readonly rate = 30, private readonly still = false) {}

  /** Something happened: a pointer moved, the page scrolled, a key was pressed. `now` in milliseconds. */
  poke(now: number): void {
    this.poked = now;
  }

  get awake(): boolean {
    return !this.still && this.pace > 0;
  }

  /** How fast time runs, 0 to 1. */
  get speed(): number {
    return this.still ? 0 : smooth(this.pace);
  }

  /** Moves on to `now`. */
  step(now: number): void {
    const gap = this.last === null ? 0 : Math.min(LONGEST, Math.max(0, now - this.last) / 1000);
    this.last = now;
    this.dt = 0;
    if (this.still) return;
    const lively = now - this.poked < AWAKE * 1000;
    const before = this.speed;
    this.pace = Math.min(1, Math.max(0, this.pace + (lively ? gap / WAKING : -gap / SLOWING)));
    this.dt = (gap * (before + this.speed)) / 2;
    this.time += this.dt;
  }

  /** Milliseconds until the next picture is due, or null when none is: asleep, or never to move. */
  due(now: number): number | null {
    if (this.still) return null;
    const lively = now - this.poked < AWAKE * 1000;
    if (!lively && this.pace === 0) return null;
    return Math.max(0, 1000 / this.rate - (now - (this.last ?? now)));
  }
}

/**
 * Share of life left at a distance from the rest pose, 0 to 1. On the way in the stop before it lies in the picture until
 * shortly before the pose, and life is drawn over one level only: it must begin after that, or it would switch on at once.
 */
export function presence(t: number): number {
  return smooth(Math.min(1, Math.max(0, t < 0 ? (0.065 + t) / 0.055 : (0.3 - t) / 0.2)));
}
