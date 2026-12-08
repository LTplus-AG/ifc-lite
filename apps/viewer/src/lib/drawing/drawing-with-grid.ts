/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { planGridSymbols, sectionGridSymbols, withGridSymbols, type Drawing2D, type GridAxisWorld } from '@ifc-lite/drawing-2d';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines';
import { useViewerStore } from '@/store';

/**
 * The IfcGridAxis lines of the symbolic stream as axes in the render frame. The stream
 * pairs are render `(x, z)` at the axis's elevation, the plan cutter's own frame. An axis is two points, so its line is
 * one segment.
 */
export function gridAxesFromLines(lines: readonly SymbolicDrawingLine[]): GridAxisWorld[] {
  const axes = new Map<number, GridAxisWorld>();
  for (const line of lines) {
    if (line.ifcType !== 'IfcGridAxis' || line.entityId === undefined) continue;
    const { start, end } = line.line;
    const elevation = line.worldY ?? 0;
    const known = axes.get(line.entityId);
    if (known) {
      known.end = { x: end.x, y: elevation, z: end.y };
      continue;
    }
    axes.set(line.entityId, {
      entityId: line.entityId,
      tag: line.gridTag ?? '',
      start: { x: start.x, y: elevation, z: start.y },
      end: { x: end.x, y: elevation, z: end.y },
    });
  }
  return [...axes.values()];
}

/**
 * The drawing with its design grid (#12776). An IfcGridAxis has no mesh, so the cutter and
 * the cut-entity gate never see it; the axes come straight from the symbolic stream.
 * A plan draws every visible axis; a cardinal vertical section draws a vertical line and
 * bubble where the plane crosses each one, not limited by the annotation depth slab. A
 * face-pick custom plane draws none. `keep` is the drawing's mesh filter (hiding, isolation),
 * and the Grid class toggle applies too. Once the symbolic stream is parsed the drawing owns
 * the grid: `gridSymbols` is set even when empty, so the annotation overlay does not add back
 * the axes hidden here.
 */
export function drawingWithGrid(
  drawing: Drawing2D,
  symbolicLines: readonly SymbolicDrawingLine[],
  view: {
    axis: 'x' | 'y' | 'z';
    position: number;
    flipped: boolean;
    custom: boolean;
    /** The model's vertical extent in the render frame; a section whose cut is flat (or empty) still spans it. */
    elevation: { min: number; max: number };
    keep: (mesh: { expressId: number; ifcType: string; geometryClass: number }) => boolean;
  },
): Drawing2D {
  if (view.custom || symbolicLines.length === 0) return drawing;
  const owned: Drawing2D = { ...drawing, gridSymbols: [] };
  if (useViewerStore.getState().typeVisibility?.ifcGrid === false) return owned;
  const axes = gridAxesFromLines(symbolicLines)
    .filter((axis) => view.keep({ expressId: axis.entityId, ifcType: 'IfcGridAxis', geometryClass: 0 }));
  if (axes.length === 0) return owned;
  if (view.axis === 'y') return withGridSymbols(owned, planGridSymbols(axes, view.flipped));
  const elevation = {
    min: Math.min(drawing.bounds.min.y, Number.isFinite(view.elevation.min) ? view.elevation.min : Infinity),
    max: Math.max(drawing.bounds.max.y, Number.isFinite(view.elevation.max) ? view.elevation.max : -Infinity),
  };
  return withGridSymbols(owned, sectionGridSymbols(axes, { axis: view.axis, position: view.position, flipped: view.flipped }, elevation));
}
