/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Data structures for the printed scale band laid out by {@link buildScaleStamp}
 * and {@link addScaleStamp} (`scale-stamp.ts`).
 */

import type { PdfPage, PdfScaleTransform } from '../pdf-scale.js';

// ═══════════════════════════════════════════════════════════════════════════
// SHAPES
// ═══════════════════════════════════════════════════════════════════════════

/** One rectangle of the bar, in page millimetres from the page's top-left. */
export interface ScaleStampRect {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  /** Painted solid when true, outline only when false. Always stroked. */
  filled: boolean;
}

/** One text run of the stamp, in page millimetres from the page's top-left. */
export interface ScaleStampText {
  text: string;
  xMm: number;
  /** The text BASELINE, which is where PDF text origins sit. */
  yMm: number;
  align: 'left' | 'center';
  /** Nominal text height (em size) in mm, for the writer to convert to points. */
  heightMm: number;
  /**
   * The model distance this label marks, in metres, or `null` for free text
   * such as the ratio. A consumer can multiply it by the transform's
   * `worldToMm` and check that the label really sits there — which is what
   * makes "the bar is drawn to scale" a measurable claim rather than a hope.
   */
  metres: number | null;
}

/** The bar itself, kept as numbers so callers can measure it. */
export interface ScaleStampBar {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  divisions: number;
  /** Model length of one division, in metres. */
  divisionMetres: number;
  /** Paper length of one division: exactly `divisionMetres * worldToMm`. */
  divisionWidthMm: number;
}

export interface ScaleStamp {
  bar: ScaleStampBar;
  rects: readonly ScaleStampRect[];
  texts: readonly ScaleStampText[];
  /** Extent of the band from its origin, mm. */
  widthMm: number;
  heightMm: number;
  /** The ratio as printed, e.g. "1:100". Never a rounded stand-in. */
  scaleLabel: string;
}

export interface ScaleStampOptions {
  /** Millimetres of paper per metre of world: `PdfScaleTransform.worldToMm`. */
  worldToMm: number;
  /** Paper the band may use before the page has to grow to hold it, mm. */
  availableWidthMm: number;
  /** Top-left corner of the band, in page millimetres. */
  originXMm: number;
  originYMm: number;
}

/** A drawing layout plus the scale band underneath it. */
export interface StampedSheetLayout {
  page: PdfPage;
  /**
   * The drawing's transform, unchanged. The band is added below and to the
   * right of everything the drawing occupies, so no offset is needed and none
   * is applied: this is the same object `computePdfScaleLayout` returned.
   */
  transform: PdfScaleTransform;
  stamp: ScaleStamp;
}
