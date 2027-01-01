/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the fills of a layered part fit its cut, looked at place by place, for {@link PolygonBuilder}.
 *
 * Nothing is added up over the part, so an error in one body can't hide one in another. Which way round a
 * face runs is not asked either.
 */

import type { DrawingPolygon, Point2D } from './types.js';
import { polygonLocalArea } from './math.js';

/** Pieces of a line shorter than this many weld tolerances are not looked at: corners may be off by that much. */
const LEAST = 4;

/**
 * One row of the table for every edge: its box, its two ends, its direction, its length, its layer, whether it is a
 * line of the cut, and on which side a fill ends there: 1 left, -1 right, 0 none. Most edges are both.
 */
const MIN_X = 0, MAX_X = 1, MIN_Y = 2, MAX_Y = 3, X = 4, Y = 5, END_X = 6, END_Y = 7, UX = 8, UY = 9, LENGTH = 10, LAYER = 11, CUT = 12, SIDE = 13, ROW = 14;

/**
 * Walks along every line of the cut and every outline of a fill. At each piece of it:
 * - where the cut has a line, a fill of that line's layer has to end, and no other fill may. With several
 *   lines, as where two bodies touch, that goes for each;
 * - where it has none, one layer has to end and another one begin. Air there would need a line.
 *
 * `lines`: every layer's cut lines, joined end to end. `fills`: every layer's fills.
 */
export function fillsFitCut(lines: readonly (readonly (readonly Point2D[])[])[], fills: readonly (readonly DrawingPolygon[])[], tolerance: number): boolean {
  let most = 0;
  for (const chains of lines) for (const chain of chains) most += chain.length;
  for (const polygons of fills) for (const { polygon } of polygons) most = polygon.holes.reduce((sum, hole) => sum + hole.length, most + polygon.outer.length);
  const table = new Float64Array(most * ROW), o = lines[0][0][0];
  let size = 0;
  const add = (ax: number, ay: number, bx: number, by: number, layer: number, side: number): void => {
    const dx = bx - ax, dy = by - ay, length = Math.sqrt(dx * dx + dy * dy);
    if (length < tolerance) return;
    table[size + MIN_X] = ax < bx ? ax : bx; table[size + MAX_X] = ax < bx ? bx : ax;
    table[size + MIN_Y] = ay < by ? ay : by; table[size + MAX_Y] = ay < by ? by : ay;
    table[size + X] = ax; table[size + Y] = ay; table[size + END_X] = bx; table[size + END_Y] = by; table[size + UX] = dx / length; table[size + UY] = dy / length;
    table[size + LENGTH] = length; table[size + LAYER] = layer; table[size + CUT] = side === 0 ? 1 : 0; table[size + SIDE] = side;
    size += ROW;
  };
  // An outline mostly runs along its layer's own lines, one after the other: then that row stands for both.
  const outline = (ring: readonly Point2D[], layer: number, side: number, first: number, end: number): void => {
    let next = first, step = ROW, ax = ring[ring.length - 1].x - o.x, ay = ring[ring.length - 1].y - o.y;
    for (const p of ring) {
      const bx = p.x - o.x, by = p.y - o.y;
      let row = next;
      if (row < first || row >= end || !spans(table, row, ax, ay, bx, by)) for (row = first; row < end && !spans(table, row, ax, ay, bx, by);) row += ROW;
      if (row < end) {
        const forward = table[row + X] === ax && table[row + Y] === ay;
        table[row + SIDE] = forward ? side : -side;
        step = forward ? ROW : -ROW;
        next = row + step;
      } else add(ax, ay, bx, by, layer, side);
      ax = bx; ay = by;
    }
  };
  const ends = lines.map((chains, layer) => {
    for (const chain of chains) for (let k = 1; k < chain.length; k++) add(chain[k - 1].x - o.x, chain[k - 1].y - o.y, chain[k].x - o.x, chain[k].y - o.y, layer, 0);
    return size;
  });
  fills.forEach((polygons, layer) => {
    for (const { polygon } of polygons) {
      outline(polygon.outer, layer, polygonLocalArea(polygon.outer) > 0 ? 1 : -1, ends[layer - 1] ?? 0, ends[layer]);
      for (const hole of polygon.holes) outline(hole, layer, polygonLocalArea(hole) > 0 ? -1 : 1, ends[layer - 1] ?? 0, ends[layer]);
    }
  });
  return allFit(table, size, lines.length, tolerance);
}

/** Whether a row is a line of the cut between these two points, either way round, that no outline has been found for yet. */
function spans(table: Float64Array, row: number, ax: number, ay: number, bx: number, by: number): boolean {
  const x = table[row + X], y = table[row + Y], endX = table[row + END_X], endY = table[row + END_Y];
  return table[row + SIDE] === 0 && ((x === ax && y === ay && endX === bx && endY === by) || (x === bx && y === by && endX === ax && endY === ay));
}

