/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the fills of a layered part fit its cut, looked at place by place, for {@link PolygonBuilder}.
 *
 * Nothing is added up over the part, so an error in one body can't hide one in another. Which way round a
 * face runs is not asked either.
 */

import type { Bounds2D, DrawingPolygon, Point2D, Polygon2D } from './types.js';
import type { PolygonLoop } from './polygon-open-bands.js';
import { point2DDistance, polygonLocalArea } from './math.js';
import { polygonBounds } from './polygon-helpers.js';
import { pointInPolygon } from './polygon-loop-assembly.js';

/** Pieces of a line shorter than this many weld tolerances are not looked at: corners may be off by that much. */
const LEAST = 4;
/** Two edges no further apart than this part of the weld tolerance are one: the coordinates are no more exact than that. */
const SAME = 1e-3;
/** How often an edge may be looked at for one cut, in all its tries. To sort one counts as many. A cut that needs more stays as its layers close alone. */
const MOST_WORK = 4e6;

/**
 * One row of the table for every edge: its box, its two ends, its direction, its length, its layer, whether it is a
 * line of the cut, and on which side a fill ends there: 1 left, -1 right, 0 none. Most edges are both. And which ring an edge belongs to that is no line.
 */
const MIN_X = 0, MAX_X = 1, MIN_Y = 2, MAX_Y = 3, X = 4, Y = 5, END_X = 6, END_Y = 7, UX = 8, UY = 9, LENGTH = 10, LAYER = 11, CUT = 12, SIDE = 13, RING = 14, ROW = 15;
/** An edge that only meets the one looked at, in one place. */
const MEETS = -1;
/** What {@link look} finds, or a layer. */
const FITS = -1, WRONG = -2;

/** What lies at one piece of a line, for every layer: lines of the cut, outlines drawn, and how many of these have their fill on the left less those on the right. */
interface Here { cut: number[]; drawn: number[]; net: number[] }

/** A ring of the fills that layers close alone which a new result doesn't have. `inside`: what it is the outline of, unless it is a hole. */
interface Gone { ring: number; layer: number; inside?: Polygon2D }

/** The row and the ring of an edge that is wrong, a place on it, and how far off it to look on both sides. */
interface WrongEdge { row: number; ring: number; layer: number; x: number; y: number; offX: number; offY: number }

/** A fill, and how it lies along the part, in a box. `left`: whether a ring has the fill on its left. `kept`: whether it is there when each layer closes alone, once that was asked. */
interface Fill { polygon: Polygon2D; turned: Polygon2D; rings: Array<{ ring: Point2D[]; left: boolean }>; layer: number; box: Bounds2D; kept?: boolean }

/** One cut of a part. `lines`: every layer's cut lines, joined end to end. */
export class LayerProof {
  private table: Float64Array;
  private size = 0;
  /** Where the rows of each layer's lines begin, and where the last ones end. */
  private readonly lines: number[] = [0];
  /** The same for its outlines that are no lines. They come after all lines. */
  private readonly rest: number[] = [];
  /** The layers that have a fill. */
  private readonly filled: number[] = [];
  private readonly o: Point2D;
  private work = MOST_WORK;
  /** The fills that each layer closes alone. */
  private alone: readonly (readonly DrawingPolygon[])[] = [];
  /** The first edge of them that was found to be wrong. */
  private wrong?: WrongEdge;
  private rings = 0;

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
   * Every layer also has to cover each place once or not at all, for itself. An outline that crosses itself
   * covers a place once less than none, and there its left can't be told from its right.
   *
   * No fill may lie over one of another layer, unless both are as each layer closes alone. And every ring that is
   * right then has to be there unchanged.
   */
  fits(fills: readonly (readonly DrawingPolygon[])[]): boolean {
    this.draw(fills);
    return this.linesCoveredOnce() && this.allFit(true) && this.apart(fills) && this.keepsRight(fills) && !this.exhausted;
  }

  /**
   * Whether the fills that each layer closes alone may stay. They may unless they are wrong for certain: where an
   * edge that closes one of them has neither a line of the cut, of whatever layer, nor the closing edge of another
   * layer that runs the other way. Bodies closed by their own lines play no part in this.
   */
  mayStay(fills: readonly (readonly DrawingPolygon[])[]): boolean {
    this.alone = fills;
    this.draw(fills);
    return this.allFit(false) && !this.exhausted;
  }

