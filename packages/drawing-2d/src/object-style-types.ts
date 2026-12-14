/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type definitions and dash-pattern lookup table for 2D object styles.
 */

import type { HatchPatternType } from './hatch-patterns.js';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

export type LinePatternPreset = 'solid' | 'dashed' | 'dotted' | 'dashdot' | 'center';

export interface ObjectStyleLineProps {
  /** Pen weight in mm (AutoCAD equivalent: 0.4 ≈ "medium-heavy") */
  lineWeight: number;
  /** Stroke color in hex (#RRGGBB) */
  lineColor: string;
  /** Line dash pattern */
  linePattern: LinePatternPreset;
}

export interface ObjectStyleHatch {
  /** SVG / architectural hatch pattern type */
  pattern: HatchPatternType;
  /** Spacing between hatch lines in paper mm (on the printed sheet), at every drawing scale */
  spacing: number;
  /** Primary angle in degrees */
  angle: number;
  /** Secondary angle for cross-hatch patterns */
  secondaryAngle?: number;
  /** Hatch line color */
  lineColor: string;
  /** Hatch line weight in mm */
  lineWeight: number;
}

/**
 * Full graphic style for one IFC element category.
 * Optional fields fall back to `DEFAULT_OBJECT_STYLES['_default']`.
 */
export interface ObjectStyle {
  /** Human-readable label (used in the Object Styles UI table) */
  label: string;
  /** Whether this category appears in 2D views at all */
  visible: boolean;
  /** Cut-plane line style (elements intersected by the section plane) */
  cutLines: ObjectStyleLineProps;
  /** Below-cut projection line style */
  projectionLines: ObjectStyleLineProps;
  /** Solid fill color for the cut polygon face. null = transparent */
  fillColor: string | null;
  /** Hatch/pattern overlay applied on top of the fill. null = no hatch */
  hatch: ObjectStyleHatch | null;
}

/**
 * Complete per-IFC-type object styles map.
 * Keys are IFC PascalCase type names (e.g. "IfcColumn").
 * Use "_default" key for the global fallback.
 */
export type ObjectStylesConfig = Record<string, ObjectStyle>;

/** Per-style partial override accepted by the deep-merge in resolveObjectStyle. */
export type ObjectStyleOverride =
  Partial<Omit<ObjectStyle, 'cutLines' | 'projectionLines' | 'hatch'>> & {
    cutLines?: Partial<ObjectStyleLineProps>;
    projectionLines?: Partial<ObjectStyleLineProps>;
    hatch?: Partial<ObjectStyleHatch> | null;
  };

/** Map of partial per-type overrides passed into resolve / visibility helpers. */
export type ObjectStyleOverrides = Partial<Record<string, ObjectStyleOverride>>;

// ═══════════════════════════════════════════════════════════════════════════
// DASH-PATTERN LOOKUP
// ═══════════════════════════════════════════════════════════════════════════

/** SVG stroke-dasharray values (mm) for each line pattern preset */
export const LINE_PATTERN_DASH_ARRAYS: Record<LinePatternPreset, number[]> = {
  solid: [],
  dashed: [2, 1],
  dotted: [0.5, 0.5],
  dashdot: [3, 1, 0.5, 1],
  center: [6, 1, 1, 1],
};
