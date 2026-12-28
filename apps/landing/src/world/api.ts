/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the page may ask of the world, and what it hears back. The world itself is `createWorld` in index.ts. */
import type { IfcFact, Mode, Quality } from './contract.js';

export interface WorldState {
  /** Journey position: stop index plus fraction, 0 to 10. It wraps from the last stop to the first. */
  p: number;
  /** Nearest stop, 0 to 9. */
  stop: number;
  /** Signed distance from that stop's rest pose, -0.5 to 0.5. Use it to fade text in and out. */
  t: number;
  /** Whole times round: 0 on arrival, -1 when the visitor scrolled up past the start. */
  lap: number;
  /** Real metres one CSS pixel covers at the focus. */
  metresPerPixel: number;
  /** N in "1:N" on a 96 dpi screen. Below 1 the picture is larger than life. */
  scaleDenominator: number;
  /** Colour of text over the picture that is there. It switches once, half way between two stops. */
  ink: 'dark' | 'light';
  /** Mean brightness of what is on screen, 0 to 1, a few frames old. */
  luminance: number;
  /** False while the nearest stop is still a plate or a stand-in for the live level. */
  ready: boolean;
  /**
   * What was chosen is not on screen yet at the nearest stop: its level is missing, or can only be drawn in another way,
   * or the photograph of its neighbour still covers the drawing. It will be, though: false for a level that could not be
   * had, until it is tried again.
   */
  coming: boolean;
  /**
   * Where the page is scrolled to, counted like `p`. The picture follows a little later, or much later where something
   * holds it up; this is also right when no picture came. Laps the world takes back by itself do not change it.
   */
  scrolled: number;
  /** On the way to a stop by itself, not by the visitor's hand. */
  flying: boolean;
  /** Share of the first stop's files that have arrived, 0 to 1. For the opening only. */
  progress: number;
  /** The finished still has replaced the live picture. */
  resting: boolean;
  /** The way of drawing that was chosen. It goes back if that one cannot be had. */
  mode: Mode;
  /**
   * The one the last picture shows at its nearest stop, or turns to now. Not `mode` while the shaders for that are built,
   * nor where the still of a level stands in: that is a photograph. It stays, as `ink` does, where nothing new is drawn.
   */
  shown: Mode;
  /**
   * What the last picture was drawn of: the nearest stop, the way of drawing, and the stop whose level it had to do
   * without, if any. Null for an empty canvas.
   */
  last: { stop: number; mode: Mode; lacks: number | null } | null;
  quality: Quality;
}

export interface HoverPoint {
  /** CSS pixels from the canvas corner. */
  x: number;
  y: number;
}

export interface WorldOptions {
  /**
   * Called with every drawn frame, before the browser paints, and at once when a flight, a jump or another way of
   * drawing begins. The object is reused: copy what you keep. The first call means there is a picture, so the poster
   * may go; until then read `world.state.progress`.
   */
  onFrame?(state: Readonly<WorldState>): void;
  /** The element under the pointer or the last tap changed. Null when there is none. */
  onHover?(fact: IfcFact | null, at: HoverPoint | null): void;
  /** WebGL is missing or was lost for good. The world shows nothing; the page should show plates. */
  onFail?(reason: string): void;
  /**
   * A stop's level could not be loaded, after all tries. Its still stays, if there is one. May come again for the same
   * stop on a later visit.
   */
  onLost?(stop: number): void;
  /**
   * An empty block in the document flow. The world makes it several laps tall and follows its scroll position.
   * Without it the world only moves through `flyTo` and `setPosition`.
   */
  track?: HTMLElement;
  /** One element per stop inside `track`, in order. The world keeps each at the lap being read. */
  sections?: ArrayLike<HTMLElement>;
  /** Skips measuring and stays at this quality. */
  quality?: Quality;
  /** Defaults to the visitor's system setting. Stops then cut from plate to plate without flying. */
  reducedMotion?: boolean;
  /** Where to open. Defaults to 0. */
  start?: number;
}

export interface World {
  readonly state: Readonly<WorldState>;
  setMode(mode: Mode): void;
  /** Flies to a stop, the short way round unless told otherwise. Resolves false if the visitor took over. */
  flyTo(stop: number, options?: { way?: 'near' | 'deeper' | 'back'; seconds?: number }): Promise<boolean>;
  /** Jumps, without a flight. For deep links and tests. */
  setPosition(p: number): void;
  /** The element at a point in CSS pixels from the canvas corner. */
  pick(x: number, y: number): IfcFact | null;
  /**
   * Shows the main object of the stop through `onHover`, as a tap on it would, or puts it away. Asking twice for the
   * same object also puts it away. For the keyboard: call it on Enter while the canvas or a button has the focus.
   */
  inspect(on: boolean): void;
  /** Mean brightness 0 to 1 of a part of the screen, in fractions of it, to choose ink for one block of text. */
  luminanceIn(left: number, top: number, right: number, bottom: number): number;
  /** Draw nothing while something opaque covers the canvas. */
  setCovered(covered: boolean): void;
  dispose(): void;
}
