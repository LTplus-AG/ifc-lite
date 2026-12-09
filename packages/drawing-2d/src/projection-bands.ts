/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Projection bands — classify geometry that lies *beyond* the section cut
 * into the two architectural floor-plan reference bands (issue #979):
 *
 *  - **VISIBLE** (toward the floor, the side a down-looking plan keeps):
 *    drawn as a **thin solid** projected edge.
 *  - **OVERHEAD** (above the cut — beams, soffits, roofs, eaves):
 *    drawn **dashed** (mapped to `visibility: 'hidden'` downstream so the
 *    existing hidden-line styling applies with no renderer change).
 *
 * # Sign convention (locked — matches the rest of the pipeline)
 * Given a world coordinate `coord` along the cut axis and the plane
 * `position`, the signed, *flip-adjusted* depth is
 *
 *   `d = flipped ? -(coord - position) : (coord - position)`
 *
 * which is the mirror of the annotation-cull half-space test in
 * `useDrawingGeneration`. With `d`:
 *
 *   - `d < 0` => BELOW the cut (toward the floor, nearer the viewer) => VISIBLE
 *   - `d > 0` => ABOVE the cut (overhead, farther from the viewer)  => OVERHEAD
 *
 * # View depth (hidden-line removal, issue #2639)
 * The hidden-line classifier and `DrawingLine.depth` / `depthEnd` carry the
 * VIEW DEPTH `-d`: 0 at the cut plane, increasing into the kept half,
 * smaller means nearer the viewer. The occluder depth raster stores the
 * per-pixel minimum view depth of the kept half (`d` in
 * `[-occluderDepth, 0]`), and a line sample is visible where
 * `lineDepth <= bufferDepth + bias`. Every depth a line producer emits MUST
 * be in this convention or hidden-line removal silently degrades.
 *
 * `flipped` only mirrors which half-space is "below"; it never re-derives a
 * flipped plane normal (the cutter keeps the unflipped normal — see
 * `section-cutter.ts`), so band math applies the flip sign itself.
 *
 * All depths are in the same metric, RTC-shifted world space the section
 * cutter and `MeshData.positions` use (WASM applies `unit_scale` upstream).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { SectionConfig, SectionPlaneConfig, Vec3, DrawingLine, MeshOutline2D } from './types.js';
import { OutlineDepthIndex } from './outline-depth.js';
import { signedAxisDepth, signedDepth, projectPointForPlane } from './projection-depth.js';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

/** Classification of geometry relative to the two projection bands. */
export type ProjectionBand =
  | 'visible'   // below the cut → thin solid
  | 'overhead'  // above the cut → dashed
  | 'spanning'  // straddles the cut (drawn solid; the cut line itself is separate)
  | 'cull';     // outside both bands → drop

/** The side of the cut a mesh clipped there lies on. */
export type CutSide = Extract<ProjectionBand, 'visible' | 'overhead'>;

/** Depth window beyond the cut, per side, in world units. Both > 0. */
export interface ProjectionBandDepths {
  /** How far below the cut (toward the floor) to project as VISIBLE/solid. */
  below: number;
  /** How far above the cut (overhead) to project as OVERHEAD/dashed. */
  above: number;
}

/**
 * How far past a band's edge geometry still counts as on it, metres. The viewer derives a cardinal cut's position as
 * `min + (percent / 100) * (max - min)` over the render frame's bounds, so it is off by a few ulps of its own
 * magnitude (0.4 * 3 is 1.2000000000000002). 1e-9 m covers that for coordinates up to ~1e4 m, and the
 * `Number.EPSILON * |position|` term keeps the allowance above it at larger ones (a 5e6 m coordinate has an
 * ulp of 9.3e-10 m). Never below the exact comparison it replaces (0), and under 1e-8 m up to 5e6 m.
 */
export function bandEdgeTolerance(position: number): number {
  return 1e-9 + 8 * Number.EPSILON * Math.abs(position);
}

/**
 * The band depths of `config`, each widened by `bandEdgeTolerance` on a cardinal plane (an `x`, `y` or `z` plane with
 * no picked plane): the band edge is `position - depth`, and the viewer derives a plan's, a section's and an
 * elevation's position alike from a percentage of the model's extent, so the position carries the rounding of that
 * round trip and a slab top or a wall face exactly on the edge would otherwise fall one rounding error outside it. A
 * picked plane keeps its exact depths: its position is the picked face's own offset. A side with no depth stays at
 * none.
 */
export function bandsWithEdgeTolerance(
  config: Pick<SectionConfig, 'plane' | 'projectionDepth' | 'projectionBelowDepth' | 'projectionAboveDepth'>,
): ProjectionBandDepths {
  const slack = config.plane.customPlane ? 0 : bandEdgeTolerance(config.plane.position);
  const widen = (depth: number) => (depth > 0 ? depth + slack : depth);
  return {
    below: widen(config.projectionBelowDepth ?? config.projectionDepth),
    above: widen(config.projectionAboveDepth ?? config.projectionDepth),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// BAND CLASSIFICATION
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Classify a flip-adjusted depth *range* `[dMin, dMax]` into a projection band.
 *
 * - VISIBLE band occupies `[-below, 0)` (below the cut, toward the floor).
 * - OVERHEAD band occupies `(0, +above]` (above the cut, overhead).
 *
 * An element overlapping both (e.g. a wall cut at mid-height) is `'spanning'`
 * and drawn solid — its footprint is real near-floor geometry; the cut line
 * itself is emitted separately by the section cutter.
 */
export function classifyDepthRange(
  dMin: number,
  dMax: number,
  depths: ProjectionBandDepths,
): ProjectionBand {
  // Guard against caller passing them swapped.
  const lo = Math.min(dMin, dMax);
  const hi = Math.max(dMin, dMax);

  const visibleOverlap = lo < 0 && hi >= -depths.below;
  const overheadOverlap = hi > 0 && lo <= depths.above;

  if (visibleOverlap && overheadOverlap) return 'spanning';
  if (visibleOverlap) return 'visible';
  if (overheadOverlap) return 'overhead';
  return 'cull';
}

/**
 * Classify a single world-space line segment by its endpoints' depths.
 * Used by the silhouette/edge fallback where each edge is classified on its
 * own (no extrusion range).
 */
export function classifySegmentBand(
  a: Vec3,
  b: Vec3,
  plane: SectionPlaneConfig,
  depths: ProjectionBandDepths,
): ProjectionBand {
  const da = signedDepth(a, plane);
  const db = signedDepth(b, plane);
  return classifyDepthRange(da, db, depths);
}

/**
 * Map a band to the `DrawingLine.visibility` the renderer keys off:
 * overhead → `'hidden'` (dashed), everything kept → `'visible'` (solid).
 * Returns `null` for `'cull'` so the caller drops the line.
 */
export function bandVisibility(band: ProjectionBand): 'visible' | 'hidden' | null {
  switch (band) {
    case 'overhead':
      return 'hidden';
    case 'visible':
    case 'spanning':
      return 'visible';
    case 'cull':
      return null;
  }
}

/**
 * Convert a winding-robust mesh footprint outline (from the Rust
 * `meshOutline2d` binding) into band-classified construction-projection lines
 * (issue #979). The whole element is classified by its axis extent
 * (`axisMin`/`axisMax`), clamped to `side` when given — below the cut → solid,
 * above → dashed. Contours are
 * already in drawing 2D space, so they're emitted as closed loops verbatim.
 *
 * This is the winding-robust alternative to the normal-based silhouette path:
 * it draws the true projected footprint even when the source mesh is wound
 * inconsistently (common for ifc-lite roofs/stairs/site).
 */
export function outlineToProjectionLines(
  outline: MeshOutline2D,
  meta: { entityId: number; ifcType: string; modelIndex: number },
  plane: SectionPlaneConfig,
  depths: ProjectionBandDepths,
  /**
   * The side of the cut a clipped mesh lies on. Its extent reaches the cut only up to float32
   * rounding, so it is clamped to that side before classifying (#12652).
   */
  side?: 'visible' | 'overhead',
  /**
   * Source mesh used to sample per-segment nearest surface depth along each
   * contour edge (#12702). When omitted, every edge falls back to the
   * element's scalar nearest in-band depth.
   */
  mesh?: MeshData,
): DrawingLine[] {
  // The outline provider itself is cardinal-only: `axisMin`/`axisMax` are
  // coordinates along the cardinal cut axis, and the contours are in cardinal
  // projection space (the Rust `meshOutline2d` binding knows nothing of
  // custom planes). The generator therefore never calls this with a custom
  // plane active - it bypasses the provider for the plane-aware silhouette
  // path (PR #2644 review). Classify against the cardinal plane position; the
  // custom-plane `distance` is only the best-available offset if a direct
  // caller ever passes one despite that.
  const pos = plane.customPlane ? plane.customPlane.distance : plane.position;
  const clamp = (d: number) => (side === 'visible' ? Math.min(d, 0) : side === 'overhead' ? Math.max(d, 0) : d);
  const dMin = clamp(signedAxisDepth(outline.axisMin, pos, plane.flipped));
  const dMax = clamp(signedAxisDepth(outline.axisMax, pos, plane.flipped));
  const visibility = bandVisibility(classifyDepthRange(dMin, dMax, depths));
  if (visibility === null) return [];

  // Fallback view depth (issue #2639): the element's nearest in-band extent,
  // used when no source mesh is supplied or for an uncovered interval. When
  // `mesh` is provided for a visible-band outline, each contour edge samples
  // the element's own nearest kept-half surface along the edge (#12702) so a
  // sloped member (e.g. a roof rafter) carries its true depth instead of its
  // single nearest end.
  const fallbackDepth = Math.max(0, -Math.max(dMin, dMax));
  const quantizeF32 = outline.contours.some((ring) => ring instanceof Float32Array);
  const depthIndex = visibility === 'visible' && mesh
    ? OutlineDepthIndex.build(mesh, {
      project: (x, y, z) => projectPointForPlane({ x, y, z }, plane),
      viewDepth: (x, y, z) => -signedDepth({ x, y, z }, plane),
    }, quantizeF32)
    : null;

  const lines: DrawingLine[] = [];
  for (const ring of outline.contours) {
    const n = Math.floor(ring.length / 2);
    if (n < 3) continue; // a closed ring needs ≥3 vertices (matches the Rust source)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n; // close the loop (last → first)
      const sx = ring[i * 2];
      const sy = ring[i * 2 + 1];
      const ex = ring[j * 2];
      const ey = ring[j * 2 + 1];
      if (Math.abs(sx - ex) < 1e-7 && Math.abs(sy - ey) < 1e-7) continue;

      if (!depthIndex) {
        lines.push({
          line: { start: { x: sx, y: sy }, end: { x: ex, y: ey } },
          category: 'projection',
          visibility,
          entityId: meta.entityId,
          ifcType: meta.ifcType,
          modelIndex: meta.modelIndex,
          depth: fallbackDepth,
          nearestExtent: true,
        });
        continue;
      }

      const spans = depthIndex.sampleSegment(sx, sy, ex, ey, fallbackDepth);
      for (const span of spans) {
        const p0x = span.t0 === 0 ? sx : sx + (ex - sx) * span.t0;
        const p0y = span.t0 === 0 ? sy : sy + (ey - sy) * span.t0;
        const p1x = span.t1 === 1 ? ex : sx + (ex - sx) * span.t1;
        const p1y = span.t1 === 1 ? ey : sy + (ey - sy) * span.t1;
        if (Math.abs(p0x - p1x) < 1e-7 && Math.abs(p0y - p1y) < 1e-7) continue;
        const line: DrawingLine = {
          line: { start: { x: p0x, y: p0y }, end: { x: p1x, y: p1y } },
          category: 'projection',
          visibility,
          entityId: meta.entityId,
          ifcType: meta.ifcType,
          modelIndex: meta.modelIndex,
          depth: span.d0,
          nearestExtent: true,
        };
        if (Math.abs(span.d1 - span.d0) > 1e-7) {
          line.depthEnd = span.d1;
        }
        lines.push(line);
      }
    }
  }
  return lines;
}