  /**
   * Whether these fills have every ring that is right when each layer is closed alone. One of those is wrong if one of its
   * edges is, or if the wrong edge of another one runs through its inside: then two materials lie on one place.
   */
  private keepsRight(fills: readonly (readonly DrawingPolygon[])[]): boolean {
    const gone: Gone[] = [];
    let ring = 0;
    this.alone.forEach((polygons, layer) => {
      // An outline stays an outline and a hole a hole, or what was filled is empty now.
      const outlines = fills[layer].map(({ polygon }) => polygon.outer), holes = fills[layer].flatMap(({ polygon }) => polygon.holes);
      for (const { polygon } of polygons) for (const points of [polygon.outer, ...polygon.holes]) {
        const now = points === polygon.outer ? outlines : holes;
        if (this.exhausted) return;
        if (!now.some((other) => this.alike(points, other)) && !flat(points, this.tolerance)) gone.push({ ring, layer, inside: points === polygon.outer ? polygon : undefined });
        ring++;
      }
    });
    if (this.exhausted) return false;
    if (this.wrong) this.takeOut(gone, this.wrong);
    if (gone.length === 0) return true;
    this.draw(this.alone);
    this.allFit(false, gone);
    return gone.length === 0;
  }

  /**
   * Whether no fill lies over one of another layer. Two that are both as each layer closes alone are not asked.
   * Any two others are, even where they did so before: then one of them is wrong, and it doesn't show which.
   */
  private apart(fills: readonly (readonly DrawingPolygon[])[]): boolean {
    const { table, o } = this;
    // Boxes along the longest line of the cut: there the layers of a wall lie side by side, however it is turned.
    const end = this.lines[this.lines.length - 1];
    let long = 0;
    this.work -= end / ROW;
    for (let row = 0; row < end; row += ROW) if (table[row + LENGTH] > table[long + LENGTH]) long = row;
    const ux = table[long + UX], uy = table[long + UY];
    const turned = (ring: readonly Point2D[]): Point2D[] => ring.map(({ x, y }) => ({ x: (x - o.x) * ux + (y - o.y) * uy, y: (y - o.y) * ux - (x - o.x) * uy }));
    const all: Fill[] = this.filled.flatMap((layer) => fills[layer].map(({ polygon }) => {
      const outer = turned(polygon.outer);
      this.work -= outer.length + polygon.holes.reduce((sum, hole) => sum + hole.length, 0);
      const holes = polygon.holes.map(turned);
      const rings = [{ ring: outer, left: polygonLocalArea(outer) > 0 }, ...holes.map((ring) => ({ ring, left: polygonLocalArea(ring) < 0 }))];
      return { polygon, turned: { outer, holes }, rings, layer, box: polygonBounds(outer) };
    }));
    return all.every((one, k) => {
      for (let j = 0; j < k; j++) {
        const other = all[j];
        if (--this.work < 0) return false;
        // Layers side by side only touch. Two fills that share less than this in width are not asked.
        if (one.layer === other.layer || !over(one.box, other.box, this.tolerance) || (this.kept(one) && this.kept(other))) continue;
        const unseen = this.runsInto(one, other);
        if (unseen >= this.tolerance || unseen + this.runsInto(other, one) >= this.tolerance) return false;
      }
      return true;
    });
  }

  /** Whether a fill is the same, holes and all, when its layer closes alone. */
  private kept(fill: Fill): boolean {
    const { polygon: { outer, holes }, layer } = fill;
    return fill.kept ??= (this.alone[layer] ?? []).some(({ polygon }) => {
      if (--this.work < 0 || holes.length !== polygon.holes.length || !this.alike(outer, polygon.outer)) return false;
      const left = [...polygon.holes]; // each of them stands for one hole
      return holes.every((hole) => {
        const k = left.findIndex((other) => this.alike(hole, other));
        return k >= 0 && left.splice(k, 1).length > 0;
      });
    });
  }

