/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D, Polygon2D } from './types.js';

export interface DrawingAnnotations {
  /** Authored `IfcAnnotation` text (SVG layer `annotation-text`, DXF layer `IFC-ANNOTATION-TEXT`). */
  annotationTexts?: AnnotationText[];
  /** Authored `IfcAnnotationFillArea` regions (SVG layer `annotation-fill`, DXF layer `IFC-ANNOTATION-FILL`). */
  annotationFills?: AnnotationFill[];
}

/** How an authored `IfcAnnotationFillArea` is painted. */
export type AnnotationFillStyle =
  /** A flat colour (`IfcFillAreaStyle` with an `IfcColourRgb`). `color` is `#rrggbb`. */
  | { kind: 'solid'; color: string; opacity?: number }
  /**
   * Parallel hatch lines (`IfcFillAreaStyleHatching`). `angle` is in degrees,
   * measured in drawing space from +X towards +Y (the frame of the
   * coordinates); `spacing` is the distance between lines across them, in
   * drawing units; `lineWidth` is the line thickness in drawing units and
   * defaults to a fraction of the spacing. `background` is the solid colour
   * painted under the lines (the `IfcColour` beside the hatching, which IFC
   * defines as its background); the DXF writer has no fill and ignores it.
   */
  | {
      kind: 'hatch';
      color: string;
      angle: number;
      spacing: number;
      lineWidth?: number;
      background?: { color: string; opacity?: number };
    }
  /** No fill style: the boundary alone is drawn, so nothing underneath is covered. */
  | { kind: 'none' };

/**
 * One authored fill region (an `IfcAnnotationFillArea` of an `IfcAnnotation`),
 * in drawing space: the outer boundary plus its inner boundaries as holes.
 */
export interface AnnotationFill {
  polygon: Polygon2D;
  style: AnnotationFillStyle;
  /** Express id of the owning `IfcAnnotation`, when known. */
  entityId?: number;
}

/**
 * One authored text label of the model (an `IfcTextLiteral` of an
 * `IfcAnnotation`), in drawing space. A multi-line literal is one entry per
 * line, already stacked by the producer.
 */
export interface AnnotationText {
  /** The anchor, in drawing space: the point of the text box that `hAlign` and `vAlign` name. */
  at: Point2D;
  /** The text of one line. */
  value: string;
  /** Glyph height in drawing units (the same units as the geometry). */
  height: number;
  /** Baseline direction in drawing space (need not be a unit vector). */
  direction: Point2D;
  /** Which edge of the text sits on `at` along the baseline. */
  hAlign: 'left' | 'center' | 'right';
  /** Which line of the text sits on `at` across the baseline. */
  vAlign: 'baseline' | 'bottom' | 'middle' | 'top';
  /** Authored CSS text colour (`#rrggbb`); falls back to black when absent. */
  color?: string;
  /** Express id of the owning `IfcAnnotation`, when known. */
  entityId?: number;
}
