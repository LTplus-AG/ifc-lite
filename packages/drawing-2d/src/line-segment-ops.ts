/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Line Segment Operations - Segment deduplication and parameter-based line splitting
 */

import type { Line2D } from './types.js';
import { EPSILON, point2DDistance } from './math.js';

/** Below this count a direct scan avoids hash-table overhead. */
const DEDUP_GRID_THRESHOLD = 16;
/** Max safe grid cell coordinate before falling back to linear scan. */
const MAX_CELL_COORD = 1e15;

function hashCell(cx: number, cy: number): number {
  return Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663);
}

// ═══════════════════════════════════════════════════════════════════════════
// SEGMENT DEDUPLICATION
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Remove duplicate line segments.
 *
 * Uses a midpoint spatial hash grid with `cellSize = 2 * tolerance`: two
 * segments whose endpoints match within `< tolerance` (in either forward or
 * reversed orientation) necessarily have midpoints within `< tolerance` on
 * both axes, so even with floating-point rounding on midpoint/division their
 * cells differ by at most `±1`. Non-finite or huge-coordinate segments route
 * through a fallback list that is checked alongside the grid.
 */
export function deduplicateLines(
  lines: Line2D[],
  tolerance: number = 0.001
): Line2D[] {
  const n = lines.length;
  if (n <= 1 || !(tolerance > 0)) {
    return lines.slice();
  }

  const cellSize = tolerance * 2;
  if (n < DEDUP_GRID_THRESHOLD || !Number.isFinite(cellSize)) {
    const result: Line2D[] = [];
    for (let i = 0; i < n; i++) {
      const line = lines[i];
      let isDuplicate = false;
      for (let j = 0; j < result.length; j++) {
        if (linesEqual(line, result[j], tolerance)) {
          isDuplicate = true;
          break;
        }
      }
      if (!isDuplicate) {
        result.push(line);
      }
    }
    return result;
  }

  const result: Line2D[] = [];
  const buckets = new Map<number, number[]>();
  const fallbackIndices: number[] = [];

  for (let i = 0; i < n; i++) {
    const line = lines[i];
    // Halve before adding so huge finite coordinates do not overflow to Infinity.
    const mx = line.start.x * 0.5 + line.end.x * 0.5;
    const my = line.start.y * 0.5 + line.end.y * 0.5;
    const gx = mx / cellSize;
    const gy = my / cellSize;

    if (
      !Number.isFinite(gx) ||
      !Number.isFinite(gy) ||
      Math.abs(gx) > MAX_CELL_COORD ||
      Math.abs(gy) > MAX_CELL_COORD
    ) {
      let isDuplicate = false;
      for (let j = 0; j < result.length; j++) {
        if (linesEqual(line, result[j], tolerance)) {
          isDuplicate = true;
          break;
        }
      }
      if (!isDuplicate) {
        fallbackIndices.push(result.length);
        result.push(line);
      }
      continue;
    }

    const cx = Math.floor(gx);
    const cy = Math.floor(gy);
    let isDuplicate = false;

    for (let dx = -1; dx <= 1 && !isDuplicate; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = buckets.get(hashCell(cx + dx, cy + dy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          if (linesEqual(line, result[bucket[k]], tolerance)) {
            isDuplicate = true;
            break;
          }
        }
        if (isDuplicate) break;
      }
    }

    if (!isDuplicate && fallbackIndices.length > 0) {
      for (let f = 0; f < fallbackIndices.length; f++) {
        if (linesEqual(line, result[fallbackIndices[f]], tolerance)) {
          isDuplicate = true;
          break;
        }
      }
    }

    if (!isDuplicate) {
      const idx = result.length;
      result.push(line);
      const key = hashCell(cx, cy);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = [idx];
        buckets.set(key, bucket);
      } else {
        bucket.push(idx);
      }
    }
  }

  return result;
}

/**
 * Check if two lines are equal (considering both directions)
 */
function linesEqual(a: Line2D, b: Line2D, tolerance: number): boolean {
  // Forward match (axis reject avoids sqrt for non-matching pairs)
  if (
    Math.abs(a.start.x - b.start.x) < tolerance &&
    Math.abs(a.start.y - b.start.y) < tolerance &&
    point2DDistance(a.start, b.start) < tolerance &&
    Math.abs(a.end.x - b.end.x) < tolerance &&
    Math.abs(a.end.y - b.end.y) < tolerance &&
    point2DDistance(a.end, b.end) < tolerance
  ) {
    return true;
  }

  // Reverse match
  if (
    Math.abs(a.start.x - b.end.x) < tolerance &&
    Math.abs(a.start.y - b.end.y) < tolerance &&
    point2DDistance(a.start, b.end) < tolerance &&
    Math.abs(a.end.x - b.start.x) < tolerance &&
    Math.abs(a.end.y - b.start.y) < tolerance &&
    point2DDistance(a.end, b.start) < tolerance
  ) {
    return true;
  }

  return false;
}

// ═══════════════════════════════════════════════════════════════════════════
// LINE SPLITTING (for hidden line removal)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Split a line at given parameters
 * @param line The line to split
 * @param params Array of t values (0-1) where to split
 * @returns Array of line segments
 */
export function splitLineAtParams(line: Line2D, params: number[]): Line2D[] {
  // Add endpoints and sort
  const allParams: number[] = [0];
  for (let i = 0; i < params.length; i++) {
    const t = params[i];
    if (t > 0 && t < 1) allParams.push(t);
  }
  allParams.push(1);
  allParams.sort((a, b) => a - b);

  // Remove duplicates
  const uniqueParams: number[] = [];
  for (let i = 0; i < allParams.length; i++) {
    const p = allParams[i];
    if (uniqueParams.length === 0 || p - uniqueParams[uniqueParams.length - 1] > EPSILON) {
      uniqueParams.push(p);
    }
  }

  // Create segments
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const sx = line.start.x;
  const sy = line.start.y;
  const segments: Line2D[] = [];
  for (let i = 0; i < uniqueParams.length - 1; i++) {
    const t0 = uniqueParams[i];
    const t1 = uniqueParams[i + 1];

    segments.push({
      start: { x: sx + t0 * dx, y: sy + t0 * dy },
      end: { x: sx + t1 * dx, y: sy + t1 * dy },
    });
  }

  return segments;
}
