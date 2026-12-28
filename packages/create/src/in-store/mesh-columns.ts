/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the level faces of a closed mesh can belong to one body (#15254). A line
 * straight up through a body goes in through a bottom and out through a top, in turn.
 * Where bodies run through each other it goes in twice before it comes out, whether
 * their outlines cross between corners, at a corner or not at all.
 *
 * The faces over a place in plan change only at an edge of one. So it is enough to look
 * beside each piece of an edge between two corners.
 */

import type { Point2 } from './plan-outline.js';
import { MAX_POINTS } from './wall-profile.js';

/** An edge of a level face, with the face on its left; `level` counts the heights from the lowest one. */
export interface LevelSide { from: Point2; to: Point2; level: number; up: boolean }

/** The most level edges read of one wall: the top and the bottom of the longest outline that is read have these. */
export const MAX_LEVEL_SIDES = 2 * MAX_POINTS;
/** More corners than this along the edges of others are not looked at. */
const MAX_STOPS = 2 * MAX_LEVEL_SIDES;
/** The plan is cut into this many strips along x, so that a place meets only the edges of its own one. */
const STRIPS = 256;

/** Above zero where `p` lies to the left of the line from `a` to `b`. */
const turnTo = (a: Point2, b: Point2, x: number, y: number): number => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
/** How far `p` lies to the left of the line from `a` to `b`. */
export const leftOf = (a: Point2, b: Point2, p: Point2): number => turnTo(a, b, p[0], p[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);

const apart = (p: number, q: number, near: number): boolean => (p < -near && q > near) || (q < -near && p > near);

/** For each side how far along it the corners of others lie on it, or null if two sides cross or there are too many. */
function stopsOn(all: readonly LevelSide[], near: number): number[][] | null {
  const boxes = all.map(({ from, to }, i) => ({
    i, long: Math.hypot(to[0] - from[0], to[1] - from[1]), x0: Math.min(from[0], to[0]) - near, x1: Math.max(from[0], to[0]) + near, y0: Math.min(from[1], to[1]) - near, y1: Math.max(from[1], to[1]) + near,
  })).sort((p, q) => p.x0 - q.x0);
  const stops = all.map((): number[] => []);
  let found = 0;
  const stop = (i: number, long: number, p: Point2): void => {
    const { from, to } = all[i];
    const along = ((p[0] - from[0]) * (to[0] - from[0]) + (p[1] - from[1]) * (to[1] - from[1])) / long;
    if (along > near && along < long - near) { stops[i].push(along); found++; }
  };
  // From left to right, so that each side meets only those that begin before it ends.
  for (const [n, p] of boxes.entries()) for (let m = n + 1; m < boxes.length && boxes[m].x0 <= p.x1; m++) {
    const q = boxes[m];
    if (q.y0 > p.y1 || q.y1 < p.y0) continue;
    const { from: a, to: b } = all[p.i], { from: c, to: d } = all[q.i];
    // As `leftOf`, but times the length of the side, which is here at hand.
    const atC = turnTo(a, b, c[0], c[1]), atA = turnTo(c, d, a[0], a[1]), nearP = near * p.long, nearQ = near * q.long;
    if (apart(atC, turnTo(a, b, d[0], d[1]), nearP) && apart(atA, turnTo(c, d, b[0], b[1]), nearQ)) return null;
    // Each corner is the start of a side.
    if (Math.abs(atC) <= nearP) stop(p.i, p.long, c);
    if (Math.abs(atA) <= nearQ) stop(q.i, q.long, a);
    if (found > MAX_STOPS) return null;
  }
  return stops;
}

/** Tells for a place whether the faces over it are a bottom and a top in turn, from below. */
function columnsOf(all: readonly LevelSide[]): (x: number, y: number) => boolean {
  let y0 = Infinity, y1 = -Infinity, levels = 0;
  for (const { from, to, level } of all) {
    y0 = Math.min(y0, from[1], to[1]);
    y1 = Math.max(y1, from[1], to[1]);
    levels = Math.max(levels, level + 1);
  }
  const stripOf = (y: number): number => Math.floor(((y - y0) / (y1 - y0 || 1)) * (STRIPS - 1));
  const strips = Array.from({ length: STRIPS }, (): LevelSide[] => []);
  for (const side of all) {
    const ends = [stripOf(side.from[1]), stripOf(side.to[1])];
    for (let i = Math.min(...ends); i <= Math.max(...ends); i++) strips[i].push(side);
  }
  // In a mesh that is inside out the faces that look down are its tops. By area, as rounding can turn a sliver over.
  const [ox, oy] = all[0].from;
  const outward = all.reduce((sum, { from, to, level, up }) => (level < levels - 1 ? sum
    : sum + (up ? 1 : -1) * ((from[0] - ox) * (to[1] - oy) - (from[1] - oy) * (to[0] - ox))), 0) > 0;
  const cover = new Int32Array(2 * levels);
  return (x, y) => {
    const met = new Set<number>();
    for (const { from, to, level, up } of strips[stripOf(y)] ?? []) {
      if ((from[1] <= y) === (to[1] <= y)) continue;
      const left = turnTo(from, to, x, y), rises = to[1] > y;
      if (rises ? left <= 0 : left >= 0) continue;
      const face = 2 * level + (up === outward ? 1 : 0);
      cover[face] += rises ? 1 : -1;
      met.add(face);
    }
    let last = -1, count = 0, inTurn = true;
    for (const face of [...met].sort((p, q) => p - q)) {
      const times = cover[face];
      cover[face] = 0;
      if (times === 0) continue;
      // A face with an even number is a bottom. No two faces are at one height.
      if (times !== 1 || face % 2 !== count % 2 || Math.floor(face / 2) === last) inTurn = false;
      last = Math.floor(face / 2);
      count++;
    }
    return inTurn && count % 2 === 0;
  };
}

/** Whether these sides, all those of a mesh's level faces, are of one body that nowhere runs through itself. */
export function isOneBody(all: readonly LevelSide[], near: number): boolean {
  const stops = stopsOn(all, near);
  if (!stops) return false;
  const inTurn = columnsOf(all);
  return all.every(({ from: [ax, ay], to: [bx, by] }, i) => {
    const long = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / long, uy = (by - ay) / long;
    const ends = [0, ...stops[i].sort((p, q) => p - q), long];
    return ends.slice(1).every((to, k) => {
      if (to - ends[k] <= 4 * near) return true;
      const x = ax + (ux * (to + ends[k])) / 2, y = ay + (uy * (to + ends[k])) / 2;
      return [2 * near, -2 * near].every((off) => inTurn(x - uy * off, y + ux * off));
    });
  });
}
