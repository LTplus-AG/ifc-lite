/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { planGridSymbols, sectionGridSymbols, withGridSymbols, type Drawing2D, type GridAxisWorld } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import { gridLineHidden } from '@/lib/grids/grid-axis-owners';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { buildRenderPointTransform, overlayAlignmentMap, overlaySourceCoordinateInfo, type RenderPointTransform } from '@/lib/model-placement/render-point-transform';

type ViewerModelPlacement = ReturnType<typeof useViewerStore.getState>['modelPlacement'];

/**
 * The model the symbolic stream was parsed from (`store`): its id, for the global ids the
 * hidden set holds, and its workspace placement transform (alignment, manual turn and
 * manual translation), which the cutter's meshes already carry and the overlay applies
 * through `placedSymbols`.
 */
function gridOwner(
  { models, modelPlacement: livePlacement }: ReturnType<typeof useViewerStore.getState>,
  store: object | null,
  modelPlacement: ViewerModelPlacement = livePlacement,
): { modelId: string; visible: boolean; transform: RenderPointTransform | null; fallbackY: number } {
  for (const [modelId, model] of models) {
    if (model.ifcDataStore === store) {
      const bounds = overlaySourceCoordinateInfo(model)?.shiftedBounds;
      const fallbackY = bounds && Number.isFinite(bounds.min.y) && Number.isFinite(bounds.max.y)
        ? (bounds.min.y + bounds.max.y) * 0.5
        : 0;
      return {
        modelId,
        visible: model.visible !== false,
        transform: buildRenderPointTransform({
          alignmentMap: overlayAlignmentMap(model),
          rotation: placementFor(modelPlacement, modelId).rotation,
          translation: displayedTranslation(modelPlacement, modelId),
        }),
        fallbackY,
      };
    }
  }
  return { modelId: 'legacy', visible: true, transform: null, fallbackY: 0 };
}

/**
 * Map non-grid symbolic drawing lines (endpoints and slab-filter centroids) from the
 * model's immutable native parse frame into its current live render frame (#15099).
 *
 * `IfcGridAxis` lines are left untouched; `drawingWithGrid` transforms them once from
 * the native stream so grid axes are never double-transformed.
 */
export function placeDrawingSymbolicLines(
  symbolicLines: readonly SymbolicDrawingLine[],
  store: object | null,
  modelPlacement?: ViewerModelPlacement,
): SymbolicDrawingLine[] {
  if (symbolicLines.length === 0) return symbolicLines as SymbolicDrawingLine[];
  const { transform, fallbackY } = gridOwner(useViewerStore.getState(), store, modelPlacement);
  if (!transform) return symbolicLines as SymbolicDrawingLine[];
  const placed: SymbolicDrawingLine[] = [];
  for (const line of symbolicLines) {
    if (line.ifcType === 'IfcGridAxis') {
      placed.push(line);
      continue;
    }
    const yRef = line.worldY ?? fallbackY;
    const start = transform(line.line.start.x, yRef, line.line.start.y);
    const end = transform(line.line.end.x, yRef, line.line.end.y);
    if (!start || !end) continue;
    let worldX = line.worldX;
    let worldY = line.worldY;
    let worldZ = line.worldZ;
    if (line.worldX !== undefined && line.worldZ !== undefined) {
      const centroid = transform(line.worldX, yRef, -line.worldZ);
      if (centroid) {
        worldX = centroid[0];
        if (line.worldY !== undefined) worldY = centroid[1];
        worldZ = -centroid[2];
      }
    } else if (line.worldY !== undefined) {
      worldY = (start[1] + end[1]) * 0.5;
    }
    placed.push({
      ...line,
      line: {
        start: { x: start[0], y: start[2] },
        end: { x: end[0], y: end[2] },
      },
      worldX,
      worldY,
      worldZ,
    });
  }
  return placed;
}

