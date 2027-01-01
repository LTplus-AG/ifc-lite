/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Closure of a layered part's open bands along the planes its layers share, for
 * {@link PolygonBuilder}.
 *
 * The cut of one layer is open where it meets the next layer, and its own lines do not say which
 * of its ends belong together. {@link layerClosings} only proposes: one direction for the whole
 * part, ends joined consecutively along each line that runs that way. Whether the result is taken
 * is for `LayerCheck` to say, which looks at the finished fills alone.
 */

import type { CutSegment, Point2D } from './types.js';
import type { PolygonLoop } from './polygon-open-bands.js';
import { point2DDistance, polygonSignedArea } from './math.js';
import type { SegmentChain } from './polygon-loop-assembly.js';

/** Direction bins for the cut's own edges: half a degree each, over half a turn. */
const DIRECTION_BINS = 360;
/** How many directions to propose, those with the most edge length first. A wall has three pairs of faces: a level cut shows two of them, a tilted one all three. */
const DIRECTIONS = 3;

/** Closes one layer's chains into loops, or returns `null` where an end finds no partner. */
export type LayerClosing = (chains: readonly SegmentChain[]) => PolygonLoop[] | null;

/** The ways the layers of a part may close, the likeliest first. */
export function* layerClosings(segments: readonly CutSegment[], tolerance: number): Generator<LayerClosing> {
  for (const L of edgeDirections(segments, tolerance)) yield (layer) => closeLayer(layer, L, tolerance);
}

function closeLayer(chains: readonly SegmentChain[], L: Point2D, tolerance: number): PolygonLoop[] | null {
  const loops: PolygonLoop[] = [], open: Point2D[][] = [];
  for (const { points, closed } of chains) {
    if (closed && points.length >= 3) loops.push({ points, area: polygonSignedArea(points) });
    // Pieces that together stay within the weld tolerance, as a sliver of wall between two touching
    // openings leaves, bound nothing, and their ends would spoil their line.
    else if (points.some((p) => point2DDistance(p, points[0]) >= tolerance)) open.push(points);
  }
  if (open.length === 0) return loops;
  const joined = joinAlong(open, L, tolerance);
  return joined && [...loops, ...joined];
}

/** Join the ends of `chains` that lie on one line parallel to `L`, the first with the second and so on. */
function joinAlong(chains: Point2D[][], L: Point2D, tolerance: number): PolygonLoop[] | null {
  // Two open ends per chain: end = chain * 2 + (0 head, 1 tail).
  const ends = chains.flatMap((chain, i) => [chain[0], chain[chain.length - 1]].map((p, tail) => ({
    end: i * 2 + tail, along: p.x * L.x + p.y * L.y, across: p.y * L.x - p.x * L.y,
  }))).sort((a, b) => a.across - b.across);
  const partner = new Int32Array(ends.length);
  for (let from = 0, to = 1; from < ends.length; from = to++) {
    while (to < ends.length && ends[to].across - ends[to - 1].across < tolerance) to++;
    if ((to - from) % 2 !== 0) return null;
    const line = ends.slice(from, to).sort((a, b) => a.along - b.along);
    for (let k = 0; k < line.length; k += 2) {
      partner[line[k].end] = line[k + 1].end;
      partner[line[k + 1].end] = line[k].end;
    }
  }
  return walk(chains, partner);
}

/** Walk the chains over their joined ends into loops. `null` when one has no area. */
function walk(chains: Point2D[][], partner: Int32Array): PolygonLoop[] | null {
  const loops: PolygonLoop[] = [];
  const used = new Uint8Array(chains.length);
  for (let start = 0; start < chains.length; start++) {
    if (used[start]) continue;
    const points: Point2D[] = [];
    let enter = start * 2;
    do {
      const chain = chains[enter >> 1];
      used[enter >> 1] = 1;
      // Every point stays, however close to the next one: it may be the layer's real corner.
      for (let k = 0; k < chain.length; k++) points.push(chain[(enter & 1) === 0 ? k : chain.length - 1 - k]);
      enter = partner[enter ^ 1];
    } while (enter !== start * 2);
    const area = polygonSignedArea(points);
    if (Math.abs(area) <= 1e-9) return null;
    loops.push({ points, area });
  }
  return loops;
}

/** The directions the cut has most edge length in, longest first. */
function edgeDirections(segments: readonly CutSegment[], tolerance: number): Point2D[] {
  const total = new Float64Array(DIRECTION_BINS), longest = new Float64Array(DIRECTION_BINS);
  const directions: Point2D[] = [];
  const bins: number[] = [];
  for (const { p0_2d: a, p1_2d: b } of segments) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < tolerance) continue;
    const halfTurns = Math.atan(dy / dx) / Math.PI + 0.5; // opposite directions share a bin
    const bin = Math.round(halfTurns * DIRECTION_BINS) % DIRECTION_BINS;
    if (total[bin] === 0) bins.push(bin);
    total[bin] += length;
    if (length > longest[bin]) { longest[bin] = length; directions[bin] = { x: dx / length, y: dy / length }; }
  }
  return bins.sort((a, b) => total[b] - total[a]).slice(0, DIRECTIONS).map((bin) => directions[bin]);
}
