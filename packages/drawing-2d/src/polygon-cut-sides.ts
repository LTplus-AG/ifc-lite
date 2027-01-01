/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the cut lines of a part agree on which side of them it is, for `LayerCheck`. A face wound
 * the wrong way round or a mirrored piece makes the area they enclose a wrong number, and a wrong
 * way of closing the layers can match exactly that one.
 */

import type { CutSegment } from './types.js';

/**
 * A cut line as `SectionCutter` makes it, with a word for the polygon builder that is not part of the
 * package's types. `reversed`: whether `p0`-`p1` runs the other way than the source triangle's winding asks
 * for. Taken the right way round, the cut lines of a closed body all have its inside on the same side, so
 * their signed areas add up to its area. Absent when the source does not say (the GPU cutter, a hand-built segment).
 */
export interface SidedCutSegment extends CutSegment {
  reversed?: boolean;
}

/** Steps left for one cut, shared by everything that checks it. */
export interface Work { left: number }

/** Nearly every direction a building has is a turn away from this one, so few points share a place along it. */
const SWEEP = { x: 0.8137, y: 0.5813 };

/**
 * How far the signed area summed over the lines, seen from the first one's `p0_2d`, can be off because ends within
 * `tolerance` don't meet exactly. 0 for closed outlines; a line too short to have a side counts when it is turned round.
 * `null` when the lines don't agree: at every point as many must arrive as leave, and the free side of a line is never
 * the inside of a piece that runs the other way round. `null` too when `work` runs out.
 */
export function looseArea(segments: readonly SidedCutSegment[], tolerance: number, work: Work): number | null {
  const n = segments.length, o = segments[0].p0_2d;
  // Line i runs from point 2i to point 2i + 1, the part on its left (or all of them: on its right).
  const x = new Float64Array(n * 2), y = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const { p0_2d, p1_2d, reversed } = segments[i];
    const from = reversed ? p1_2d : p0_2d, to = reversed ? p0_2d : p1_2d;
    x[i * 2] = from.x - o.x; y[i * 2] = from.y - o.y;
    x[i * 2 + 1] = to.x - o.x; y[i * 2 + 1] = to.y - o.y;
  }
  const at = weld(x, y, tolerance, work);
  if (!at) return null;

  const leaving = new Int32Array(n * 2), balance = new Int32Array(n * 2), into = new Int32Array(n * 2);
  // What arrives at a point less what leaves it, of all lines.
  const restX = new Float64Array(n * 2), restY = new Float64Array(n * 2);
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const a = at[i * 2], b = at[i * 2 + 1];
    restX[a] -= x[i * 2]; restY[a] -= y[i * 2];
    restX[b] += x[i * 2 + 1]; restY[b] += y[i * 2 + 1];
    if (a === b) continue;
    leaving[a]++; balance[a]++; balance[b]--;
    into[b] = i;
    twice += x[a] * y[b] - y[a] * x[b];
  }
  if (twice === 0) return null;
  for (let i = 0; i < balance.length; i++) if (balance[i] !== 0) return null;

  // One line tells for a whole stretch of the outline: a plain ring, or from one point where rings meet to the next.
  const side = Math.sign(twice), least = tolerance * 4, length = new Float64Array(n);
  const stretch = counting(n), longest = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = at[i * 2], b = at[i * 2 + 1];
    length[i] = Math.sqrt((x[b] - x[a]) ** 2 + (y[b] - y[a]) ** 2);
    if (a !== b && leaving[a] === 1) stretch[root(stretch, i)] = root(stretch, into[a]);
  }
  for (let i = 0; i < n; i++) {
    const own = root(stretch, i);
    if (length[i] > (longest[own] < 0 ? least : length[longest[own]])) longest[own] = i;
  }
  for (const i of longest) {
    if (i < 0) continue;
    const a = at[i * 2], b = at[i * 2 + 1];
    if ((work.left -= n) < 0) return null;
    const off = side * tolerance / length[i];
    if (side * winding(x, y, at, (x[a] + x[b]) / 2 + (y[b] - y[a]) * off, (y[a] + y[b]) / 2 - (x[b] - x[a]) * off) < 0) return null;
  }
  let loose = 0;
  for (let i = 0; i < n * 2; i++) loose += Math.abs(restX[i] * y[i] - restY[i] * x[i]);
  return loose / 2;
}

/** How often the lines run round a point, counted to the left. */
function winding(x: Float64Array, y: Float64Array, at: Int32Array, px: number, py: number): number {
  let count = 0;
  for (let i = 0; i < at.length; i += 2) {
    const a = at[i], b = at[i + 1];
    if ((y[a] <= py) === (y[b] <= py)) continue;
    const left = (x[b] - x[a]) * (py - y[a]) - (px - x[a]) * (y[b] - y[a]);
    if (y[a] <= py ? left > 0 : left < 0) count += y[a] <= py ? 1 : -1;
  }
  return count;
}

/** For each point the one that stands for all within `tolerance` of each other, or `null` when `work` runs out. */
function weld(x: Float64Array, y: Float64Array, tolerance: number, work: Work): Int32Array | null {
  // The points in order along the sweep, to a sixteenth of the tolerance: each key carries its point, so plain numbers are sorted.
  const n = x.length, step = tolerance / 16, along = new Float64Array(n), keys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    along[i] = x[i] * SWEEP.x + y[i] * SWEEP.y;
    keys[i] = Math.round(along[i] / step) * n + i;
  }
  keys.sort();
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = keys[i] - Math.floor(keys[i] / n) * n;
  const at = counting(n), reach = tolerance * tolerance;
  work.left -= n;
  for (let i = 0; i < n; i++) {
    const p = order[i], most = along[p] + tolerance + step;
    for (let k = i + 1; k < n; k++) {
      if (--work.left < 0) return null;
      const q = order[k];
      if (along[q] > most) break;
      if ((x[q] - x[p]) ** 2 + (y[q] - y[p]) ** 2 < reach) at[root(at, q)] = root(at, p);
    }
  }
  for (let i = 0; i < n; i++) at[i] = root(at, i);
  return at;
}

/** 0, 1, 2 … */
function counting(n: number): Int32Array {
  const numbers = new Int32Array(n);
  for (let i = 0; i < n; i++) numbers[i] = i;
  return numbers;
}

function root(parent: Int32Array, i: number): number {
  while (parent[i] !== i) i = parent[i] = parent[parent[i]];
  return i;
}
