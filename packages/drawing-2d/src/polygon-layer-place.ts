/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What lies at one place of a layered cut, and whether two rings are the same, for {@link LayerProof}. */

import type { Point2D } from './types.js';
import { point2DDistance, polygonLocalArea } from './math.js';

/** What {@link look} finds, or a layer. */
export const FITS = -1, WRONG = -2;

/** What lies at one piece of a line, for every layer: lines of the cut, outlines drawn, and how many of these have their fill on the left less those on the right. */
export interface Here { cut: number[]; drawn: number[]; net: number[] }

/** Puts the first `events` of both lists in order of `at`. */
export function inOrder(at: number[], what: number[], events: number): void {
  if (events > 32) {
    const order = Array.from({ length: events }, (_, e): [number, number] => [at[e], what[e]]).sort((a, b) => a[0] - b[0]);
    for (let e = 0; e < events; e++) [at[e], what[e]] = order[e];
    return;
  }
  for (let e = 1; e < events; e++) {
    const place = at[e], it = what[e];
    let k = e;
    for (; k > 0 && at[k - 1] > place; k--) { at[k] = at[k - 1]; what[k] = what[k - 1]; }
    at[k] = place; what[k] = it;
  }
}

/** Whether two rings have the same corners, up to the weld tolerance, whichever they start at and whichever way they run. */
export function same(one: readonly Point2D[], other: readonly Point2D[], tolerance: number): boolean {
  const near = (p: Point2D, q: Point2D): boolean => Math.abs(p.x - q.x) <= tolerance && Math.abs(p.y - q.y) <= tolerance;
  let a = one, b = other;
  if (a.length !== b.length) {
    // Points that close together are one corner.
    const welded = (ring: readonly Point2D[]): Point2D[] => {
      const kept: Point2D[] = [];
      for (const p of ring) if (kept.length === 0 || !near(p, kept[kept.length - 1])) kept.push(p);
      if (kept.length > 1 && near(kept[0], kept[kept.length - 1])) kept.pop();
      return kept;
    };
    a = welded(a); b = welded(b);
  }
  const n = a.length, first = b.findIndex((p) => near(p, a[0]));
  return n === b.length && first >= 0 && (a.every((p, k) => near(b[(first + k) % n], p)) || a.every((p, k) => near(b[(first + n - k) % n], p)));
}

/** Whether a ring runs back along itself, as an end face does that is closed on its own: there is nothing to see then. */
export function flat(ring: readonly Point2D[], tolerance: number): boolean {
  let round = 0;
  ring.forEach((p, k) => { round += point2DDistance(p, ring[k === 0 ? ring.length - 1 : k - 1]); });
  return Math.abs(polygonLocalArea(ring)) <= round / 2 * tolerance;
}

/** In how many layers an outline runs here with its fill on the left, and in how many with its fill on the right. */
export function ways({ drawn, net }: Here): [left: number, right: number] {
  let left = 0, right = 0;
  for (let k = 0; k < drawn.length; k++) {
    if (drawn[k] + net[k] > 0) left++;
    if (drawn[k] > net[k]) right++;
  }
  return [left, right];
}

/** Whether every outline of this layer here has one of another layer that runs the other way. */
export function carried({ drawn, net }: Here, [left, right]: [number, number], k: number): boolean {
  const onLeft = drawn[k] + net[k] > 0, onRight = drawn[k] > net[k];
  return (!onLeft || right > (onRight ? 1 : 0)) && (!onRight || left > (onLeft ? 1 : 0));
}

/** FITS, WRONG, or the layer whose only line has no fill of its own but one of another layer on one side. */
export function look({ cut, drawn, net }: Here): number {
  let lines = 0, sum = 0, own = true, once = true, of = 0, ends = 0;
  for (let k = 0; k < cut.length; k++) {
    lines += cut[k]; sum += net[k];
    if (drawn[k] > cut[k] || ((cut[k] ^ drawn[k]) & 1) !== 0) own = false;
    if (drawn[k] > 1) once = false;
    if (cut[k] > 0) of = k;
    if (net[k] !== 0) ends++;
  }
  if (lines === 0) return sum === 0 && once ? FITS : WRONG;
  if (own) return FITS;
  return lines === 1 && ends === 1 && net[of] === 0 && (sum === 1 || sum === -1) ? of : WRONG;
}

/** The layer that shares a boundary with `layer` where the cut has no line, or -1. */
export function boundary({ cut, net }: Here, layer: number): number {
  let other = -1;
  for (let k = 0; k < cut.length; k++) {
    if (cut[k] > 0) return -1;
    if (k !== layer && net[k] !== 0) other = k;
  }
  return net[layer] === 0 ? -1 : other;
}
