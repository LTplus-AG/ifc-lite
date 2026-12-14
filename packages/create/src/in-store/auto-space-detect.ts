/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detect enclosed regions from a set of 2D wall axis segments.
 *
 * Pipeline:
 *   1. Snap close vertices within `snapTolerance` (collapses tiny gaps
 *      between wall ends that should meet at a corner).
 *   2. Resolve pairwise segment intersections — each crossing splits
 *      both segments into shorter pieces meeting at the new vertex.
 *   3. Build a half-edge graph (DCEL): every undirected segment
 *      becomes two opposing directed half-edges; per vertex, the
 *      half-edges leaving it are ordered by polar angle so we can
 *      find the next CCW-around-a-face neighbour in O(1).
 *   4. Walk minimum cycles by always taking the leftmost turn. Each
 *      half-edge belongs to exactly one face cycle.
 *   5. Drop the outer (unbounded) face — the one with the most-
 *      negative signed area.
 *   6. Filter the remaining faces by `minArea`.
 *
 * Pure: no IFC dependencies. Output is a list of CCW polygons
 * (`outline`) plus the signed area of each. Callers feed these into
 * the per-storey IfcSpace builder.
 */

import {
  AUTO_SPACE_EPS,
  closestPointOnSegment,
  segmentIntersectionParam,
  snapCornersToIntersections,
  type Segment,
  type Vec2,
} from './auto-space-geometry.js';
import {
  extractEnclosedFaces,
  type DetectedSpace,
  type DetectStats,
  type Vertex,
} from './auto-space-faces.js';

export type { Vec2, Segment } from './auto-space-geometry.js';
export type { DetectedSpace, DetectStats } from './auto-space-faces.js';

export interface DetectOptions {
  /** Distance below which two endpoints are merged. Default 0.05 m. */
  snapTolerance?: number;
  /** Faces below this area are dropped. Default 0.5 m². */
  minArea?: number;
  /**
   * When true, the detector emits `console.debug` messages tracing the
   * pipeline (vertex/edge counts, face areas, drop reasons). Surfaces
   * the data needed to diagnose "no enclosed regions detected" without
   * touching the algorithm.
   */
  debug?: boolean;
}

const DEFAULT_SNAP = 0.05;
const DEFAULT_MIN_AREA = 0.5;

export function detectEnclosedAreas(
  segments: Segment[],
  options: DetectOptions = {},
): DetectedSpace[] {
  return detectEnclosedAreasWithStats(segments, options).spaces;
}

/**
 * Same pipeline as `detectEnclosedAreas`, but returns the per-stage
 * counts alongside the spaces so callers can surface diagnostic
 * information (used by the orchestrator + viewer Room tool).
 */
