/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Camera } from '../types/viewer.js';
import type { Part, Point } from '../types/model.js';

/**
 * The picture itself, without any rules about models, ids or versions. The graphics card stands behind it in a browser,
 * a plain list in tests. Everything the viewer promises is decided above this line, so it can be tested without a picture.
 */
export interface Stage {
  /** Draws a part and gives a handle for it. */
  draw(part: Part): number;
  erase(handles: readonly number[]): void;
  look(handles: readonly number[], look: { color: string; opacity: number; visible: boolean }): void;
  camera(): Camera;
  moveTo(camera: Camera): void;
  cut(planes: readonly { point: Point; normal: Point }[]): void;
  /** What lies under a spot of the canvas. `snapped`: null = neither a corner nor an edge was near. */
  hit(at: { clientX: number; clientY: number }, snap: boolean): Promise<{ handle: number; point: Point; snapped: 'corner' | 'edge' | null } | null>;
  /** The line in the picture that says what is missing. null takes it away. */
  notice(text: string | null): void;
  image(): Promise<Blob>;
  close(): void;
}
