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
import type { PolygonLoop } from './polygon-open-bands.js';
import { polygonLocalArea } from './math.js';
import { pointInPolygon } from './polygon-loop-assembly.js';

/** Pieces of a line shorter than this many weld tolerances are not looked at: corners may be off by that much. */
const LEAST = 4;
/** How often an edge may be looked at for one cut, in all its tries. To sort one counts as many. A cut that needs more stays as its layers close alone. */
const MOST_WORK = 4e6;

/**
 * One row of the table for every edge: its box, its two ends, its direction, its length, its layer, whether it is a
 * line of the cut, and on which side a fill ends there: 1 left, -1 right, 0 none. Most edges are both.
 */
const MIN_X = 0, MAX_X = 1, MIN_Y = 2, MAX_Y = 3, X = 4, Y = 5, END_X = 6, END_Y = 7, UX = 8, UY = 9, LENGTH = 10, LAYER = 11, CUT = 12, SIDE = 13, ROW = 14;
/** An edge that only meets the one looked at, in one place. */
const MEETS = -1;
/** What {@link look} finds, or a layer. */
const FITS = -1, WRONG = -2;

/** What lies at one piece of a line, for every layer: lines of the cut, outlines drawn, and how many of these have their fill on the left less those on the right. */
interface Here { cut: number[]; drawn: number[]; net: number[] }

/** minX, maxX, minY, maxY */
type Box = [number, number, number, number];

/** One cut of a part. `lines`: every layer's cut lines, joined end to end. */
export class LayerProof {
  private table: Float64Array;
  private size = 0;
  /** Where the rows of each layer's lines begin, and where the last ones end. */
  private readonly lines: number[] = [0];
  /** The same for its outlines that are no lines. They come after all lines. */
  private readonly rest: number[] = [];
  private readonly o: Point2D;
  private work = MOST_WORK;
  /** The fills that each layer closes alone. */
  private alone: readonly (readonly DrawingPolygon[])[] = [];

  constructor(lines: readonly (readonly (readonly Point2D[])[])[], private readonly tolerance: number) {
    let most = 0;
    for (const chains of lines) for (const chain of chains) most += chain.length;
    this.table = new Float64Array(most * 2 * ROW);
    this.o = lines[0][0][0];
    lines.forEach((chains, layer) => {
      for (const chain of chains) for (let k = 1; k < chain.length; k++) this.add(chain[k - 1].x - this.o.x, chain[k - 1].y - this.o.y, chain[k].x - this.o.x, chain[k].y - this.o.y, layer, 0);
      this.lines.push(this.size);
    });
  }

  /** Whether too much had to be looked at. Then nothing fits any more. */
  get exhausted(): boolean {
    return this.work < 0;
  }

  /**
   * Walks along every line of the cut and every outline of a fill. At each piece of it:
   * - where the cut has a line, a fill of that line's layer has to end, and no other fill may. With several
   *   lines, as where two bodies touch, that goes for each;
   * - where it has none, one layer has to end and another one begin. Air there would need a line.
   *
   * Every layer also has to cover each place once or not at all, for itself. An
   * outline that crosses itself covers a place once less than none, and there its left can't be told from its right.
   *
   * `fills`: every layer's fills. `alone`: those it closes alone.
   */
  fits(fills: readonly (readonly DrawingPolygon[])[], alone: readonly (readonly DrawingPolygon[])[]): boolean {
    this.alone = alone;
    this.draw(fills);
    return this.linesCoveredOnce() && this.allFit(true) && !this.exhausted;
  }

  /**
   * Whether the fills that each layer closes alone may stay. They may unless they are wrong for certain: where an
   * edge that closes one of them has neither a line of the cut, of whatever layer, nor the closing edge of another
   * layer that runs the other way. Bodies closed by their own lines play no part in this.
   */
  mayStay(fills: readonly (readonly DrawingPolygon[])[]): boolean {
    this.draw(fills);
    return this.allFit(false) && !this.exhausted;
  }

