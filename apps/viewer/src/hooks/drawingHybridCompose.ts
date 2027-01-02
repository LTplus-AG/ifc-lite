/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure hybrid drawing composition extracted from `useDrawingGeneration.ts`.
 *
 * Aligns authored symbolic representations with section-cut entity bounds,
 * filters replaced cut lines/polygons/layer-base polygons, and recomputes the
 * combined 2D drawing bounds.
 */

import type { Drawing2D, DrawingLine } from '@ifc-lite/drawing-2d';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';
import { orientSymbolicDrawingLines } from './orientSymbolicDrawingLines.js';

export interface ComposeHybridDrawingParams {
  result: Drawing2D;
  symbolicLines: SymbolicDrawingLine[];
  flipped: boolean;
  custom: boolean;
  inAnnotationSlab: (line: SymbolicDrawingLine) => boolean;
  annotationInPlan: (line: SymbolicDrawingLine) => boolean;
  toGlobal: (id: number) => number;
}

export interface ComposedHybridDrawing {
  drawing: Drawing2D;
  authoredSymbols: ReadonlySet<number>;
}

/**
 * Merge symbolic representations into a generated section-cut drawing,
 * replacing cut geometry for entities that have relevant symbolic lines.
 */
export function composeHybridDrawing({
  result,
  symbolicLines,
  flipped,
  custom,
  inAnnotationSlab,
  annotationInPlan,
  toGlobal,
}: ComposeHybridDrawingParams): ComposedHybridDrawing {
  // Get entity IDs that actually appear in the section cut (these are being cut by the plane)
  const cutEntityIds = new Set<number>();
  for (const line of result.lines) {
    if (line.entityId !== undefined) cutEntityIds.add(line.entityId);
  }
  // Also check cut polygons for entity IDs
  for (const poly of result.cutPolygons ?? []) {
    if ((poly as { entityId?: number }).entityId !== undefined) cutEntityIds.add((poly as { entityId?: number }).entityId!);
  }

  const orientedSymbolicLines = orientSymbolicDrawingLines(
    symbolicLines, flipped && !custom,
  );

  // Cull annotations to a thin view-depth slab IN FRONT of the cut.
  //
  // IfcAnnotation / IfcGridAxis polylines (dimensions, room tags, grid
  // bubbles) live at a single elevation but have no body geometry —
  // the `cutEntityIds.has(line.entityId)` filter below never matches
  // them, so without this they render regardless of where the
  // section sits.
  //
  // Reduce every cut mode (cardinal X/Y/Z + face-pick custom plane)
  // to a single half-space test against a unit normal + signed
  // distance. For cardinal axes the normal is the basis vector and
  // distance is `position` (already in shifted-bounds coords, the
  // same space the symbolic centroids land in). For custom planes
  // the WASM cutter already uses `normal`/`distance` verbatim, so
  // re-use both here for consistency with the cap.
  //
  // The kept window is `−ANNOTATION_VIEW_DEPTH ≤ signedDist ≤ 0` on
  // the −normal side — the side BELOW a down-looking camera, where
  // IFC dimensions live (authored at the storey's floor elevation,
  // not at the cut height). Flipped sections look at the same world
  // from the opposite side, so the slab mirrors to
  // `0 ≤ signedDist ≤ ANNOTATION_VIEW_DEPTH`.
  //
  // Anything on the wrong side of the cut, or farther than the view
  // depth on the right side, is dropped — without the upper bound,
  // dimensions from every storey beyond the cut stacked on top of
  // each other because the half-space alone is unbounded along the
  // camera axis.
  //
  // Annotations missing a recoverable centroid (older WASM build,
  // or a degenerate polyline) are kept — over-rendering is preferable
  // to silently dropping authored dimensions when the runtime can't
  // classify them.
  const annotationCulled = orientedSymbolicLines.filter(inAnnotationSlab);

  // Only include symbolic lines for entities that are ACTUALLY being cut, so symbols from other
  // floors not intersected by the section plane drop out. A plan's curve-only IfcAnnotation is
  // never cut: the view-depth slab plus the meshes' hiding, isolation and class visibility scope
  // it (#12725). Local symbolic ids become global ids for federated models.
  const authoredLocalIds = new Set<number>();
  const relevantSymbolicLines: SymbolicDrawingLine[] = [];
  const entitiesWithRelevantSymbols = new Set<number>();
  for (const line of annotationCulled) {
    if (line.entityId === undefined) continue;
    const globalId = toGlobal(line.entityId);
    if (!annotationInPlan(line) && !cutEntityIds.has(globalId)) continue;
    authoredLocalIds.add(line.entityId);
    entitiesWithRelevantSymbols.add(globalId);
    relevantSymbolicLines.push(globalId === line.entityId ? line : { ...line, entityId: globalId });
  }

  // Align symbolic geometry with section cut geometry using bounding box matching
  // Plan representations often have different local origins than Body representations
  // So we compute per-entity transforms to align Plan bbox center with section cut bbox center

  // Build per-entity bounding boxes for section cut
  const sectionCutBounds = new Map<number, { minX: number; minY: number; maxX: number; maxY: number }>();
  const updateBounds = (entityId: number, x: number, y: number) => {
    const bounds = sectionCutBounds.get(entityId) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
    sectionCutBounds.set(entityId, bounds);
  };
  for (const line of result.lines) {
    if (line.entityId === undefined) continue;
    updateBounds(line.entityId, line.line.start.x, line.line.start.y);
    updateBounds(line.entityId, line.line.end.x, line.line.end.y);
  }
  // Include cut polygon vertices in bounds computation
  for (const poly of result.cutPolygons ?? []) {
    const entityId = (poly as { entityId?: number }).entityId;
    if (entityId === undefined) continue;
    for (const pt of poly.polygon.outer) {
      updateBounds(entityId, pt.x, pt.y);
    }
    for (const hole of poly.polygon.holes) {
      for (const pt of hole) {
        updateBounds(entityId, pt.x, pt.y);
      }
    }
  }

  // Build per-entity bounding boxes for symbolic
  const symbolicBounds = new Map<number, { minX: number; minY: number; maxX: number; maxY: number }>();
  const centredWindows = new Set<number>();
  for (const line of relevantSymbolicLines) {
    if (line.entityId === undefined) continue;
    // A window can have a centre stroke and a one-sided opening tick. When
    // the stroke already bisects the cut, recentering their combined bounds
    // would move the frame off its opening (#14913).
    const cut = sectionCutBounds.get(line.entityId);
    if (cut && /^ifcwindow(standardcase)?$/i.test(line.ifcType ?? '')) {
      const { start, end } = line.line;
      const dx = end.x - start.x, dy = end.y - start.y;
      const tolerance = 1e-5;
      const width = cut.maxX - cut.minX, height = cut.maxY - cut.minY;
      const span = width >= height ? Math.abs(dx) : Math.abs(dy);
      if (span > tolerance
        && Math.abs(start.x + end.x - cut.minX - cut.maxX) <= tolerance
        && Math.abs(start.y + end.y - cut.minY - cut.maxY) <= tolerance
        && Math.abs(span - Math.max(width, height)) <= tolerance) {
        centredWindows.add(line.entityId);
      }
    }
    const bounds = symbolicBounds.get(line.entityId) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    bounds.minX = Math.min(bounds.minX, line.line.start.x, line.line.end.x);
    bounds.minY = Math.min(bounds.minY, line.line.start.y, line.line.end.y);
    bounds.maxX = Math.max(bounds.maxX, line.line.start.x, line.line.end.x);
    bounds.maxY = Math.max(bounds.maxY, line.line.start.y, line.line.end.y);
    symbolicBounds.set(line.entityId, bounds);
  }

  // Compute per-entity alignment transforms (center-to-center offset)
  const alignmentOffsets = new Map<number, { dx: number; dy: number }>();
  for (const entityId of entitiesWithRelevantSymbols) {
    const scBounds = sectionCutBounds.get(entityId);
    const symBounds = symbolicBounds.get(entityId);
    if (scBounds && symBounds && !centredWindows.has(entityId)) {
      const scCenterX = (scBounds.minX + scBounds.maxX) / 2;
      const scCenterY = (scBounds.minY + scBounds.maxY) / 2;
      const symCenterX = (symBounds.minX + symBounds.maxX) / 2;
      const symCenterY = (symBounds.minY + symBounds.maxY) / 2;
      alignmentOffsets.set(entityId, {
        dx: scCenterX - symCenterX,
        dy: scCenterY - symCenterY,
      });
    }
  }

  // Apply alignment offsets to symbolic lines
  const alignedSymbolicLines = relevantSymbolicLines.map(line => {
    const offset = line.entityId !== undefined ? alignmentOffsets.get(line.entityId) : undefined;
    if (offset) {
      return {
        ...line,
        line: {
          start: { x: line.line.start.x + offset.dx, y: line.line.start.y + offset.dy },
          end: { x: line.line.end.x + offset.dx, y: line.line.end.y + offset.dy },
        },
      };
    }
    return line;
  });

  // Filter out section cut lines for entities that have relevant symbolic representations
  const filteredLines = result.lines.filter((line: DrawingLine) =>
    line.entityId === undefined || !entitiesWithRelevantSymbols.has(line.entityId)
  );

  // Also filter cut polygons for entities with relevant symbols
  const filteredCutPolygons = result.cutPolygons?.filter((poly: { entityId?: number }) =>
    poly.entityId === undefined || !entitiesWithRelevantSymbols.has(poly.entityId)
  ) ?? [];

  // Combine filtered section cuts with aligned symbolic lines
  const combinedLines = [...filteredLines, ...alignedSymbolicLines];

  // Recalculate bounds with combined lines and polygons
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const line of combinedLines) {
    minX = Math.min(minX, line.line.start.x, line.line.end.x);
    minY = Math.min(minY, line.line.start.y, line.line.end.y);
    maxX = Math.max(maxX, line.line.start.x, line.line.end.x);
    maxY = Math.max(maxY, line.line.start.y, line.line.end.y);
  }
  // Include polygon vertices in bounds
  for (const poly of filteredCutPolygons) {
    for (const pt of poly.polygon.outer) {
      minX = Math.min(minX, pt.x);
      minY = Math.min(minY, pt.y);
      maxX = Math.max(maxX, pt.x);
      maxY = Math.max(maxY, pt.y);
    }
    for (const hole of poly.polygon.holes) {
      for (const pt of hole) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
    }
  }

  // Create hybrid drawing
  // Keep the opaque layer-base backstop (3D overlay only) in step with the
  // filtered per-layer fills, so an entity replaced by a symbolic rep does
  // not leave a base with no colour fills behind it.
  const filteredLayerBasePolygons = result.layerBaseCutPolygons?.filter(
    (poly: { entityId?: number }) =>
      poly.entityId === undefined || !entitiesWithRelevantSymbols.has(poly.entityId),
  );

  const hybridDrawing: Drawing2D = {
    ...result,
    lines: combinedLines,
    cutPolygons: filteredCutPolygons,
    layerBaseCutPolygons: filteredLayerBasePolygons,
    bounds: {
      min: { x: isFinite(minX) ? minX : result.bounds.min.x, y: isFinite(minY) ? minY : result.bounds.min.y },
      max: { x: isFinite(maxX) ? maxX : result.bounds.max.x, y: isFinite(maxY) ? maxY : result.bounds.max.y },
    },
    stats: {
      ...result.stats,
      cutLineCount: combinedLines.length,
    },
  };

  return { drawing: hybridDrawing, authoredSymbols: authoredLocalIds };
}
