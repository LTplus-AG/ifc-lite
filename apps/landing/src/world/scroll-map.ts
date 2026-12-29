/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scroll position to journey position and back. Pure, so it can be tested without a page.
 *
 * Each stop owns a stretch of the document centred on it. A stretch between two stops is longer the further the
 * zoom goes, and p moves slowly near its ends, so text there can be read while the world still drifts deeper.
 */
import { COUNT, zoomInto } from './route.js';

/** Laps in the document. Odd, so there is a middle one to return to. */
export const LAPS = 7;
const MIDDLE = (LAPS - 1) / 2;
/** Speed at a stop as a share of the average speed of an average stretch. */
const DRIFT = 0.2;

/** Smootherstep: zero slope and curvature at both ends. */
const smoother = (u: number): number => u * u * u * (u * (u * 6 - 15) + 10);

export class ScrollMap {
  /** Pixels from each stop to the next. */
  readonly lengths: number[] = [];
  /** Pixels from the start of a lap to each stop. */
  readonly starts: number[] = [];
  readonly lap: number;
  private readonly slopes: number[] = [];

  /** `screen` is the viewport height in CSS pixels. */
  constructor(readonly screen: number) {
    const zooms = Array.from({ length: COUNT }, (_, k) => zoomInto(k));
    const mean = zooms.reduce((sum, z) => sum + z, 0) / COUNT;
    let at = 0;
    for (const zoom of zooms) {
      this.starts.push(at);
      const length = Math.round(screen * (1.35 + 0.65 * Math.min(1.8, zoom / mean)));
      this.lengths.push(length);
      at += length;
    }
    this.lap = at;
    // One speed in pixels at every stop, so speed is continuous where two stretches of different length meet.
    for (const length of this.lengths) this.slopes.push((DRIFT * length * COUNT) / this.lap);
  }

  /** Height the track needs for the browser to be able to scroll through every lap. */
  get height(): number {
    return this.lap * LAPS + this.screen;
  }

  private ease(k: number, u: number): number {
    const m = this.slopes[k];
    return m * u + (1 - m) * smoother(u);
  }

  /** Journey position at a scroll offset. 0 is the first stop of the middle lap; it runs on in both directions. */
  toP(y: number): number {
    const fromMiddle = y - MIDDLE * this.lap;
    const lap = Math.floor(fromMiddle / this.lap);
    const rest = fromMiddle - lap * this.lap;
    let k = COUNT - 1;
    while (k > 0 && this.starts[k] > rest) k -= 1;
    return lap * COUNT + k + this.ease(k, Math.min(1, (rest - this.starts[k]) / this.lengths[k]));
  }

  /** The scroll offset that shows journey position p. */
  toY(p: number): number {
    const lap = Math.floor(p / COUNT);
    const local = p - lap * COUNT;
    const k = Math.min(COUNT - 1, Math.floor(local));
    const f = local - k;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 40; i += 1) {
      const mid = (low + high) / 2;
      if (this.ease(k, mid) < f) low = mid;
      else high = mid;
    }
    return (MIDDLE + lap) * this.lap + this.starts[k] + ((low + high) / 2) * this.lengths[k];
  }

  /** Laps to take off the scroll offset so it lands in the middle lap. The picture is the same either way. */
  lapsAway(y: number): number {
    return Math.floor((y + this.screen / 2) / this.lap) - MIDDLE;
  }

  /** True when so little document is left that waiting for a pause would let the visitor hit the end. */
  nearEnd(y: number): boolean {
    return y < this.screen * 2 || y > this.lap * LAPS - this.screen * 2;
  }

  /** Where stop k's text goes in the lap being read: top and height in the track. */
  section(k: number, p: number): { top: number; height: number } {
    const lap = Math.round((p - k) / COUNT);
    const before = this.lengths[(k + COUNT - 1) % COUNT] / 2;
    const after = this.lengths[k] / 2;
    const stop = (MIDDLE + lap) * this.lap + this.starts[k] + this.screen / 2;
    return { top: stop - before, height: before + after };
  }
}