export function detectEnclosedAreasWithStats(
  segments: Segment[],
  options: DetectOptions = {},
): { spaces: DetectedSpace[]; stats: DetectStats } {
  const snap = options.snapTolerance ?? DEFAULT_SNAP;
  const minArea = options.minArea ?? DEFAULT_MIN_AREA;
  const debug = !!options.debug;
  const log = debug ? (...args: unknown[]) => console.debug('[auto-space-detect]', ...args) : () => {};
  const stats: DetectStats = {
    inputSegments: segments.length,
    vertices: 0,
    segmentsAfterSplit: 0,
    edges: 0,
    faces: 0,
    outerFacesDropped: 0,
    belowMinAreaDropped: 0,
    largestArea: 0,
  };
  log(`input: ${segments.length} segments, snapTolerance=${snap}, minArea=${minArea}`);
  if (segments.length < 3) {
    log('input below 3 segments — no faces possible');
    return { spaces: [], stats };
  }

  // ── 0. Corner cleanup (mirrors the Rust SpacePlate arrangement) ──
  // Real wall centrelines miss each corner by ~half a wall thickness (one
  // overshoots, the neighbour undershoots), so a plain endpoint snap closes
  // them at a skewed point → trapezoids. Pull each wall-end onto the true
  // line-intersection with the nearest crossing wall so orthogonal walls form
  // clean rectangles. T-junctions fall out for free.
  segments = snapCornersToIntersections(segments, snap);

  // ── 1. Snap endpoints ──
  // Spatial hash keyed on a snap-sized grid so endpoint resolution stays
  // O(1) average instead of O(N) linear scans. We probe the cell + its 8
  // neighbours so a query point near a cell boundary still finds matches
  // on the other side.
  const vertices: Vertex[] = [];
  const cellSize = Math.max(snap, AUTO_SPACE_EPS);
  const grid = new Map<string, number[]>();
  const cellKey = (cx: number, cy: number): string => `${cx},${cy}`;
  const lookup = (pt: Vec2): number => {
    const snapSq2 = snap * snap;
    const cx = Math.floor(pt[0] / cellSize);
    const cy = Math.floor(pt[1] / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const id of bucket) {
          const ddx = vertices[id].pt[0] - pt[0];
          const ddy = vertices[id].pt[1] - pt[1];
          if (ddx * ddx + ddy * ddy <= snapSq2) return id;
        }
      }
    }
    const id = vertices.length;
    vertices.push({ id, pt: [pt[0], pt[1]] });
    const key = cellKey(cx, cy);
    const bucket = grid.get(key);
    if (bucket) bucket.push(id);
    else grid.set(key, [id]);
    return id;
  };

  // Initial vertex set: every endpoint, snapped.
  const indexedSegs: Array<[number, number]> = [];
  for (const seg of segments) {
    const ai = lookup(seg.a);
    const bi = lookup(seg.b);
    if (ai === bi) continue; // zero-length, post-snap
    indexedSegs.push([ai, bi]);
  }
  log(`after snap: ${vertices.length} vertices, ${indexedSegs.length} segments`);

  // ── 1b. Snap dangling endpoints onto nearby edge interiors ──
  // Walls extracted from real IFC files often DON'T share corner
  // vertices: each wall's axis runs centreline-to-centreline, but
  // adjacent perpendicular walls have axes ending at the inside
  // face of the partner wall — so the endpoints land on each
  // other's interior, not at the same point. A pure endpoint snap
  // misses this; we project each unique endpoint onto every nearby
  // segment and, when within snap tolerance, mark the projection
  // as the canonical vertex (and queue the host segment to be
  // split there).
  const splitSegs: Array<[number, number]> = [];
  for (let i = 0; i < indexedSegs.length; i++) {
    splitSegs.push([...indexedSegs[i]]);
  }
  const snapSq = snap * snap;
  let tjunctionPasses = 0;
  let tjunctionsApplied = false;
  do {
    tjunctionsApplied = false;
    tjunctionPasses++;
    // Snapshot endpoints we need to test — segs grow during the loop,
    // but the new pieces share endpoints with the originals so we
    // don't have to re-scan them.
    const endpointIds = new Set<number>();
    for (const [a, b] of splitSegs) { endpointIds.add(a); endpointIds.add(b); }
    for (const vid of endpointIds) {
      const p = vertices[vid].pt;
      for (let s = 0; s < splitSegs.length; s++) {
        const [a, b] = splitSegs[s];
        if (a === vid || b === vid) continue;
        const proj = closestPointOnSegment(p, vertices[a].pt, vertices[b].pt);
        if (!proj) continue;
        const dx = proj.point[0] - p[0];
        const dy = proj.point[1] - p[1];
        if (dx * dx + dy * dy > snapSq) continue;
        // Strictly interior — skip projections that land on the
        // segment endpoints (those are handled by the regular vertex
        // snap and would degenerate the split).
        if (proj.t < 1e-6 || proj.t > 1 - 1e-6) continue;
        // Insert the dangling endpoint as the split vertex (its
        // coords are already in `vertices[vid]`); split the host edge.
        splitSegs[s] = [a, vid];
        splitSegs.push([vid, b]);
        tjunctionsApplied = true;
        break;
      }
      if (tjunctionsApplied) break;
    }
  } while (tjunctionsApplied && tjunctionPasses < Math.max(50, indexedSegs.length * 5));
  log(`T-junction snap: ${tjunctionPasses} pass(es)`);

  // Collect every interior crossing in a single O(N²) pass, recording
  // the parametric position along each host segment, then split each
  // segment at all of its collected crossings in one go. Splits don't
  // alter geometry — they only subdivide — so further passes are
  // unnecessary. Replaces the previous "split one pair, restart the
  // whole scan" loop, which was O(N³) on dense wall sets.
  //
  // For each original segment we keep a sorted list of (t, vertexId).
  // Endpoints (t=0 and t=1) are the existing endpoint vertex ids.
  const seedSegs = splitSegs.slice();
  const segSplits: Array<Array<{ t: number; v: number }>> = seedSegs.map(([a, b]) => [
    { t: 0, v: a },
    { t: 1, v: b },
  ]);

  // Optional bbox-based pruning: skip pair checks whose AABBs miss.
  // Keep simple — cost is dominated by segmentIntersection which already
  // returns null for non-crossings; the bbox pre-check is just to avoid
  // the math in the easy 90% case.
  const segBBoxes = seedSegs.map(([a, b]) => {
    const ax = vertices[a].pt[0], ay = vertices[a].pt[1];
    const bx = vertices[b].pt[0], by = vertices[b].pt[1];
    return {
      minX: Math.min(ax, bx),
      maxX: Math.max(ax, bx),
      minY: Math.min(ay, by),
      maxY: Math.max(ay, by),
    };
  });

  for (let i = 0; i < seedSegs.length; i++) {
    const [ai, bi] = seedSegs[i];
    const bi_box = segBBoxes[i];
    for (let j = i + 1; j < seedSegs.length; j++) {
      const [aj, bj] = seedSegs[j];
      if (ai === aj || ai === bj || bi === aj || bi === bj) continue;
      const bj_box = segBBoxes[j];
      if (
        bi_box.maxX < bj_box.minX || bj_box.maxX < bi_box.minX ||
        bi_box.maxY < bj_box.minY || bj_box.maxY < bi_box.minY
      ) continue;

      const ip = segmentIntersectionParam(
        vertices[ai].pt, vertices[bi].pt,
        vertices[aj].pt, vertices[bj].pt,
      );
      if (!ip) continue;
      const newIdx = lookup(ip.point);
      const isI_endpoint = newIdx === ai || newIdx === bi;
      const isJ_endpoint = newIdx === aj || newIdx === bj;
      if (!isI_endpoint) segSplits[i].push({ t: ip.t, v: newIdx });
      if (!isJ_endpoint) segSplits[j].push({ t: ip.u, v: newIdx });
    }
  }

  splitSegs.length = 0;
  for (const splits of segSplits) {
    if (splits.length <= 2) {
      // No interior crossings — keep the segment as-is.
      splitSegs.push([splits[0].v, splits[1].v]);
      continue;
    }
    splits.sort((a, b) => a.t - b.t);
    for (let k = 0; k < splits.length - 1; k++) {
      const a = splits[k].v;
      const b = splits[k + 1].v;
      if (a !== b) splitSegs.push([a, b]);
    }
  }

  // Deduplicate (a, b) and (b, a) pairs.
  const undirected = new Set<string>();
  const finalSegs: Array<[number, number]> = [];
  for (const [a, b] of splitSegs) {
    if (a === b) continue;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (undirected.has(key)) continue;
    undirected.add(key);
    finalSegs.push([a, b]);
  }
  stats.vertices = vertices.length;
  stats.segmentsAfterSplit = finalSegs.length;
  log(`after intersect-split: ${finalSegs.length} unique edges`);

  if (finalSegs.length < 3) {
    log('after split: fewer than 3 edges — no faces possible');
    return { spaces: [], stats };
  }

  return { spaces: extractEnclosedFaces(vertices, finalSegs, minArea, stats, log), stats };
}
