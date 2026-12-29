/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Line Merger - Merges collinear line segments into longer lines
 *
 * Reduces the number of line segments in the output by combining
 * segments that lie on the same line and are connected or overlapping.
 */

import type { Line2D, DrawingLine } from './types.js';
import { EPSILON } from './math.js';
import { groupByLine } from './line-collinear-group.js';

// ═══════════════════════════════════════════════════════════════════════════
// LINE MERGER
// ═══════════════════════════════════════════════════════════════════════════

export interface LineMergerOptions {
  /** Angle tolerance for considering lines collinear (radians) */
  angleTolerance: number;
  /** Perpendicular distance tolerance for considering lines on the same line (metres) */
  distanceTolerance: number;
  /** Gap tolerance for merging non-touching collinear segments */
  gapTolerance: number;
}

const DEFAULT_OPTIONS: LineMergerOptions = {
  angleTolerance: 0.01, // ~0.5 degrees
  distanceTolerance: 1e-6,
  gapTolerance: 0.01,
};

/**
 * Merge collinear line segments within the same entity
 */
export function mergeDrawingLines(
  lines: DrawingLine[],
  options: Partial<LineMergerOptions> = {}
): DrawingLine[] {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  // Group lines by entity and category
  const groups = new Map<string, DrawingLine[]>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const key = `${line.modelIndex}:${line.entityId}:${line.category}:${line.visibility}:${line.openSurfaceCut ?? false}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [line];
      groups.set(key, bucket);
    } else {
      bucket.push(line);
    }
  }

  // Merge within each group
  const result: DrawingLine[] = [];

  for (const groupLines of groups.values()) {
    const merged = mergeLineGroup(groupLines, opts);
    for (let i = 0; i < merged.length; i++) {
      result.push(merged[i]);
    }
  }

  return result;
}

/**
 * Merge lines within a single group (same entity, category, visibility)
 */
function mergeLineGroup(lines: DrawingLine[], opts: LineMergerOptions): DrawingLine[] {
  if (lines.length <= 1) return lines;

  // Extract just the Line2D parts for merging
  const line2Ds: Line2D[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    line2Ds[i] = lines[i].line;
  }
  const mergedSegments = mergeCollinearSegments(line2Ds, opts);

  // Map merged lines back to DrawingLines. The non-depth properties are
  // uniform across the group (the grouping key covers model, entity,
  // category and visibility, and ifcType follows the entity), so any line
  // can donate them. `depth`/`depthEnd` are NOT uniform: since #2639 they
  // carry per-endpoint view depth, so each merged endpoint takes the depth
  // of the exact source endpoint it came from (mergeSegmentsOnLine tracks
  // that provenance) — including a swap when the contributing segment runs
  // against the merged line's direction.
  const template = lines[0];

  const out: DrawingLine[] = new Array(mergedSegments.length);
  for (let i = 0; i < mergedSegments.length; i++) {
    const m = mergedSegments[i];
    const depth = endpointDepth(lines[m.startSource.index], m.startSource.endpoint);
    const depthEnd = endpointDepth(lines[m.endSource.index], m.endSource.endpoint);
    const merged: DrawingLine = { ...template, line: m.line, depth };
    if (depthEnd !== depth) {
      merged.depthEnd = depthEnd;
    } else {
      // "Omitted means constant depth" — don't leak the template's depthEnd.
      delete merged.depthEnd;
    }
    out[i] = merged;
  }
  return out;
}

/** View depth at one endpoint of a DrawingLine (absent depthEnd = constant). */
function endpointDepth(line: DrawingLine, endpoint: 'start' | 'end'): number {
  return endpoint === 'start' ? line.depth : line.depthEnd ?? line.depth;
}

/**
 * Core algorithm: merge collinear Line2D segments
 */
export function mergeCollinearLines(
  lines: Line2D[],
  options: Partial<LineMergerOptions> = {}
): Line2D[] {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  if (lines.length <= 1) return lines;
  return mergeCollinearSegments(lines, opts).map((m) => m.line);
}

/** Which endpoint of which input segment produced a merged endpoint. */
interface EndpointRef {
  /** Index into the input `lines` array */
  index: number;
  /** Which endpoint of that segment */
  endpoint: 'start' | 'end';
}

/** A merged segment plus the provenance of its two endpoints. */
interface MergedSegment {
  line: Line2D;
  startSource: EndpointRef;
  endSource: EndpointRef;
}

/**
 * Merge collinear segments, tracking which source endpoint became each
 * merged endpoint so callers can carry endpoint metadata (view depth) over.
 */
function mergeCollinearSegments(lines: Line2D[], opts: LineMergerOptions): MergedSegment[] {
  const n = lines.length;
  const dirX = new Float64Array(n);
  const dirY = new Float64Array(n);

  // Precompute unit directions once and bucket indices by angle.
  const buckets = new Map<number, number[]>();
  const bucketSize = opts.angleTolerance * 2;

  for (let i = 0; i < n; i++) {
    const line = lines[i];
    const dx = line.end.x - line.start.x;
    const dy = line.end.y - line.start.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    let ux: number;
    let uy: number;
    if (len < EPSILON) {
      ux = 0;
      uy = 0;
    } else {
      ux = dx / len;
      uy = dy / len;
    }
    dirX[i] = ux;
    dirY[i] = uy;

    // Normalize angle to [0, π) since direction is symmetric
    let angle = Math.atan2(uy, ux);
    if (angle < 0) angle += Math.PI;
    if (angle >= Math.PI) angle -= Math.PI;

    const bucketIdx = Math.floor(angle / bucketSize);
    let bucket = buckets.get(bucketIdx);
    if (!bucket) {
      bucket = [i];
      buckets.set(bucketIdx, bucket);
    } else {
      bucket.push(i);
    }
  }

  const result: MergedSegment[] = [];

  // Process each direction bucket
  for (const bucket of buckets.values()) {
    const lineGroups = groupByLine(lines, bucket, dirX, dirY, opts.distanceTolerance);

    for (let g = 0; g < lineGroups.length; g++) {
      const group = lineGroups[g];
      const merged = mergeSegmentsOnLine(lines, group, dirX[group[0]], dirY[group[0]], opts.gapTolerance);
      for (let k = 0; k < merged.length; k++) {
        result.push(merged[k]);
      }
    }
  }

  return result;
}

/**
 * Merge segments (given by index into `lines`) that lie on the same line.
 * Uses 1D projection along the line.
 */
function mergeSegmentsOnLine(
  lines: Line2D[],
  indices: number[],
  dirX: number,
  dirY: number,
  gapTolerance: number
): MergedSegment[] {
  const origin = lines[indices[0]].start;
  const ox = origin.x;
  const oy = origin.y;

  interface Interval {
    t0: number;
    t1: number;
    s0: EndpointRef;
    s1: EndpointRef;
  }

  const count = indices.length;
  const intervals: Interval[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const index = indices[i];
    const line = lines[index];
    const tStart = (line.start.x - ox) * dirX + (line.start.y - oy) * dirY;
    const tEnd = (line.end.x - ox) * dirX + (line.end.y - oy) * dirY;
    if (tStart <= tEnd) {
      intervals[i] = {
        t0: tStart,
        t1: tEnd,
        s0: { index, endpoint: 'start' },
        s1: { index, endpoint: 'end' },
      };
    } else {
      intervals[i] = {
        t0: tEnd,
        t1: tStart,
        s0: { index, endpoint: 'end' },
        s1: { index, endpoint: 'start' },
      };
    }
  }

  intervals.sort((a, b) => a.t0 - b.t0);

  const merged: Interval[] = [];
  let current = intervals[0];

  for (let i = 1; i < count; i++) {
    const next = intervals[i];
    if (next.t0 <= current.t1 + gapTolerance) {
      if (next.t1 > current.t1) {
        current = { t0: current.t0, s0: current.s0, t1: next.t1, s1: next.s1 };
      }
    } else {
      merged.push(current);
      current = next;
    }
  }
  merged.push(current);

  const out: MergedSegment[] = new Array(merged.length);
  for (let i = 0; i < merged.length; i++) {
    const interval = merged[i];
    out[i] = {
      line: {
        start: { x: ox + dirX * interval.t0, y: oy + dirY * interval.t0 },
        end: { x: ox + dirX * interval.t1, y: oy + dirY * interval.t1 },
      },
      startSource: interval.s0,
      endSource: interval.s1,
    };
  }
  return out;
}

export { deduplicateLines, splitLineAtParams } from './line-segment-ops.js';
