/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DrawingPolygon, Point2D } from './types.js';

/** A stroked run of a cut polygon's outline (`DrawingPolygon.outline`): open, or a whole ring. */
export interface OutlineRun {
  points: Point2D[];
  closed: boolean;
}

/** What makes two cut polygons alike; `null` or `undefined` never joins the polygon. */
export type LikeCutKey = (polygon: DrawingPolygon) => string | null | undefined;

export interface CutJoinOutline {
  /** Set when this polygon joins a like cut polygon it touches (`joinLikeCuts`): the parts of its rings
   *  that outline the joined region. Renderers stroke these instead of the rings (`cutOutlineRuns`). */
  outline?: OutlineRun[];
}
