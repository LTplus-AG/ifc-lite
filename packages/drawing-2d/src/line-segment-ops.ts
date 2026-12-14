/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Line Segment Operations - Segment deduplication and parameter-based line splitting
 */

import type { Line2D } from './types.js';
import { EPSILON, point2DDistance } from './math.js';

// ═══════════════════════════════════════════════════════════════════════════
// SEGMENT DEDUPLICATION
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Remove duplicate line segments
 */
export function deduplicateLines(
  lines: Line2D[],
  tolerance: number = 0.001
): Line2D[] {
  const result: Line2D[] = [];

  for (const line of lines) {
    let isDuplicate = false;

    for (const existing of result) {
      if (linesEqual(line, existing, tolerance)) {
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

/**
 * Check if two lines are equal (considering both directions)
 */
function linesEqual(a: Line2D, b: Line2D, tolerance: number): boolean {
  // Forward match
  if (
    point2DDistance(a.start, b.start) < tolerance &&
    point2DDistance(a.end, b.end) < tolerance
  ) {
    return true;
  }

  // Reverse match
  if (
    point2DDistance(a.start, b.end) < tolerance &&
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
  const allParams = [0, ...params.filter((t) => t > 0 && t < 1), 1].sort(
    (a, b) => a - b
  );

  // Remove duplicates
  const uniqueParams: number[] = [];
  for (const p of allParams) {
    if (uniqueParams.length === 0 || p - uniqueParams[uniqueParams.length - 1] > EPSILON) {
      uniqueParams.push(p);
    }
  }

  // Create segments
  const segments: Line2D[] = [];
  for (let i = 0; i < uniqueParams.length - 1; i++) {
    const t0 = uniqueParams[i];
    const t1 = uniqueParams[i + 1];

    segments.push({
      start: {
        x: line.start.x + t0 * (line.end.x - line.start.x),
        y: line.start.y + t0 * (line.end.y - line.start.y),
      },
      end: {
        x: line.start.x + t1 * (line.end.x - line.start.x),
        y: line.start.y + t1 * (line.end.y - line.start.y),
      },
    });
  }

  return segments;
}