function allFit(table: Float64Array, size: number, layers: number, tolerance: number): boolean {
  const apart = tolerance * 2, least = tolerance * LEAST;
  const here: Here = { cut: new Array(layers).fill(0), drawn: new Array(layers).fill(0), net: new Array(layers).fill(0) };
  const at: number[] = [], what: number[] = [], within: number[] = [], seen = new Uint8Array(size / ROW);
  for (let i = 0; i < size; i += ROW) {
    const l = table[i + LENGTH];
    // Where nothing else lies along a line with its own fill, that fits. Anything else there is looked at itself.
    if (l <= least || seen[i / ROW] !== 0 || (table[i + CUT] !== 0 && table[i + SIDE] !== 0)) continue;
    const ax = table[i + X], ay = table[i + Y], ux = table[i + UX], uy = table[i + UY], own = table[i + LAYER];
    const left = table[i + MIN_X] - apart, right = table[i + MAX_X] + apart, low = table[i + MIN_Y] - apart, high = table[i + MAX_Y] + apart;
    // Where an edge begins or ends along this one, in order. `what`: its row, times four, +2 when it runs the other way, +1 when it ends.
    let events = 0, inside = 0;
    for (let j = 0; j < size; j += ROW) {
      if (table[j + MIN_X] > right || table[j + MAX_X] < left || table[j + MIN_Y] > high || table[j + MAX_Y] < low) continue;
      const m = table[j + LENGTH], dx = table[j + X] - ax, dy = table[j + Y] - ay, vx = table[j + UX], vy = table[j + UY];
      const turn = ux * vy - uy * vx;
      const start = ux * dy - uy * dx, rise = turn * m, ownStart = vy * dx - vx * dy, ownRise = -turn * l;
      // A boundary of two layers runs through no other line.
      if (crosses(start, rise, apart) && crosses(ownStart, ownRise, apart)) return false;
      // Both ends of the shorter one have to lie on the line of the longer one.
      if (l >= m ? offLine(start, rise, apart) : offLine(ownStart, ownRise, apart)) continue;
      const p = dx * ux + dy * uy, along = (ux * vx + uy * vy) * m, q = p + along;
      const from = Math.max(0, p < q ? p : q), to = Math.min(l, p < q ? q : p);
      if (to <= from) continue;
      if (to - from >= m - least) within[inside++] = j / ROW;
      for (let end = 0; end < 2; end++) {
        const place = end ? to : from;
        let k = events++;
        for (; k > 0 && at[k - 1] > place; k--) { at[k] = at[k - 1]; what[k] = what[k - 1]; }
        at[k] = place; what[k] = j * 4 + (along > 0 ? 0 : 2) + end;
      }
    }
    // At the back of a niche as deep as a layer the cut gives the line to that layer, though the next one begins there.
    // Then the next one's edge goes straight on, before it or after it, as the boundary of those two.
    let before = -1, waiting = -1, niche = false;
    for (let e = 0; e < events; e++) {
      const j = what[e] >> 2, layer = table[j + LAYER], side = table[j + SIDE], one = what[e] & 1 ? -1 : 1;
      here.cut[layer] += one * table[j + CUT];
      if (side !== 0) { here.drawn[layer] += one; here.net[layer] += what[e] & 2 ? -one * side : one * side; }
      if (e + 1 === events || at[e + 1] - at[e] <= least) continue;
      const found = look(here);
      if (found === WRONG) return false;
      if (found === FITS) {
        before = boundary(here, own);
        if (waiting >= 0 && waiting !== before) return false;
        waiting = -1;
      } else {
        niche = true;
        // Every edge there sees this, only the next layer's own can tell.
        if (table[i + SIDE] === 0 || here.net[own] === 0 || before === found) continue;
        if (waiting >= 0 && waiting !== found) return false;
        waiting = found;
      }
    }
    if (waiting >= 0) return false;
    // What lies here with its whole length has been looked at too.
    if (!niche) for (let k = 0; k < inside; k++) seen[within[k]] = 1;
  }
  return true;
}

function crosses(start: number, rise: number, apart: number): boolean {
  return (start > apart && start + rise < -apart) || (start < -apart && start + rise > apart);
}

function offLine(start: number, rise: number, apart: number): boolean {
  return start > apart || start < -apart || start + rise > apart || start + rise < -apart;
}

/** What lies at one piece of a line, for every layer: lines of the cut, outlines drawn, and how many of these have their fill on the left less those on the right. */
interface Here { cut: number[]; drawn: number[]; net: number[] }

const FITS = -1, WRONG = -2;

/** FITS, WRONG, or the layer whose only line has no fill of its own but one of another layer on one side. */
function look({ cut, drawn, net }: Here): number {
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
function boundary({ cut, net }: Here, layer: number): number {
  let other = -1;
  for (let k = 0; k < cut.length; k++) {
    if (cut[k] > 0) return -1;
    if (k !== layer && net[k] !== 0) other = k;
  }
  return net[layer] === 0 ? -1 : other;
}
