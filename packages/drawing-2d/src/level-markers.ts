/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey level markers for vertical sections and elevations: per storey a
 * horizontal datum line across the drawing, a level symbol and the label
 * `<name> ±0.00` / `<name> +3.00`, set against the project's ±0.00.
 *
 * # Two heights per storey (critical)
 * `elevation` is the storey's `Elevation` after `lengthUnitScale`
 * (`spatialHierarchy.storeyElevations`, read in
 * `packages/parser/src/spatial-hierarchy-builder.ts`). It is model-relative:
 * it omits the building and site placement Z. It decides only the label.
 * `y` is where the line goes: the storey's height in the drawing frame (the
 * render frame, Y up, metres), which the caller derives from the storey's
 * placement chain and the render shift. Section drawings carry height on
 * drawing Y (see `sheetFlipsY`), so `y` is used verbatim.
 */

import type { Bounds2D, Drawing2D, LevelMarker, Line2D } from './types.js';
import { boundsWithLevelMarkerExtents } from './svg-level-markers.js';

/** One storey to mark. */
export interface LevelStorey {
  name: string;
  /** `Elevation` in metres (unit scale applied), model-relative. Labels only. */
  elevation: number;
  /** Height of the storey in the drawing frame, metres. Places the datum line. */
  y: number;
}

export interface LevelMarkerOptions {
  /**
   * The `Elevation` (metres) that reads `±0.00`. Default: the storey whose
   * Elevation is 0, else the lowest storey.
   */
  referenceElevation?: number;
  /** Level symbol width on paper in mm (default 3). */
  symbolMm?: number;
  /** Label height on paper in mm (default 2.5). */
  textMm?: number;
  /**
   * Metres per project length unit, as the IFC project declares it (0.001 for
   * a millimetre project). Labels print in that unit, so a 3.1 m storey reads
   * `+3100.00` in a millimetre model. Default 1 (metres). Only the printed
   * number changes: `LevelMarker.elevation`, `y` and every coordinate stay in
   * metres.
   */
  labelUnitScale?: number;
  /**
   * The extent, in drawing metres, the datum lines span and the symbols sit
   * beside. Default `drawing.bounds`. A host that frames only part of the
   * drawing (the viewer's Fit leaves detached far-off objects out) passes that
   * frame, so the markers stay next to what it shows.
   */
  anchorBounds?: Bounds2D;
}

/** Cardinal vertical cuts only: a plan has no height axis, a custom plane no fixed one. */
export function supportsLevelMarkers(drawing: Pick<Drawing2D, 'config'>): boolean {
  const plane = drawing.config.plane;
  return plane.axis !== 'y' && plane.customPlane === undefined;
}

/**
 * `±0.00` at the datum, else a signed height with two decimals. `elevation` is
 * in metres; `unitScale` (metres per project unit, default 1) sets the unit it
 * prints in.
 */
export function formatLevel(elevation: number, unitScale = 1): string {
  const rounded = Math.round((elevation / (unitScale > 0 && Number.isFinite(unitScale) ? unitScale : 1)) * 100) / 100;
  if (rounded === 0) return '±0.00';
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded).toFixed(2)}`;
}

/**
 * A storey name as one line of label text: every run of whitespace that holds a
 * control character (line breaks, tabs, the rest of C0 and C1) or U+2028/U+2029
 * becomes one space, and the ends are trimmed. Every output writes the label as
 * a single line and sizes its bounds for one; jsPDF would otherwise split the
 * text at each line feed, and DXF and PDF would carry raw controls. One greedy
 * class per run keeps this linear in the name's length.
 */
function oneLineName(name: string): string {
  return name.replace(/[\s\p{Cc}]+/gu, (run) => (/[\p{Cc}\u2028\u2029]/u.test(run) ? ' ' : run)).trim();
}

/**
 * The markers for `storeys`, one per storey with finite numbers, lowest first.
 * Empty for a plan, a custom plane, no storeys, or empty anchor bounds.
 */
export function buildLevelMarkers(
  storeys: readonly LevelStorey[],
  drawing: Pick<Drawing2D, 'config' | 'bounds'>,
  options: LevelMarkerOptions = {},
): LevelMarker[] {
  if (!supportsLevelMarkers(drawing)) return [];
  const usable = storeys.filter((s) => Number.isFinite(s.elevation) && Number.isFinite(s.y));
  if (usable.length === 0) return [];
  const scale = Number.isFinite(drawing.config.scale) && drawing.config.scale > 0 ? drawing.config.scale : 100;
  const symbol = ((options.symbolMm ?? 3) / 1000) * scale;
  const textHeight = ((options.textMm ?? 2.5) / 1000) * scale;
  const reference = options.referenceElevation
    ?? usable.find((s) => s.elevation === 0)?.elevation
    ?? Math.min(...usable.map((s) => s.elevation));

  const anchor = options.anchorBounds ?? drawing.bounds;
  // A cut through nothing has empty (infinite) bounds: nothing to stand beside.
  if (!Number.isFinite(anchor.min.x) || !Number.isFinite(anchor.max.x)) return [];
  const symbolX = anchor.min.x - symbol;
  const lineStart = symbolX - symbol / 2;
  const lineEnd = anchor.max.x;
  const sorted = [...usable].sort((a, b) => a.y - b.y);
  return sorted.map((storey) => {
    const elevation = storey.elevation - reference;
    const label = `${oneLineName(storey.name)} ${formatLevel(elevation, options.labelUnitScale)}`;
    const y = storey.y;
    const top = y + symbol * 0.866;
    const left = { x: symbolX - symbol / 2, y: top };
    const right = { x: symbolX + symbol / 2, y: top };
    const apex = { x: symbolX, y };
    const symbolLines: Line2D[] = [
      { start: left, end: right },
      { start: right, end: apex },
      { start: apex, end: left },
    ];
    return {
      name: storey.name,
      elevation,
      y,
      label,
      line: { start: { x: lineStart, y }, end: { x: lineEnd, y } },
      symbol: symbolLines,
      // Right-aligned against the symbol in drawing space (the exporters turn
      // that around on a sheet that mirrors X).
      text: { at: { x: lineStart - symbol / 2, y }, heightM: textHeight, value: label },
      paperMm: { symbol: options.symbolMm ?? 3, text: options.textMm ?? 2.5 },
    };
  });
}

/**
 * `drawing` with `levelMarkers` set and its bounds widened to hold them, or
 * `drawing` itself when there is nothing to mark. Opt-in: nothing calls this
 * unless a host turns level markers on.
 */
export function withLevelMarkers(
  drawing: Drawing2D,
  storeys: readonly LevelStorey[],
  options: LevelMarkerOptions = {},
): Drawing2D {
  const levelMarkers = buildLevelMarkers(storeys, drawing, options);
  if (levelMarkers.length === 0) return drawing;
  const geometryBounds = drawing.geometryBounds ?? {
    min: { ...drawing.bounds.min },
    max: { ...drawing.bounds.max },
  };
  return { ...drawing, levelMarkers, bounds: boundsWithLevelMarkerExtents(drawing.bounds, levelMarkers), geometryBounds };
}

export { boundsWithLevelMarkerExtents, createLevelMarkerLayer, estimateLevelLabelWidth, fitSheetViewportForLevelMarkers, placeLevelMarkerOnSheet, type PlacedLevelMarker } from './svg-level-markers.js';
