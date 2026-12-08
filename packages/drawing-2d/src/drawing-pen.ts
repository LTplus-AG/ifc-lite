/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one pen (width + dash, in print millimetres) for a drawing line.
 *
 * Every writer of a `DrawingLine` (viewer canvas, plain SVG, sheet SVG, PDF)
 * asks this for the pen and converts the millimetres to its own units at the
 * drawing scale, so a hidden line has the same dash length and a wall the same
 * cut weight on paper whichever export produced it (#12697).
 *
 * Widths come from `getLineStyle` (`LINE_STYLES` + `TYPE_LINE_WEIGHTS`) and the
 * dash from `LINE_STYLES.hidden.dashPattern`, so those tables stay the single
 * source of truth; this adds only how an occluded segment is drawn on top.
 */

import { LINE_STYLES, getLineStyle } from './styles.js';
import type { LineCategory, VisibilityState } from './types.js';

/** Pen for one line: widths and dashes in millimetres on paper, plus stroke colour. */
export interface DrawingPen {
  /** Stroke width in mm on paper. */
  widthMm: number;
  /** Dash pattern [dash, gap, ...] in mm on paper. Empty means solid. */
  dashMm: number[];
  /** Stroke colour (hex) from `LINE_STYLES`, or `#888888` when occluded. */
  color: string;
}

/** An occluded segment is drawn at this fraction of its category weight. */
const OCCLUDED_WEIGHT_FACTOR = 0.7;

/** Occluded segment colour in viewer writers (lighter than category `hidden`). */
const OCCLUDED_COLOR = '#888888';

/** Width for a category the table does not know. */
const FALLBACK_WIDTH_MM = 0.25;

/** Colour for a category the table does not know. */
const FALLBACK_COLOR = '#000000';

/**
 * Pen for a line of `category`, optionally refined by its `ifcType`.
 *
 * `visibility: 'hidden'` (the segment was found occluded) or the `hidden`
 * category dashes the line; an occluded segment is also thinned to 70% of its
 * category/type weight and drawn in `#888888`. Returns a fresh `dashMm` array
 * on every call.
 */
export function resolveDrawingPen(
  category: LineCategory,
  visibility: VisibilityState,
  ifcType?: string,
): DrawingPen {
  const style = Object.hasOwn(LINE_STYLES, category) ? getLineStyle(category, ifcType) : null;
  const base = style ? style.weight : FALLBACK_WIDTH_MM;
  const dashed = category === 'hidden' || visibility === 'hidden';
  return {
    widthMm: visibility === 'hidden' ? base * OCCLUDED_WEIGHT_FACTOR : base,
    dashMm: dashed ? [...LINE_STYLES.hidden.dashPattern] : [],
    color: visibility === 'hidden' ? OCCLUDED_COLOR : (style?.color ?? FALLBACK_COLOR),
  };
}
