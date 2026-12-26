/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which levels a place needs, and which of them could not be had. */
import { wrap } from './route.js';

/** Nearest first, then ahead. `goal` is where a flight ends; what lies in between is only loaded if there is time. */
export function wantedAt(p: number, heading: number, goal: number | null): number[] {
  const base = Math.floor(p);
  const near = Math.round(p);
  const other = near === base ? base + 1 : base;
  const order = goal === null
    ? [near, other, heading < 0 ? near - 1 : near + 1]
    : [Math.round(goal), near, other];
  return [...new Set(order.map(wrap))];
}

/** Levels that failed. They are left alone while the visitor is near, and forgiven once the visitor has moved on. */
export class Lost {
  private readonly stops = new Set<number>();

  add(stop: number): void {
    this.stops.add(stop);
  }

  has(stop: number): boolean {
    return this.stops.has(stop);
  }

  /** The network is back: whatever failed is worth another try. */
  clear(): void {
    this.stops.clear();
  }

  /** Takes what the visitor needs now, and returns what of it is worth loading. */
  among(wanted: readonly number[]): number[] {
    for (const stop of this.stops) if (!wanted.includes(stop)) this.stops.delete(stop);
    return wanted.filter((stop) => !this.stops.has(stop));
  }
}