/**
 * The IfcGridAxis lines of the symbolic stream as axes in the render frame. The stream
 * pairs are render `(x, z)` at the axis's elevation, the plan cutter's own frame. The lines of
 * one axis are the segments of its curve, in curve order (`buildSymbolicDrawingLines`): one for a
 * straight axis, several for a bent or curved one (#14579).
 */
export function gridAxesFromLines(lines: readonly SymbolicDrawingLine[]): GridAxisWorld[] {
  const axes = new Map<number, GridAxisWorld>();
  for (const line of lines) {
    if (line.ifcType !== 'IfcGridAxis' || line.entityId === undefined) continue;
    const { start, end } = line.line;
    const elevation = line.worldY ?? 0;
    const known = axes.get(line.entityId);
    if (known) {
      // An axis two grids list comes twice; only a segment that goes on from the last one is course.
      if (known.end.x !== start.x || known.end.z !== start.y) continue;
      (known.via ??= []).push(known.end);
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
 * face-pick custom plane draws none. The grid is a reference layer (apps/viewer/AGENTS.md, #8767):
 * hiding an axis or its IfcGrid (lens hides too), hiding its model and the Grid class toggle apply, isolation does not. Once the symbolic stream is parsed the drawing owns
 * the grid of `store`: `gridSymbols` is set even when empty, so the annotation overlay does not
 * add back the axes hidden here.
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
    /** Global ids, like every hidden set in the viewer. */
    hiddenIds: ReadonlySet<number>;
    /** The data store the symbolic stream was parsed from. */
    store: IfcDataStore | null;
    /** Placement snapshot captured at the start of the cut so grid and geometry agree. */
    modelPlacement?: ViewerModelPlacement;
  },
): Drawing2D {
  if (view.custom || symbolicLines.length === 0) return drawing;
  const owned: Drawing2D = { ...drawing, gridSymbols: [] };
  const state = useViewerStore.getState();
  if (state.typeVisibility?.ifcGrid === false) return owned;
  const { modelId, visible, transform } = gridOwner(state, view.store, view.modelPlacement);
  if (!visible) return owned;
  // Hides and lens hides apply, as on the 3D grid overlay.
  const isHidden = (expressId: number) => {
    const id = toGlobalIdFromModels(state.models, modelId, expressId);
    return view.hiddenIds.has(id) || state.lensHiddenIds.has(id);
  };
  const mutationView = modelId === 'legacy' ? getLegacyMutationView(state.mutationViews) : state.mutationViews.get(modelId);
  const hidden = view.store ? gridLineHidden(view.store, mutationView, isHidden) : isHidden;
  const mapPoint = (p: GridAxisWorld['start']): GridAxisWorld['start'] | null => {
    if (!transform) return p;
    const mapped = transform(p.x, p.y, p.z);
    return mapped ? { x: mapped[0], y: mapped[1], z: mapped[2] } : null;
  };
  const axes: GridAxisWorld[] = [];
  for (const axis of gridAxesFromLines(symbolicLines)) {
    if (hidden(axis.entityId)) continue;
    const start = mapPoint(axis.start);
    const end = mapPoint(axis.end);
    if (!start || !end) continue;
    let via: GridAxisWorld['via'];
    if (axis.via) {
      via = [];
      let ok = true;
      for (const point of axis.via) {
        const mapped = mapPoint(point);
        if (!mapped) { ok = false; break; }
        via.push(mapped);
      }
      if (!ok) continue;
    }
    axes.push({ ...axis, start, via, end });
  }
  if (axes.length === 0) return owned;
  if (view.axis === 'y') return withGridSymbols(owned, planGridSymbols(axes, view.flipped));
  const elevation = {
    min: Math.min(drawing.bounds.min.y, Number.isFinite(view.elevation.min) ? view.elevation.min : Infinity),
    max: Math.max(drawing.bounds.max.y, Number.isFinite(view.elevation.max) ? view.elevation.max : -Infinity),
  };
  return withGridSymbols(owned, sectionGridSymbols(axes, { axis: view.axis, position: view.position, flipped: view.flipped }, elevation));
}
