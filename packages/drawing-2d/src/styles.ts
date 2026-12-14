/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drawing Styles - Hatch patterns and line styles for architectural drawings
 *
 * Based on ISO 128-50 and common CAD conventions for BIM drawings.
 */

import type { LineCategory } from './types.js';

export { HATCH_PATTERNS, getHatchPattern } from './hatch-patterns.js';
export type { HatchPattern, HatchPatternType } from './hatch-patterns.js';

// ═══════════════════════════════════════════════════════════════════════════
// LINE STYLES
// ═══════════════════════════════════════════════════════════════════════════

export interface LineStyle {
  /** Line weight in mm */
  weight: number;
  /** Stroke color (hex) */
  color: string;
  /** Dash pattern [dash, gap, ...] in mm. Empty = solid */
  dashPattern: number[];
  /** Line cap style */
  lineCap: 'butt' | 'round' | 'square';
  /** Line join style */
  lineJoin: 'miter' | 'round' | 'bevel';
}

/**
 * ISO 128 standard line weights and styles by category
 */
export const LINE_STYLES: Record<LineCategory, LineStyle> = {
  cut: {
    weight: 0.5,
    color: '#000000',
    dashPattern: [],
    lineCap: 'round',
    lineJoin: 'round',
  },
  projection: {
    weight: 0.25,
    color: '#000000',
    dashPattern: [],
    lineCap: 'round',
    lineJoin: 'round',
  },
  hidden: {
    weight: 0.18,
    color: '#666666',
    dashPattern: [2, 1],
    lineCap: 'butt',
    lineJoin: 'round',
  },
  silhouette: {
    weight: 0.35,
    color: '#000000',
    dashPattern: [],
    lineCap: 'round',
    lineJoin: 'round',
  },
  crease: {
    weight: 0.18,
    color: '#000000',
    dashPattern: [],
    lineCap: 'round',
    lineJoin: 'round',
  },
  boundary: {
    weight: 0.25,
    color: '#000000',
    dashPattern: [],
    lineCap: 'round',
    lineJoin: 'round',
  },
  annotation: {
    weight: 0.13,
    color: '#000000',
    dashPattern: [],
    lineCap: 'butt',
    lineJoin: 'miter',
  },
};

/**
 * Per-IFC-type line weight overrides
 */
export const TYPE_LINE_WEIGHTS: Record<string, Partial<Record<LineCategory, number>>> = {
  IfcWall: { cut: 0.7, projection: 0.35 },
  IfcWallStandardCase: { cut: 0.7, projection: 0.35 },
  IfcSlab: { cut: 0.5, projection: 0.25 },
  IfcColumn: { cut: 0.5, projection: 0.35 },
  IfcBeam: { cut: 0.5, projection: 0.35 },
  IfcWindow: { cut: 0.35, projection: 0.18 },
  IfcDoor: { cut: 0.35, projection: 0.25 },
  IfcStair: { cut: 0.35, projection: 0.25 },
  IfcFurnishingElement: { cut: 0.18, projection: 0.13 },
  IfcFurniture: { cut: 0.18, projection: 0.13 },
  IfcSpace: { cut: 0.09, projection: 0.09 },
};

/**
 * Get line style for a category and optional IFC type override
 */
export function getLineStyle(category: LineCategory, ifcType?: string): LineStyle {
  const baseStyle = LINE_STYLES[category];

  if (ifcType && Object.hasOwn(TYPE_LINE_WEIGHTS, ifcType)) {
    const override = TYPE_LINE_WEIGHTS[ifcType][category];
    if (override !== undefined) {
      return { ...baseStyle, weight: override };
    }
  }

  return baseStyle;
}

// ═══════════════════════════════════════════════════════════════════════════
// DRAWING SCALES
// ═══════════════════════════════════════════════════════════════════════════

export interface DrawingScale {
  /** Display name */
  name: string;
  /** Scale factor (e.g., 100 for 1:100) */
  factor: number;
  /** Typical use case */
  useCase: string;
}

