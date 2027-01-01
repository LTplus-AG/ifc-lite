/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Alignment } from '../core/alignment.js';
import type { RawPart } from '../core/opened-file.js';
import type { Point } from '../types/model.js';
import type { Camera } from '../types/viewer.js';

/**
 * The picture itself, without any rules about models, ids or versions. The graphics card stands behind it in a browser,
 * a plain list in tests. Everything the viewer promises is decided above this line, so it can be tested without a picture.
 *
 * All points, cameras and planes are in the coordinates that the models share, seen in metres with the height upwards. What
 * belongs to one model is turned back by the viewer with its `Alignment`.
 */
export interface Stage {
  /** Draws a part and gives a handle for it. A handle is never used twice, also not after erase: a late answer to a click can't hit another part.
   *  A part has x = x - zero.x, y = height - zero.height, z = zero.y - y. `place` counts for x, y and height, so after that is undone. It can mirror.
   *  `place`: only if the part isn't in the coordinates of the picture yet, for example the older model in compare(). */
  draw(part: RawPart | Omit<RawPart, 'key'>, place?: Alignment): number;
  erase(handles: readonly number[]): void;
  look(handles: readonly number[], look: { color: string; opacity: number; visible: boolean }): void;
  camera(): Camera;
  moveTo(camera: Camera): void;
  /** Moves the camera so that all of these are in the picture. It knows the size of the canvas; the direction stays. */
  fit(handles: readonly number[]): void;
  cut(planes: readonly { point: Point; normal: Point }[]): void;
  /** What lies under a spot of the canvas. `snapped`: null = neither a corner nor an edge was near, or `snap` is false. */
  hit(at: { clientX: number; clientY: number }, snap: boolean): Promise<{ handle: number; point: Point; snapped: 'corner' | 'edge' | null } | null>;
  /** The line in the picture that says what is missing. null takes it away. */
  notice(text: string | null): void;
  image(): Promise<Blob>;
  close(): void;
}
