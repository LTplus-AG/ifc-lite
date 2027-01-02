/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collinear line grouping helper for {@link mergeCollinearLines} / {@link mergeDrawingLines}.
 *
 * Avoids O(K²) pairwise checks within dense angle buckets (such as horizontal
 * and vertical architectural walls) by projecting segment starts onto the
 * perpendicular of a canonical bucket direction, sorting, and binary-searching
 * the tight tolerance band for each anchor segment.
 */

import type { Line2D } from './types.js';

/** Threshold above which `groupByLine` sorts by perpendicular offset to avoid O(K²). */
const PERP_SORT_THRESHOLD = 16;

/** Scalar zero-allocation equivalent of `linesOnSameLine(a, b, tolerance)`. */
function linesOnSameLineScalar(
  a: Line2D,
  b: Line2D,
  dirAx: number,
  dirAy: number,
  tolerance: number,
): boolean {
  const distStart = Math.abs(dirAx * (b.start.y - a.start.y) - dirAy * (b.start.x - a.start.x));
  if (distStart > tolerance) return false;
  const distEnd = Math.abs(dirAx * (b.end.y - a.start.y) - dirAy * (b.end.x - a.start.x));
  return distEnd <= tolerance;
}

/** Direct pairwise grouping for small buckets or non-finite coordinates. */
function groupByLineLinear(
  lines: Line2D[],
  indices: number[],
  dirX: Float64Array,
  dirY: Float64Array,
  distanceTolerance: number,
): number[][] {
  const k = indices.length;
  const groups: number[][] = [];
  const assigned = new Uint8Array(k);

  for (let i = 0; i < k; i++) {
    if (assigned[i]) continue;
    assigned[i] = 1;
    const aIdx = indices[i];
    const a = lines[aIdx];
    const ax = dirX[aIdx];
    const ay = dirY[aIdx];
    const group: number[] = [aIdx];

    for (let j = i + 1; j < k; j++) {
      if (assigned[j]) continue;
      const bIdx = indices[j];
      if (linesOnSameLineScalar(a, lines[bIdx], ax, ay, distanceTolerance)) {
        group.push(bIdx);
        assigned[j] = 1;
      }
    }

    groups.push(group);
  }

  return groups;
}

/** Binary search: first position `p` in `order` with `perp[order[p]] >= target`. */
function lowerBoundPerp(order: Int32Array, perp: Float64Array, target: number): number {
  let lo = 0;
  let hi = order.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (perp[order[mid]] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Group line indices whose lines lie on the same infinite line, preserving
 * anchor order and per-group index order identically to the pairwise scan.
 */
export function groupByLine(
  lines: Line2D[],
  indices: number[],
  dirX: Float64Array,
  dirY: Float64Array,
  distanceTolerance: number,
): number[][] {
  const k = indices.length;
  if (k <= 1) return k === 0 ? [] : [indices];
  if (k <= PERP_SORT_THRESHOLD) {
    return groupByLineLinear(lines, indices, dirX, dirY, distanceTolerance);
  }

  // Pick canonical unit direction `u` from the first non-degenerate line in the bucket.
  let ux = 0;
  let uy = 0;
  for (let m = 0; m < k; m++) {
    const idx = indices[m];
    if (dirX[idx] !== 0 || dirY[idx] !== 0) {
      ux = dirX[idx];
      uy = dirY[idx];
      break;
    }
  }
  if ((ux === 0 && uy === 0) || !Number.isFinite(ux) || !Number.isFinite(uy)) {
    return groupByLineLinear(lines, indices, dirX, dirY, distanceTolerance);
  }

  const refStart = lines[indices[0]].start;
  const refX = refStart.x;
  const refY = refStart.y;
  if (!Number.isFinite(refX) || !Number.isFinite(refY)) {
    return groupByLineLinear(lines, indices, dirX, dirY, distanceTolerance);
  }

  const perp = new Float64Array(k);
  const err = new Float64Array(k);
  const order = new Int32Array(k);
  let maxDistFromRef = 0;

  for (let m = 0; m < k; m++) {
    order[m] = m;
    const idx = indices[m];
    const s = lines[idx].start;
    const rx = s.x - refX;
    const ry = s.y - refY;
    const dist = Math.hypot(rx, ry);
    if (!Number.isFinite(dist)) {
      return groupByLineLinear(lines, indices, dirX, dirY, distanceTolerance);
    }
    if (dist > maxDistFromRef) maxDistFromRef = dist;
    perp[m] = ux * ry - uy * rx;

    const dx = dirX[idx];
    const dy = dirY[idx];
    if (dx === 0 && dy === 0) {
      err[m] = -1;
    } else {
      const sign = dx * ux + dy * uy >= 0 ? 1 : -1;
      err[m] = Math.hypot(sign * dx - ux, sign * dy - uy);
    }
  }

  order.sort((a, b) => perp[a] - perp[b] || a - b);

  const maxChord = 2 * maxDistFromRef;
  const fpSlack = 1e-11 * (maxDistFromRef + Math.abs(refX) + Math.abs(refY) + 1);
  const assigned = new Uint8Array(k);
  const groups: number[][] = [];
  const matchedPos: number[] = [];

  for (let i = 0; i < k; i++) {
    if (assigned[i]) continue;
    assigned[i] = 1;
    const aIdx = indices[i];
    const a = lines[aIdx];
    const ax = dirX[aIdx];
    const ay = dirY[aIdx];
    const group: number[] = [aIdx];

    if (err[i] < 0) {
      for (let j = i + 1; j < k; j++) {
        if (assigned[j]) continue;
        const bIdx = indices[j];
        if (linesOnSameLineScalar(a, lines[bIdx], ax, ay, distanceTolerance)) {
          group.push(bIdx);
          assigned[j] = 1;
        }
      }
    } else {
      const radius = distanceTolerance + err[i] * maxChord + fpSlack;
      const hiVal = perp[i] + radius;
      let p = lowerBoundPerp(order, perp, perp[i] - radius);
      matchedPos.length = 0;

      for (; p < k && perp[order[p]] <= hiVal; p++) {
        const j = order[p];
        if (j <= i || assigned[j]) continue;
        if (linesOnSameLineScalar(a, lines[indices[j]], ax, ay, distanceTolerance)) {
          matchedPos.push(j);
        }
      }

      if (matchedPos.length > 1) {
        matchedPos.sort((x, y) => x - y);
      }
      for (let m = 0; m < matchedPos.length; m++) {
        const j = matchedPos[m];
        assigned[j] = 1;
        group.push(indices[j]);
      }
    }

    groups.push(group);
  }

  return groups;
}
