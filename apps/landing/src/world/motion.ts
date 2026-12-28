/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Movement that is not the visitor's own scrolling: following it smoothly, and flying to a stop. */

const smoother = (u: number): number => u * u * u * (u * (u * 6 - 15) + 10);

/** In stops, about four pixels. Browsers round the scroll offset to the pixels of the screen, so a flight ends a little before or behind its stop. */
const ROUNDING = 5e-4;

/** Follows a target without overshoot. A wheel arrives in steps; this turns them into one movement. */
export class Follow {
  speed = 0;
  /** Which way the visitor goes: 1 deeper, -1 back. */
  heading = 1;
  /** How far in one direction so far. */
  private way = 0;

  constructor(public value: number, private readonly omega: number) {}

  step(target: number, dt: number): boolean {
    const away = this.value - target;
    const pull = this.speed + this.omega * away;
    const fade = Math.exp(-this.omega * dt);
    this.value = target + (away + pull * dt) * fade;
    this.speed = (this.speed - this.omega * pull * dt) * fade;
    if (Math.abs(this.value - target) < 1e-6 && Math.abs(this.speed) < 1e-5) {
      this.value = target;
      this.speed = 0;
      return false;
    }
    return true;
  }

  jump(to: number): void {
    this.value = to;
    this.speed = 0;
  }

  /** Takes note of a movement that was the visitor's. The heading turns once it is more than rounding. */
  went(change: number): void {
    this.way = change * this.way < 0 ? change : this.way + change;
    if (Math.abs(this.way) > ROUNDING) this.heading = Math.sign(this.way);
  }
}

export class Flight {
  private elapsed = 0;
  readonly seconds: number;

  constructor(
    private from: number,
    private to: number,
    readonly finish: (arrived: boolean) => void,
    /** Where the visitor clicked, as a sideways shift; the flight leans that way before it finds its target. */
    private readonly lean = { x: 0, y: 0 },
    seconds?: number,
  ) {
    this.seconds = seconds ?? 1.3 + 0.75 * Math.abs(to - from) ** 0.8;
  }

  get goal(): number {
    return this.to;
  }

  get done(): boolean {
    return this.elapsed >= this.seconds;
  }

  step(dt: number): { p: number; nudge: { x: number; y: number } } {
    this.elapsed += dt;
    const u = Math.min(1, this.elapsed / this.seconds);
    // Leans in early and is straight again well before the end.
    const v = Math.min(1, u / 0.8);
    const bump = 6.75 * v * (1 - v) ** 2;
    const k = bump * bump;
    return { p: this.from + (this.to - this.from) * smoother(u), nudge: { x: this.lean.x * k, y: this.lean.y * k } };
  }

  shift(stops: number): void {
    this.from += stops;
    this.to += stops;
  }
}