export const COMMON_SCALES: DrawingScale[] = [
  { name: '1:1', factor: 1, useCase: 'Full size details' },
  { name: '1:2', factor: 2, useCase: 'Large details' },
  { name: '1:5', factor: 5, useCase: 'Construction details' },
  { name: '1:10', factor: 10, useCase: 'Details' },
  { name: '1:20', factor: 20, useCase: 'Room plans, sections' },
  { name: '1:50', factor: 50, useCase: 'Floor plans, elevations' },
  { name: '1:100', factor: 100, useCase: 'Building plans' },
  { name: '1:200', factor: 200, useCase: 'Site plans' },
  { name: '1:500', factor: 500, useCase: 'Site context' },
  { name: '1:1000', factor: 1000, useCase: 'Urban context' },
];

/** Fraction of the sheet a drawing may occupy, leaving a 10% margin. */
const FIT_MARGIN = 0.9;

/**
 * Pick the tightest common scale at which a model of `boundsWidth` x
 * `boundsHeight` fits the paper, or the coarsest scale in the table if none
 * of them do.
 *
 * That second clause is a real limitation, not a formality. The table stops at
 * 1:1000, so a model past roughly 378 x 267 m has no fitting entry and gets
 * 1:1000 anyway: a 500 x 300 m site comes back as 1:1000, which puts 500 mm on
 * 378 mm of usable A3 and overruns by a third. The caller cannot tell that
 * apart from a fitting answer, which is the same complaint that motivates the
 * throw below, and it is left this way only because narrowing the return type
 * is a bigger change than this fix. Check the result yourself if your models
 * can be that large.
 *
 * UNITS, because the two arguments are not in the same one: the BOUNDS are
 * metres (model space) and the PAPER is millimetres (drawing space). At 1:100
 * a 30 m wall is 300 mm on paper, so the conversion is `metres * 1000 / factor`.
 *
 * Throws on a non-finite or non-positive input rather than returning a scale.
 * A scale has no safe default: the coarsest entry is a real scale, and for a
 * large site it is even the right one, so a caller cannot tell a fallback
 * apart from an answer.
 */
export function getRecommendedScale(
  boundsWidth: number,
  boundsHeight: number,
  paperWidth: number = PAPER_SIZES.A3_LANDSCAPE.width,
  paperHeight: number = PAPER_SIZES.A3_LANDSCAPE.height
): DrawingScale {
  for (const [label, value] of Object.entries({ boundsWidth, boundsHeight, paperWidth, paperHeight })) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(
        `Invalid ${label} for getRecommendedScale: ${value}. ` +
        `Expected a positive finite number (bounds in metres, paper in millimetres).`
      );
    }
  }

  const usableWidth = paperWidth * FIT_MARGIN;
  const usableHeight = paperHeight * FIT_MARGIN;

  // COMMON_SCALES runs finest (1:1) to coarsest (1:1000), so the first fit is
  // the tightest one.
  for (const scale of COMMON_SCALES) {
    // `1000 / factor` is how the rest of the package spells metres-to-paper-mm
    // (pdf-scale.ts, sheet-types.ts, svg-exporter.ts). Kept identical so a grep
    // for it finds every site.
    const worldToMm = 1000 / scale.factor;
    if (boundsWidth * worldToMm <= usableWidth && boundsHeight * worldToMm <= usableHeight) {
      return scale;
    }
  }

  return COMMON_SCALES[COMMON_SCALES.length - 1];
}

// ═══════════════════════════════════════════════════════════════════════════
// PAPER SIZES
// ═══════════════════════════════════════════════════════════════════════════

export interface PaperSize {
  name: string;
  width: number; // mm
  height: number; // mm
}

export const PAPER_SIZES: Record<string, PaperSize> = {
  A4: { name: 'A4', width: 210, height: 297 },
  A4_LANDSCAPE: { name: 'A4 Landscape', width: 297, height: 210 },
  A3: { name: 'A3', width: 297, height: 420 },
  A3_LANDSCAPE: { name: 'A3 Landscape', width: 420, height: 297 },
  A2: { name: 'A2', width: 420, height: 594 },
  A2_LANDSCAPE: { name: 'A2 Landscape', width: 594, height: 420 },
  A1: { name: 'A1', width: 594, height: 841 },
  A1_LANDSCAPE: { name: 'A1 Landscape', width: 841, height: 594 },
  A0: { name: 'A0', width: 841, height: 1189 },
  A0_LANDSCAPE: { name: 'A0 Landscape', width: 1189, height: 841 },
};
