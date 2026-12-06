/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Picks the moving preview's resolution scale from how often previews reach
 * the screen (#12386).
 *
 * MuTracer's own adaptive resolution steps down at once but only steps up
 * after four fast frames without a restart. During navigation every camera
 * edit restarts the preview, so it never steps up: the slow frames right
 * after shader compilation push it to its minimum for the whole session,
 * even on a GPU with headroom to spare.
 *
 * This controller only judges presented previews while the camera moves,
 * against the display's frame period, which the main thread measures from
 * its own animation frames (PhotorealFramePeriod): GPU work in the worker
 * cannot stretch it, so a preview that is uniformly too slow never passes
 * for the display's pace. The period is never taken as shorter than a 60 Hz
 * frame: by design, previews aim for at most 60 a second, even on a faster
 * display, and spend the rest of the budget on resolution. Every
 * `window` previews it compares the gaps with that period: when a quarter
 * of them miss a refresh (above 1.5 periods), or the median preview is
 * slower than the period (above 1.15 periods: a timer-paced or
 * variable-refresh display does not snap gaps to whole refreshes), it steps
 * down a notch (far slower drops in proportion); when nine in ten keep it,
 * twice in a row, it steps up a notch. The window after a change, and the first of each drag, warm up and
 * are skipped. A scale that proved too slow is remembered as a ceiling, so
 * the preview settles instead of oscillating; a change to the scene, trace
 * settings or size forgets it.
 */

export interface PreviewScaleOptions {
  initial: number;
  min: number;
  max: number;
  /** Presented previews per decision. */
  window?: number;
}

const STEP = 1 / 16;
const SIXTY_HZ_MS = 1000 / 60;
/** A quarter of gaps above this many frame periods is too slow. */
const SLOW = 1.5;
/** Nine in ten gaps within this many frame periods is at frame rate. */
const SMOOTH = 1.15;
/** A median gap above this many frame periods drops in proportion, not by one notch. */
const VERY_SLOW = 3;

export class PhotorealPreviewScale {
  private scaleValue: number;
  private ceiling = Infinity;
  private period = SIXTY_HZ_MS;
  private last: number | undefined;
  private gaps: number[] = [];
  private smoothWindows = 0;
  /**
   * Skip the window after a change (rebuilding the preview target costs
   * frames) and the first of each drag, the very first included: right
   * after shader compilation previews are slow for reasons the scale cannot fix.
   */
  private settling = true;
  private readonly window: number;

  constructor(private readonly options: PreviewScaleOptions) {
    this.scaleValue = options.initial;
    this.window = options.window ?? 12;
  }

  get scale(): number { return this.scaleValue; }

  /**
   * A gap in navigation is not a slow frame, and the first previews of the
   * next drag warm up after the final render: skip their window too.
   */
  pause(): void {
    if (this.last === undefined) return;
    this.last = undefined;
    this.gaps = [];
    this.settling = true;
  }

  /** The display's frame period as the main thread measured it; unknown reads as 60 Hz. */
  setFramePeriod(ms: number | undefined): void {
    this.period = ms !== undefined && Number.isFinite(ms) && ms > 0 ? ms : SIXTY_HZ_MS;
  }

  /** The scene, trace settings or size changed: earlier preview measurements no longer apply. */
  reset(): void {
    this.ceiling = Infinity;
    this.last = undefined;
    this.gaps = [];
    this.smoothWindows = 0;
    this.settling = true;
  }

  /**
   * A preview reached the screen at `now` while the camera moved. Returns
   * the new scale when it should change, otherwise undefined.
   */
  presented(now: number): number | undefined {
    const last = this.last;
    this.last = now;
    if (last === undefined) return undefined;
    const gap = now - last;
    if (gap <= 0) return undefined;
    this.gaps.push(gap);
    if (this.gaps.length < this.window) return undefined;
    const sorted = [...this.gaps].sort((a, b) => a - b);
    this.gaps = [];
    if (this.settling) {
      this.settling = false;
      return undefined;
    }
    const median = sorted[sorted.length >> 1]!;
    const upper = sorted[Math.floor(sorted.length * 0.75)]!;
    const high = sorted[Math.floor(sorted.length * 0.9)]!;
    const frame = Math.max(this.period, SIXTY_HZ_MS);
    let next = this.scaleValue;
    if (upper > frame * SLOW || median > frame * SMOOTH) {
      this.smoothWindows = 0;
      this.ceiling = Math.min(this.ceiling, this.scaleValue);
      // Cost grows with pixel count (scale squared): far too slow drops in
      // proportion, otherwise one notch, so a brief hitch cannot collapse it.
      const target = median > frame * VERY_SLOW ? Math.round(this.scaleValue * Math.sqrt(frame / median) / STEP) * STEP : this.scaleValue;
      next = Math.max(this.options.min, Math.min(this.scaleValue - STEP, target));
    } else if (high <= frame * SMOOTH) {
      if (++this.smoothWindows < 2) return undefined;
      this.smoothWindows = 0;
      const up = Math.round((this.scaleValue + STEP) / STEP) * STEP;
      if (up < this.ceiling) next = Math.min(this.options.max, up);
    } else {
      this.smoothWindows = 0;
    }
    if (next === this.scaleValue) return undefined;
    this.scaleValue = next;
    // The first preview at a new scale restarts; do not count its gap.
    this.last = undefined;
    this.settling = true;
    return next;
  }
}

/**
 * The display's frame period from consecutive animation frames on the main
 * thread: the shortest of the last `window` gaps, so a frame the page itself
 * dropped does not lengthen it. Undefined until a few frames were seen.
 */
export class PhotorealFramePeriod {
  private last: number | undefined;
  private gaps: number[] = [];

  constructor(private readonly window = 32) {}

  get ms(): number | undefined {
    return this.gaps.length >= 4 ? Math.min(...this.gaps) : undefined;
  }

  frame(now: number): void {
    const last = this.last;
    this.last = now;
    if (last === undefined || now <= last) return;
    this.gaps.push(now - last);
    if (this.gaps.length > this.window) this.gaps.shift();
  }

  /** Frames stopped (parked, hidden): the next gap is not a frame period. */
  pause(): void { this.last = undefined; }
}
