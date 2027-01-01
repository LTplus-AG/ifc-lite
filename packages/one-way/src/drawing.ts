/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cutDrawing } from './drawing/cut-drawing.js';
import type { Drawing } from './types/drawing.js';
import type { Model, Part, Point } from './types/model.js';

/** height: in the project, as in Point. For a storey: floorPlan(model, storey.height + 1.2). */
export function floorPlan(of: Model | AsyncIterable<Part> | Iterable<Part>, height: number): Promise<Drawing> {
  return cutDrawing(of, { point: { x: 0, y: 0, height }, normal: { x: 0, y: 0, height: 1 } });
}

export function section(of: Model | AsyncIterable<Part> | Iterable<Part>, plane: { point: Point; normal: Point }): Promise<Drawing> {
  return cutDrawing(of, plane);
}

export type { Drawing } from './types/drawing.js';
