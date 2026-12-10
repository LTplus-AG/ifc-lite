/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LineCategory, VisibilityState } from './line-classification.js';
import type { Line2D } from './types.js';

/** A classified line segment in the 2D drawing */
export interface DrawingLine {
  /** 2D line geometry */
  line: Line2D;
  /** Line classification */
  category: LineCategory;
  /** A `cut` line through an open surface (#8664): no polygon outlines it, so draw it. */
  openSurfaceCut?: true;
  /** Visibility after hidden line removal */
  visibility: VisibilityState;
  /** Source IFC entity expressId */
  entityId: number;
  /** IFC type name (e.g., "IfcWall") */
  ifcType: string;
  /** Model index for multi-model federation */
  modelIndex: number;
  /**
   * VIEW DEPTH at the line's start point (issue #2639, see the convention
   * comment in projection-bands.ts): the negated flip-adjusted signed depth,
   * so 0 at the cut plane, increasing into the kept half, smaller means
   * nearer the viewer. Hidden-line removal compares this against the
   * occluder depth buffer, which stores the same quantity.
   */
  depth: number;
  /**
   * View depth at the line's END point, when it differs from `depth` (e.g.
   * a sloped edge). The hidden-line classifier lerps `depth`..`depthEnd`
   * along the 2D line per sample; omitted means constant depth.
   */
  depthEnd?: number;
  /**
   * `depth` is the NEAREST extent of the element's own source (a profile
   * extrusion or a projected outline), not this edge's own depth. Another part
   * of the same element in front of it (a window's sash or glazing, #12711) is
   * then not an occluder, so hidden-line removal tests the edge against other
   * elements only. Lines carrying true per-edge depth omit it and are hidden
   * by their own element's surfaces as well.
   */
  nearestExtent?: true;
  /**
   * On the outline of a curved surface (a round column or a pipe seen side-on): the triangles of its own element that
   * lie in front of part of it, nine numbers each (`x, y, view depth` of every corner), empty when none does. Its own
   * surface is nearer than the outline within a raster pixel of it, so hidden-line removal tests such a line against
   * the raster of every other element and against these triangles exactly.
   */
  ownOccluders?: number[];
}