  /**
   * The fills to draw: `joined` only for those bodies of which `alone` has an edge that is wrong. The others stay, whatever
   * else is in the part. Bodies are told apart by their boxes.
   */
  mend(alone: readonly (readonly DrawingPolygon[])[], joined: readonly (readonly DrawingPolygon[])[]): DrawingPolygon[] {
    const bodies: { box: Box; fills: DrawingPolygon[] }[] = [];
    for (const layers of [alone, joined]) for (const layer of layers) for (const fill of layer) {
      const box: Box = [Infinity, -Infinity, Infinity, -Infinity], fills = [fill];
      for (const { x, y } of fill.polygon.outer) grow(box, x, x, y, y);
      for (let k = 0; k < bodies.length; k++) {
        if (--this.work < 0) return alone.flat();
        const other = bodies[k];
        if (!touch(other.box, box, this.tolerance)) continue;
        grow(box, ...other.box);
        fills.push(...other.fills);
        bodies.splice(k, 1);
        k = -1; // the box is larger now
      }
      bodies.push({ box, fills });
    }
    if (bodies.length === 1) return joined.flat();
    const places: Point2D[] = [];
    this.draw(alone);
    this.allFit(false, places);
    if (this.exhausted) return alone.flat();
    const wrong = new Set(bodies.filter(({ box }) => places.some(({ x, y }) => touch(box, [x, x, y, y], this.tolerance))).flatMap(({ fills }) => fills));
    return joined.flatMap((fills, layer) => [...alone[layer].filter((fill) => !wrong.has(fill)), ...fills.filter((fill) => wrong.has(fill))]);
  }

  /** Puts these fills into the table, in place of the last ones. */
  private draw(fills: readonly (readonly DrawingPolygon[])[]): void {
    this.size = this.lines[this.lines.length - 1];
    this.rest.length = 0;
    this.rest.push(this.size);
    for (let row = 0; row < this.size; row += ROW) this.table[row + SIDE] = 0;
    fills.forEach((polygons, layer) => {
      for (const { polygon } of polygons) {
        this.outline(polygon.outer, layer, polygonLocalArea(polygon.outer) > 0 ? 1 : -1);
        for (const hole of polygon.holes) this.outline(hole, layer, polygonLocalArea(hole) > 0 ? -1 : 1);
      }
      this.rest.push(this.size);
    });
  }

  /** Whether there is work left to sort these closed shapes into outlines and holes: a corner of each may be looked for along all others. */
  affords(loops: readonly (readonly PolygonLoop[])[]): boolean {
    for (const layer of loops) this.work -= (layer.length - 1) * layer.reduce((sum, { points }) => sum + points.length, 0);
    return !this.exhausted;
  }

  private add(ax: number, ay: number, bx: number, by: number, layer: number, side: number): void {
    const dx = bx - ax, dy = by - ay, length = Math.sqrt(dx * dx + dy * dy);
    if (length === 0 || (side === 0 && length < this.tolerance)) return;
    if (this.size === this.table.length) {
      const larger = new Float64Array(this.size * 2 + ROW * 16);
      larger.set(this.table);
      this.table = larger;
    }
    const table = this.table, row = this.size;
    table[row + MIN_X] = ax < bx ? ax : bx; table[row + MAX_X] = ax < bx ? bx : ax;
    table[row + MIN_Y] = ay < by ? ay : by; table[row + MAX_Y] = ay < by ? by : ay;
    table[row + X] = ax; table[row + Y] = ay; table[row + END_X] = bx; table[row + END_Y] = by;
    table[row + UX] = dx / length; table[row + UY] = dy / length; table[row + LENGTH] = length;
    table[row + LAYER] = layer; table[row + CUT] = side === 0 ? 1 : 0; table[row + SIDE] = side;
    this.size += ROW;
  }

  /** An outline mostly runs along its layer's own lines, one after the other: then that row stands for both. */
  private outline(ring: readonly Point2D[], layer: number, side: number): void {
    const { o } = this, first = this.lines[layer], end = this.lines[layer + 1];
    let next = first, ax = ring[ring.length - 1].x - o.x, ay = ring[ring.length - 1].y - o.y;
    for (const p of ring) {
      if (this.exhausted) return;
      const bx = p.x - o.x, by = p.y - o.y;
      const table = this.table; // a larger one, perhaps, since the last edge
      let row = next;
      if (row < first || row >= end || !spans(table, row, ax, ay, bx, by)) {
        for (row = first; row < end && !spans(table, row, ax, ay, bx, by);) row += ROW;
        this.work -= (row - first) / ROW;
      }
      if (row < end) {
        const forward = table[row + X] === ax && table[row + Y] === ay;
        table[row + SIDE] = forward ? side : -side;
        next = row + (forward ? ROW : -ROW);
      } else this.add(ax, ay, bx, by, layer, side);
      ax = bx; ay = by;
    }
  }

