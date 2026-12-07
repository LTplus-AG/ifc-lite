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

import type { Drawing2D, LevelMarker, Line2D } from './types.js';
import { estimateLevelLabelWidth } from './svg-level-markers.js';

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
 * The markers for `storeys`, one per storey with finite numbers, lowest first.
 * Empty for a plan, a custom plane, or no storeys.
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

  const symbolX = drawing.bounds.min.x - symbol;
  const lineStart = symbolX - symbol / 2;
  const lineEnd = drawing.bounds.max.x;
  const sorted = [...usable].sort((a, b) => a.y - b.y);
  return sorted.map((storey) => {
    const elevation = storey.elevation - reference;
    const label = `${storey.name} ${formatLevel(elevation, options.labelUnitScale)}`;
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
  let { min, max } = drawing.bounds;
  min = { ...min };
  max = { ...max };
  for (const marker of levelMarkers) {
    const textWidth = estimateLevelLabelWidth(marker.label, marker.text.heightM);
    min.x = Math.min(min.x, marker.line.start.x, marker.text.at.x - textWidth);
    max.x = Math.max(max.x, marker.line.end.x);
    // The label is centred on its line and may be taller than the symbol.
    min.y = Math.min(min.y, marker.text.at.y - marker.text.heightM / 2);
    max.y = Math.max(max.y, marker.text.at.y + marker.text.heightM / 2);
    for (const l of marker.symbol) {
      for (const p of [l.start, l.end]) {
        min.y = Math.min(min.y, p.y);
        max.y = Math.max(max.y, p.y);
      }
    }
  }
  return { ...drawing, levelMarkers, bounds: { min, max }, geometryBounds };
}

export { createLevelMarkerLayer, estimateLevelLabelWidth, fitSheetViewportForLevelMarkers, placeLevelMarkerOnSheet, type PlacedLevelMarker } from './svg-level-markers.js';