  /**
   * Infinity if an edge of one fill runs through another one. Otherwise the length of all pieces too short to look
   * at: one of them doesn't matter, but a whole border can consist of them.
   *
   * Every edge is cut where the other outline crosses it, comes near it or leaves it again. So a piece is inside or
   * outside as a whole, and its middle tells. Where both outlines run along one line, the fills lie over each other
   * if they are on the same side of it.
   * Whether they do is a local numerical test at the middle of a piece, not a bound on the whole overlap:
   * overlaps smaller than the weld tolerance are not looked for.
   */
  private runsInto(one: Fill, other: Fill): number {
    const near = this.tolerance, exact = near * SAME, { min, max } = other.box;
    let unseen = 0;
    for (const { ring, left } of one.rings) for (let k = 0; k < ring.length; k++) {
      if (--this.work < 0) return Infinity;
      const p = ring[k], q = ring[(k + 1) % ring.length];
      if ((p.x < min.x && q.x < min.x) || (p.x > max.x && q.x > max.x) || (p.y < min.y && q.y < min.y) || (p.y > max.y && q.y > max.y)) continue;
      const length = point2DDistance(p, q);
      if (length <= exact) { unseen += length; continue; }
      const ux = (q.x - p.x) / length, uy = (q.y - p.y) / length, at = [0, length];
      const along = ({ x, y }: Point2D): number => ux * (x - p.x) + uy * (y - p.y), off = ({ x, y }: Point2D): number => ux * (y - p.y) - uy * (x - p.x);
      const put = (place: number): void => { if (place > 0 && place < length) at.push(place); };
      for (const { ring: points } of other.rings) {
        if ((this.work -= points.length) < 0) return Infinity;
        let a = points[points.length - 1];
        for (const b of points) {
          const from = off(a), to = off(b);
          for (const edge of [-near, 0, near]) if (from > edge !== to > edge) put(along(a) + (along(b) - along(a)) * (edge - from) / (to - from));
          if (Math.abs(to) <= near) put(along(b));
          a = b;
        }
      }
      if ((this.work -= at.length * 16) < 0) return Infinity;
      at.sort((a, b) => a - b);
      for (let e = 1; e < at.length; e++) {
        if (at[e] - at[e - 1] <= exact) { unseen += at[e] - at[e - 1]; continue; }
        const middle = (at[e] + at[e - 1]) / 2;
        let nearest = Infinity, together = true;
        for (const { ring: points, left: its } of other.rings) {
          if ((this.work -= points.length) < 0) return Infinity;
          let a = points[points.length - 1];
          for (const b of points) {
            const start = along(a), end = along(b);
            if (start > middle !== end > middle) {
              const far = Math.abs(off(a) + (off(b) - off(a)) * (middle - start) / (end - start)), same = (end > start ? its : !its) === left;
              if (far <= near && (far < nearest || (same && far === nearest))) { nearest = far; together = same; }
            }
            a = b;
          }
        }
        if (nearest <= exact ? together : this.fills(other.turned, { x: p.x + middle * ux, y: p.y + middle * uy })) return Infinity;
      }
    }
    return this.exhausted ? Infinity : unseen;
  }

  /** Whether two rings are the same, for as long as there is work left. */
  private alike(one: readonly Point2D[], other: readonly Point2D[]): boolean {
    return (this.work -= one.length + other.length) >= 0 && same(one, other, this.tolerance);
  }