  /** Beside every line that is its own layer's outline: whether this layer covers both sides once or not at all. */
  private linesCoveredOnce(): boolean {
    const { table, lines, tolerance } = this;
    for (let layer = 0; layer + 1 < lines.length; layer++) for (let row = lines[layer]; row < lines[layer + 1]; row += ROW) {
      if (table[row + SIDE] !== 0 && table[row + LENGTH] > tolerance * LEAST && !this.coveredOnce(row, table[row + LENGTH] / 2, layer, layer + 1)) return false;
    }
    return true;
  }

  /** `wrong`: takes the places where the fills that layers close alone are wrong, all of them. Without it the first one ends the walk. */
  private allFit(joined: boolean, wrong?: Point2D[]): boolean {
    const { table, size, tolerance } = this, apart = tolerance * 2, least = tolerance * LEAST, rows = size / ROW, layers = this.lines.length - 1;
    const here: Here = { cut: new Array(layers).fill(0), drawn: new Array(layers).fill(0), net: new Array(layers).fill(0) };
    const at: number[] = [], what: number[] = [], within: number[] = [], seen = new Uint8Array(rows);
    for (let i = joined ? 0 : this.rest[0]; i < size; i += ROW) {
      const l = table[i + LENGTH];
      // Where nothing else lies along a line with its own fill, that fits. Anything else there is looked at itself.
      if (l <= least || seen[i / ROW] !== 0 || (table[i + CUT] !== 0 && table[i + SIDE] !== 0)) continue;
      if ((this.work -= rows) < 0) return false;
      const ax = table[i + X], ay = table[i + Y], ux = table[i + UX], uy = table[i + UY], own = table[i + LAYER];
      const left = table[i + MIN_X] - apart, right = table[i + MAX_X] + apart, low = table[i + MIN_Y] - apart, high = table[i + MAX_Y] + apart;
      // Where an edge begins or ends along this one. `what`: its row, times four, +2 when it runs the other way, +1 when it ends. Or where one meets it.
      let events = 0, inside = 0;
      for (let j = 0; j < size; j += ROW) {
        if (table[j + MIN_X] > right || table[j + MAX_X] < left || table[j + MIN_Y] > high || table[j + MAX_Y] < low) continue;
        const m = table[j + LENGTH], dx = table[j + X] - ax, dy = table[j + Y] - ay, vx = table[j + UX], vy = table[j + UY];
        const turn = ux * vy - uy * vx, start = ux * dy - uy * dx, rise = turn * m, p = dx * ux + dy * uy, run = (ux * vx + uy * vy) * m;
        // Both ends of the shorter one have to lie on the line of the longer one.
        if (m < tolerance || (l >= m ? offLine(start, rise, apart) : offLine(vy * dx - vx * dy, -turn * l, apart))) {
          if (!joined || rise === 0) continue;
          const t = Math.min(1, Math.max(0, -start / rise)), place = p + t * run;
          if (place <= 0 || place >= l || Math.abs(start + t * rise) > apart) continue;
          at[events] = place; what[events++] = MEETS;
          continue;
        }
        const from = Math.max(0, run > 0 ? p : p + run), to = Math.min(l, run > 0 ? p + run : p);
        if (to <= from) continue;
        if (to - from >= m - least) within[inside++] = j / ROW;
        at[events] = from; what[events++] = j * 4 + (run > 0 ? 0 : 2);
        at[events] = to; what[events++] = j * 4 + (run > 0 ? 1 : 3);
      }
      inOrder(at, what, events);
      if ((this.work -= events * 16) < 0) return false;
      // At the back of a niche as deep as a layer the cut gives the line to that layer, though the next one begins there.
      // Then the next one's edge goes straight on, before it or after it, as the boundary of those two.
      let before = -1, waiting = -1, niche = false;
      for (let e = 0; e < events; e++) {
        if (what[e] !== MEETS) {
          const j = what[e] >> 2, layer = table[j + LAYER], side = table[j + SIDE], one = what[e] & 1 ? -1 : 1;
          here.cut[layer] += one * table[j + CUT];
          if (side !== 0) { here.drawn[layer] += one; here.net[layer] += what[e] & 2 ? -one * side : one * side; }
        }
        if (e + 1 === events) continue;
        const wide = at[e + 1] - at[e];
        // A piece too short to look beside it: nothing is proved there.
        if (joined && wide > tolerance && wide <= least) return false;
        if (wide <= least) continue;
        if ((this.work -= layers) < 0) return false;
        const middle = (at[e] + at[e + 1]) / 2;
        if (!joined) {
          if (here.cut.some((lines) => lines > 0) || paired(here)) continue;
          if (!wrong) return false;
          wrong.push({ x: ax + middle * ux + this.o.x, y: ay + middle * uy + this.o.y });
          continue;
        }
        const found = look(here);
        if (found === WRONG) return false;
        if (!this.coveredOnce(i, middle, 0, layers)) return false;
        if (found === FITS) {
          before = boundary(here, own);
          if (waiting >= 0 && waiting !== before) return false;
          waiting = -1;
        } else {
          niche = true;
          // Every edge there sees this, only the next layer's own can tell.
          if (table[i + SIDE] === 0 || here.net[own] === 0) continue;
          // Either layer could claim the place beside it. Empty so far, it stays empty: that shows, a wrong material doesn't.
          const off = 3 * tolerance * here.net[own], x = ax + middle * ux - off * uy, y = ay + middle * uy + off * ux;
          if (!this.filledAlone(found, x, y) && !this.filledAlone(own, x, y)) return false;
          if (before === found) continue;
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

  private filledAlone(layer: number, x: number, y: number): boolean {
    const p = { x: x + this.o.x, y: y + this.o.y };
    const within = (ring: Point2D[]): boolean => (this.work -= ring.length) >= 0 && pointInPolygon(p, ring);
    return (this.alone[layer] ?? []).some(({ polygon: { outer, holes } }) => within(outer) && !holes.some(within));
  }

  /** Whether each of these layers covers both sides of a row, so far along it, once or not at all. */
  private coveredOnce(row: number, along: number, from: number, to: number): boolean {
    const { table, lines, rest, tolerance } = this, ux = table[row + UX], uy = table[row + UY];
    for (const off of [-3 * tolerance, 3 * tolerance]) {
      const x = table[row + X] + along * ux - off * uy, y = table[row + Y] + along * uy + off * ux;
      for (let layer = from; layer < to; layer++) {
        if ((this.work -= (lines[layer + 1] - lines[layer] + rest[layer + 1] - rest[layer]) / ROW) < 0) return false;
        const times = covers(table, lines[layer], lines[layer + 1], x, y) + covers(table, rest[layer], rest[layer + 1], x, y);
        if (times < 0 || times > 1) return false;
      }
    }
    return true;
  }
}

/** How often the outlines in these rows go round this place, those that run the wrong way round taken off. */
function covers(table: Float64Array, from: number, to: number, x: number, y: number): number {
  let times = 0;
  for (let j = from; j < to; j += ROW) {
    const ay = table[j + Y], by = table[j + END_Y];
    if (ay > y === by > y) continue;
    const ax = table[j + X];
    if (ax + (y - ay) / (by - ay) * (table[j + END_X] - ax) > x) times += by > ay ? table[j + SIDE] : -table[j + SIDE];
  }
  return times;
}

/** Whether a row is a line of the cut between these two points, either way round, that no outline has been found for yet. */
function spans(table: Float64Array, row: number, ax: number, ay: number, bx: number, by: number): boolean {
  const x = table[row + X], y = table[row + Y], endX = table[row + END_X], endY = table[row + END_Y];
  return table[row + SIDE] === 0 && ((x === ax && y === ay && endX === bx && endY === by) || (x === bx && y === by && endX === ax && endY === ay));
}

function offLine(start: number, rise: number, apart: number): boolean {
  return start > apart || start < -apart || start + rise > apart || start + rise < -apart;
}

/** Puts the first `events` of both lists in order of `at`. */
function inOrder(at: number[], what: number[], events: number): void {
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

function grow(box: Box, minX: number, maxX: number, minY: number, maxY: number): void {
  if (minX < box[0]) box[0] = minX;
  if (maxX > box[1]) box[1] = maxX;
  if (minY < box[2]) box[2] = minY;
  if (maxY > box[3]) box[3] = maxY;
}

function touch(a: Box, b: Box, apart: number): boolean {
  return a[0] <= b[1] + apart && b[0] <= a[1] + apart && a[2] <= b[3] + apart && b[2] <= a[3] + apart;
}

/** Whether every outline here has one of another layer that runs the other way. */
function paired({ drawn, net }: Here): boolean {
  const met = (k: number, way: number): boolean => drawn[k] + way * net[k] === 0 || drawn.some((n, other) => other !== k && n > way * net[other]);
  return drawn.every((_, k) => met(k, 1) && met(k, -1));
}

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
