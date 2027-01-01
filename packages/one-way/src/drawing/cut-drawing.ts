/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Drawing } from '../types/drawing.js';
import type { Model, Part, Point } from '../types/model.js';

/** One cut for plans and sections: a floor plan is a section looking down. */
export async function cutDrawing(of: Model | AsyncIterable<Part> | Iterable<Part>, plane: { point: Point; normal: Point }): Promise<Drawing> {
  void of; void plane;
  return notBuilt('floorPlan / section');
}
