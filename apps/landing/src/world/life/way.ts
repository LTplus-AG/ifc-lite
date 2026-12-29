/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** A railway line or a road that something runs along. */

/** Metres east, north and up, and 1 from where the way goes into a tunnel. */
export type Point = [number, number, number, number];

/** Metres over which a light comes and goes at both ends of a way and at a tunnel's mouth. */
const FADE = 400;
const MOUTH = 30;

export class Way {
  readonly long: number;
  private readonly from: number[] = [0];

  constructor(private readonly points: readonly Point[]) {
    for (let i = 1; i < points.length; i += 1) {
      const [a, b] = [points[i - 1], points[i]];
      this.from.push(this.from[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.long = this.from[points.length - 1];
  }

  /** A place on the way for a distance that only grows: at the end it begins again. */
  round(distance: number): number {
    return ((distance % this.long) + this.long) % this.long;
  }

  /** Level axes in metres (x east, y up, z south) and how much of a light can be seen there, 0 to 1. */
  at(distance: number): [number, number, number, number] {
    const place = Math.min(this.long, Math.max(0, distance));
    let [low, high] = [0, this.from.length - 1];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.from[middle] <= place) low = middle;
      else high = middle;
    }
    const [a, b] = [this.points[low], this.points[high]];
    const span = this.from[high] - this.from[low];
    const k = span > 0 ? (place - this.from[low]) / span : 0;
    const mix = (n: number): number => a[n] + (b[n] - a[n]) * k;
    const ends = Math.min(1, distance / FADE, (this.long - distance) / FADE);
    const mouth = a[3] ? 1 - Math.min(1, (place - this.from[low]) / MOUTH, (this.from[high] - place) / MOUTH) : 1;
    return [mix(0), mix(2), -mix(1), Math.max(0, ends) * mouth];
  }
}