  /** Puts these fills into the table, in place of the last ones. */
  private draw(fills: readonly (readonly DrawingPolygon[])[]): void {
    this.size = this.lines[this.lines.length - 1];
    this.rest.length = 0;
    this.rest.push(this.size);
    this.rings = 0;
    this.filled.length = 0;
    this.work -= fills.length;
    for (let row = 0; row < this.size; row += ROW) this.table[row + SIDE] = 0;
    fills.forEach((polygons, layer) => {
      if (polygons.length > 0) this.filled.push(layer);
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
    table[row + LAYER] = layer; table[row + CUT] = side === 0 ? 1 : 0; table[row + SIDE] = side; table[row + RING] = this.rings;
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
    this.rings++;
  }

  /** Whether every layer covers both sides of each line that is its own outline once or not at all. */
  private linesCoveredOnce(): boolean {
    const { table, lines, tolerance } = this;
    for (const layer of this.filled) {
      const own = [layer];
      for (let row = lines[layer]; row < lines[layer + 1]; row += ROW) {
        if (table[row + SIDE] !== 0 && table[row + LENGTH] > tolerance * LEAST && !this.coveredOnce(row, table[row + LENGTH] / 2, own)) return false;
      }
    }
    return true;
  }

  /** `joined`: false if each layer was closed alone. `gone`: some rings of those fills. Then the walk goes on and takes out each one that is wrong, until none is left. */
  private allFit(joined: boolean, gone?: Gone[]): boolean {
    const { table, size, tolerance } = this, apart = tolerance * 2, least = tolerance * LEAST, rows = size / ROW, layers = this.lines.length - 1;
    const here: Here = { cut: new Array(layers).fill(0), drawn: new Array(layers).fill(0), net: new Array(layers).fill(0) };
    const at: number[] = [], what: number[] = [], within: number[] = [], seen = new Uint8Array(rows);
    for (let i = joined ? 0 : (gone && this.wrong?.row) ?? this.rest[0]; i < size; i += ROW) {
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
          if (here.cut.some((lines) => lines > 0)) continue;
          const both = ways(here);
          if (here.drawn.every((_, k) => carried(here, both, k))) continue;
          niche = true; // the others there are asked themselves
          if (carried(here, both, own)) continue;
          const edge = { row: i, ring: table[i + RING], layer: own, x: ax + middle * ux, y: ay + middle * uy, offX: -3 * tolerance * uy, offY: 3 * tolerance * ux };
          if (!gone) { this.wrong = edge; return false; }
          this.takeOut(gone, edge);
          if (gone.length === 0) return false;
          continue;
        }
        const found = look(here);
        if (found === WRONG) return false;
        if (!this.coveredOnce(i, middle, this.filled)) return false;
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

  /** Takes out a ring with a wrong edge, and all that have this edge inside: filled at it and on both sides of it. */
  private takeOut(gone: Gone[], { ring, layer, x, y, offX, offY }: WrongEdge): void {
    for (let k = gone.length - 1; k >= 0; k--) {
      const { ring: its, layer: of, inside } = gone[k];
      if (its === ring || (inside && of !== layer && [0, 1, -1].every((side) => this.fills(inside, { x: this.o.x + x + side * offX, y: this.o.y + y + side * offY })))) gone.splice(k, 1);
    }
  }

  private filledAlone(layer: number, x: number, y: number): boolean {
    const p = { x: x + this.o.x, y: y + this.o.y };
    return (this.alone[layer] ?? []).some(({ polygon }) => this.fills(polygon, p));
  }

  private fills({ outer, holes }: Polygon2D, p: Point2D): boolean {
    const within = (ring: Point2D[]): boolean => (this.work -= ring.length) >= 0 && pointInPolygon(p, ring);
    return within(outer) && !holes.some(within);
  }

  /** Whether each of these layers covers both sides of a row, so far along it, once or not at all. */
  private coveredOnce(row: number, along: number, layers: readonly number[]): boolean {
    const { table, lines, rest, tolerance } = this, ux = table[row + UX], uy = table[row + UY];
    for (const off of [-3 * tolerance, 3 * tolerance]) {
      const x = table[row + X] + along * ux - off * uy, y = table[row + Y] + along * uy + off * ux;
      for (const layer of layers) {
        if ((this.work -= 1 + (lines[layer + 1] - lines[layer] + rest[layer + 1] - rest[layer]) / ROW) < 0) return false;
        const times = covers(table, lines[layer], lines[layer + 1], x, y) + covers(table, rest[layer], rest[layer + 1], x, y);
        if (times < 0 || times > 1) return false;
      }
    }
    return true;
  }
}

/** Whether two boxes lie over each other by more than this. */
function over(a: Bounds2D, b: Bounds2D, least: number): boolean {
  return Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > least && Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > least;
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

/** Whether two rings have the same corners, up to the weld tolerance, whichever they start at and whichever way they run. */
function same(one: readonly Point2D[], other: readonly Point2D[], tolerance: number): boolean {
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
function flat(ring: readonly Point2D[], tolerance: number): boolean {
  let round = 0;
  ring.forEach((p, k) => { round += point2DDistance(p, ring[k === 0 ? ring.length - 1 : k - 1]); });
  return Math.abs(polygonLocalArea(ring)) <= round / 2 * tolerance;
}

/** In how many layers an outline runs here with its fill on the left, and in how many with its fill on the right. */
function ways({ drawn, net }: Here): [left: number, right: number] {
  let left = 0, right = 0;
  for (let k = 0; k < drawn.length; k++) {
    if (drawn[k] + net[k] > 0) left++;
    if (drawn[k] > net[k]) right++;
  }
  return [left, right];
}

/** Whether every outline of this layer here has one of another layer that runs the other way. */
function carried({ drawn, net }: Here, [left, right]: [number, number], k: number): boolean {
  const onLeft = drawn[k] + net[k] > 0, onRight = drawn[k] > net[k];
  return (!onLeft || right > (onRight ? 1 : 0)) && (!onRight || left > (onLeft ? 1 : 0));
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
