/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Difference, Element, Model, Part, Point, Problem } from './model.js';
import type { View } from './bcf.js';
export interface Viewer {
  /** A model, or parts from anywhere else. If nothing is there at that moment, the camera shows all of it. Resolves when everything is drawn; the first parts show earlier
   *  and can be clicked. If it fails or is cancelled, nothing of it stays. */
  add(what: Model | AsyncIterable<Part> | Iterable<Part>): Promise<Shown>;
  /** Two versions over each other, each element once: new ones green, changed ones orange, removed ones red and half transparent, the rest as it is.
   *  Removed ones belong to `older` and stay clickable. A changed whole colours its pieces; a piece that is still there is never shown as removed.
   *  The camera shows both. If one of the two has nothing to show, the other one is shown all the same. Nothing appears before the colours are known. */
  compare(newer: Model, older: Model): Promise<{ newer: Shown; older: Shown; differences: Difference[]; problems: readonly Problem[] }>;
  /** snap: nearest corner or edge, for measuring; `Hit.snapped` says which. null = nothing there. Answers come in the order of the clicks; null too if the model was removed meanwhile. */
  pick(at: { clientX: number; clientY: number }, options?: { snap?: boolean }): Promise<Hit | null>;
  /** In the coordinates of the model that was added first, of those still here. The same goes for go() and cut(). */
  camera(): Camera;
  /** Moves the camera. With a view from a BCF file: also marks its elements instead of those of the last view, in every model here, also in one you add later. Without a camera it goes to the elements.
   *  Elements that no model here has are named in `problems` and in the picture. A newer call replaces one that is still running. The marks stay until then: 'all' takes them away, also when you load another BCF file. A view without a camera and without elements shows everything, and `problems` says so. */
  go(to: 'all' | Camera | View): Promise<{ problems: readonly Problem[] }>;
  cut(planes: readonly { point: Point; normal: Point }[]): void;
  image(): Promise<Blob>;
  close(): void;
}
/** One thing you added. Ids always belong to it, so two versions of a building can't be mixed up. */
export interface Shown {
  /** null only for parts from anywhere else. */
  readonly model: Model | null;
  /** What the picture lacks, or has in the wrong place. */
  readonly problems: readonly Problem[];
  /** null = back to how it was. Ids are understood as in shapes(): a whole stands for its pieces, a storey for everything in it. Each of color, opacity and visible counts on its own: the last one set, for a piece
   *  its own before that of the whole. 'all' replaces everything set before, also for single elements. After `remove` it does nothing. An id that this model doesn't have is an error. */
  style(ids: readonly string[] | 'all', look: { color?: string; opacity?: number; visible?: boolean } | null): void;
  zoomTo(ids: readonly string[] | 'all'): Promise<void>;
  /** Takes it out of the picture; the model stays open. Calling it again does nothing. */
  remove(): void;
}
/** `element`: class, name and storey of what was clicked; its `values` are empty, read() has them. null for parts from anywhere else.
 *  `changes`: after compare, what is known about it: first its own change, then those of the wholes it belongs to and that are still its wholes. To show it to people, print `text` of each. Empty = compared, and nothing changed. null = compare wasn't used. `point` in the coordinates of that model. */
export interface Hit { id: string; element: Element | null; changes: readonly Difference[] | null; shown: Shown; point: Point; snapped: 'corner' | 'edge' | null }
/** fieldOfView in degrees, 60 if you leave it out. up: height if you leave it out. scale: null = perspective; a number = parallel view, that many metres high. */
export interface Camera { from: Point; to: Point; up?: Point; fieldOfView?: number; scale: number | null }
