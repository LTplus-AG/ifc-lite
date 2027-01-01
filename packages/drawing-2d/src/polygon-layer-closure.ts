/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Closure of a layered part's open bands along the planes its layers share, for
 * {@link PolygonBuilder}.
 *
 * The cut of one layer is open where it meets the next layer. Its chain ends lie on a few
 * parallel INTERFACE lines; joined consecutively along each line, they close every solid
 * piece and leave openings, and other layers between two of one material, empty.
 *
 * Nothing here is trusted until it is checked: between two joined ends the PART must be
 * solid on both sides of the line, and the cut must have no segment along or across it.
 * Across an opening the part is not solid; where another body fills the gap, that body's
 * outline runs along the line; and a line through other bodies crosses their outlines. So a
 * wrong direction is recognised. The one exception is the back of a recess that ends exactly
 * on an interface (`foreignRuns`). A layer closes as a whole or not at all: one that does
 * not is left to the caller, untouched.
 */

import type { CutSegment, Point2D } from './types.js';
import type { PolygonLoop } from './polygon-open-bands.js';
import { point2DDistance, polygonSignedArea } from './math.js';
import { layerKey } from './cut-layer.js';
import { assembleSegmentChains, type Segment2D } from './polygon-loop-assembly.js';

/** Direction bins for the cut's own edges: half a degree each, over half a turn. */
const DIRECTION_BINS = 360;
/** How many edge directions to try, those with the most length first. */
const EDGE_DIRECTIONS = 4;
/** A layer's ends lie on a few lines, its interfaces. A group on more lines than this is not a layer. */
const MAX_LINES = 32;
/** With more open ends than this, only the cut's edges give directions, not pairs of ends. */
const MAX_ENDS_FOR_DIRECTIONS = 64;
/**
 * Every face of every open chain is checked against the whole cut to find the foreign ones. With more open
 * chains times segments than this the step is left out: its time would grow with the square of the cut.
 */
const MAX_FOREIGN_FACE_WORK = 30_000;

const dot = (p: Point2D, axis: Point2D): number => p.x * axis.x + p.y * axis.y;

/** A face of the part that the cut gave to the layer that stops there: see {@link LayeredCut}'s `foreignRuns`. */
interface ForeignFace { at: number; from: number; to: number }

/** The cut of one layered part: all its layers together, and the directions that closed one of them. */
export class LayeredCut {
  private directions: Point2D[] | null = null;
  /** Every layer's open chains, and the foreign faces per direction: only for the cuts that need them. */
  private chains: Point2D[][] | null = null;
  private readonly faces = new Map<Point2D, ForeignFace[]>();

  constructor(
    private readonly segments: readonly CutSegment[],
    private readonly tolerance: number,
  ) {}

  /** One layer's closed loops, or `null` when an open chain is left that no interface closes. */
  loops(segments: Segment2D[]): PolygonLoop[] | null {
    const loops: PolygonLoop[] = [], open: Point2D[][] = [];
    for (const { points, closed } of assembleSegmentChains(segments, this.tolerance, true)) {
      if (closed && points.length >= 3) loops.push({ points, area: polygonSignedArea(points) });
      else open.push(points);
    }
    for (const segment of segments) segment.used = false;
    if (open.length === 0) return loops;
    const closed = this.close(open);
    return closed && [...loops, ...closed];
  }

  /** Close one layer's open chains, or return `null` when no direction closes all of them. */
  private close(fragments: Point2D[][]): PolygonLoop[] | null {
    // A lone piece shorter than the weld tolerance, as a sliver of wall between two touching openings
    // leaves, bounds nothing, and its odd end would spoil its line.
    const bands = fragments.filter((f) => f.length > 2 || (f.length === 2 && point2DDistance(f[0], f[1]) >= this.tolerance));
    if (bands.length === 0) return null;

    this.directions ??= edgeDirections(this.segments, this.tolerance);
    for (const L of this.directions) {
      const loops = this.closeAlong(bands, L);
      if (loops) return loops;
    }
    for (const L of this.canSeekForeignFaces(bands) ? this.directions : []) {
      const faces = this.foreignFaces(L);
      const loops = faces.length > 0 ? this.closeAlong(this.withoutForeignFaces(bands, L), L, faces) : null;
      if (loops) return loops;
    }
    // A cut that crosses no face of the part has no edge along its layers, but an interface still runs
    // from any end to another end of the same layer.
    if (bands.length * 2 > MAX_ENDS_FOR_DIRECTIONS) return null;
    for (const L of endDirections(bands, this.tolerance)) {
      const loops = this.closeAlong(bands, L);
      if (!loops) continue;
      this.directions.push(L); // the other layers run the same way
      return loops;
    }
    return null;
  }

  /** Close `bands` along lines parallel to `L`. `null` unless every end is joined and every line checks out. */
  private closeAlong(bands: Point2D[][], L: Point2D, faces: ForeignFace[] = []): PolygonLoop[] | null {
    const P = { x: -L.y, y: L.x };
    // Two open ends per band: end = band*2 + (0 head, 1 tail).
    const count = bands.length * 2;
    const along = new Float64Array(count), across = new Float64Array(count);
    const order: number[] = [];
    for (let i = 0; i < count; i++) {
      const band = bands[i >> 1];
      const end = band[(i & 1) === 0 ? 0 : band.length - 1];
      along[i] = dot(end, L);
      across[i] = dot(end, P);
      order.push(i);
    }
    order.sort((a, b) => across[a] - across[b]);

    const lines: number[][] = [];
    for (let from = 0; from < count;) {
      let to = from + 1;
      while (to < count && across[order[to]] - across[order[to - 1]] < this.tolerance) to++;
      if ((to - from) % 2 !== 0 || lines.length === MAX_LINES) return null;
      lines.push(order.slice(from, to).sort((a, b) => along[a] - along[b]));
      from = to;
    }
    if (!lines.every((line) => this.isInterface(line, along, across, L, P, faces))) return null;

    const pair = new Int32Array(count);
    for (const line of lines) {
      for (let k = 0; k < line.length; k += 2) {
        pair[line[k]] = line[k + 1];
        pair[line[k + 1]] = line[k];
      }
    }
    return walk(bands, pair, this.tolerance);
  }

  /**
   * Whether `line` is an interface between each first and second end: the part solid on both sides and no
   * cut segment along or across it. A foreign face may lie there instead.
   */
  private isInterface(
    line: number[], along: Float64Array, across: Float64Array, L: Point2D, P: Point2D, faces: ForeignFace[],
  ): boolean {
    const offset = this.tolerance * 2, longestCrack = offset * 25; // a neighbour's outline may run along a crack
    const low = across[line[0]], high = across[line.reduce((a, b) => (across[b] > across[a] ? b : a))];
    const foreign = merged(faces.filter((f) => f.at > low - offset && f.at < high + offset));
    const sides = [low - offset, high + offset];
    const { drawn, beside } = this.around(low, high, L, P);
    let meets: number[][] | null = null;
    for (let k = 0; k < line.length; k += 2) {
      const from = along[line[k]], to = along[line[k + 1]];
      // Beside the line a piece with slanted ends is a little shorter than on it, and a crack is not solid at all.
      const slack = Math.max(offset * 5, (to - from) * 0.1);
      let covered = coveredLength(drawn, from, to);
      const open = beside.map((solid) => to - from - coveredLength(solid, from, to));
      for (let i = 0; i < foreign.length; i += 2) {
        const a = Math.max(from, foreign[i]), b = Math.min(to, foreign[i + 1]);
        if (b <= a) continue;
        covered -= coveredLength(drawn, a, b);
        beside.forEach((solid, side) => { open[side] -= b - a - coveredLength(solid, a, b); });
      }
      if ((covered > slack && to - from > longestCrack) || open.some((length) => length > slack)) return false;
      const a = from + offset * 5, b = to - offset * 5;
      if (beside.some((side) => !(side[firstAbove(side, a)] < b))) continue;
      meets ??= sides.map((q) => this.crossings(q, L, P, (low + high) / 2));
      if (crossed(meets[0], meets[1], a, b, offset * 5)) return false;
    }
    return true;
  }

  /**
   * The cut at the line `across = low`..`high`, in one pass: where segments run along it, and its
   * {@link crossings} a little below and above.
   */
  private around(low: number, high: number, L: Point2D, P: Point2D): { drawn: number[]; beside: number[][] } {
    const t = this.tolerance, q0 = low - t * 2, q1 = high + t * 2;
    const stretches: Array<{ from: number; to: number }> = [], below: number[] = [], above: number[] = [];
    for (const { p0_2d: a, p1_2d: b } of this.segments) {
      const pa = dot(a, P), pb = dot(b, P);
      if ((pa < q0 && pb < q0) || (pa >= q1 && pb >= q1)) continue;
      const la = dot(a, L), lb = dot(b, L);
      if (pa < q0 !== pb < q0) below.push(la + ((pa - q0) / (pa - pb)) * (lb - la));
      if (pa < q1 !== pb < q1) above.push(la + ((pa - q1) / (pa - pb)) * (lb - la));
      if (Math.min(pa, pb) >= low - t && Math.max(pa, pb) <= high + t) stretches.push({ from: Math.min(la, lb), to: Math.max(la, lb) });
    }
    return { drawn: merged(stretches), beside: [below.sort((x, y) => x - y), above.sort((x, y) => x - y)] };
  }

  /** Whether looking for foreign faces stays within {@link MAX_FOREIGN_FACE_WORK}. */
  private canSeekForeignFaces(bands: Point2D[][]): boolean {
    const most = MAX_FOREIGN_FACE_WORK / this.segments.length;
    if (bands.length > most) return false;
    this.chains ??= layerChains(this.segments, this.tolerance);
    return this.chains.length <= most;
  }

  /** The foreign faces of all the part's layers along `L`. */
  private foreignFaces(L: Point2D): ForeignFace[] {
    let faces = this.faces.get(L);
    if (faces) return faces;
    this.faces.set(L, faces = []);
    const P = { x: -L.y, y: L.x };
    for (const chain of this.chains ?? []) {
      for (const [i, k] of this.foreignRuns(chain, L)) {
        const a = dot(chain[i], L), b = dot(chain[k], L);
        faces.push({ at: dot(chain[i], P), from: Math.min(a, b), to: Math.max(a, b) });
      }
    }
    return faces;
  }

  /** `bands` without their foreign faces. */
  private withoutForeignFaces(bands: Point2D[][], L: Point2D): Point2D[][] {
    return bands.flatMap((band) => {
      const out: Point2D[][] = [];
      let kept = 0;
      for (const [from, to] of this.foreignRuns(band, L)) {
        if (from > kept) out.push(band.slice(kept, from + 1));
        kept = to;
      }
      if (kept + 1 < band.length) out.push(band.slice(kept));
      return out;
    });
  }

  /**
   * The faces along `L`, as index pairs, that a layer's chain has but that belong to the next layer. Where a
   * recess ends exactly on an interface, the cut may give its back to the layer that stops there: that
   * layer leaves the face on a side where the part is empty.
   */
  private foreignRuns(chain: Point2D[], L: Point2D): Array<[number, number]> {
    const P = { x: -L.y, y: L.x };
    const runs: Array<[number, number]> = [];
    for (let from = 0; from + 1 < chain.length;) {
      const at = dot(chain[from], P);
      let to = from;
      while (to + 1 < chain.length && Math.abs(dot(chain[to + 1], P) - at) < this.tolerance) to++;
      const a = dot(chain[from], L), b = dot(chain[to], L), length = Math.abs(b - a);
      const sides = [from - 1, to + 1].filter((i) => i >= 0 && i < chain.length).map((i) => Math.sign(dot(chain[i], P) - at));
      if (length >= this.tolerance && sides.length > 0 && sides.every((side) => {
        const solid = this.crossings(at + side * this.tolerance * 2, L, P);
        return solid.length % 2 === 0 && coveredLength(solid, Math.min(a, b), Math.max(a, b)) < length / 2; // odd: a piece of the cut is missing
      })) runs.push([from, to]);
      from = Math.max(to, from + 1);
    }
    return runs;
  }

  /**
   * Where the part's outline crosses the line `across = q`, sorted: solid from each even one to the next.
   * With `on`, where the same segments would meet the line `across = on`.
   */
  private crossings(q: number, L: Point2D, P: Point2D, on = q): number[] {
    const crossings: number[] = [];
    for (const { p0_2d: a, p1_2d: b } of this.segments) {
      const pa = dot(a, P) - q, pb = dot(b, P) - q;
      if (pa < 0 === pb < 0) continue;
      const la = dot(a, L);
      crossings.push(la + ((pa + q - on) / (pa - pb)) * (dot(b, L) - la));
    }
    return crossings.sort((a, b) => a - b);
  }
}

/** Stretches of a line joined where they overlap, sorted: covered from each even entry to the next. */
function merged(stretches: Array<{ from: number; to: number }>): number[] {
  const out: number[] = [];
  for (const { from, to } of stretches.sort((a, b) => a.from - b.from)) {
    if (out.length > 0 && from <= out[out.length - 1]) out[out.length - 1] = Math.max(out[out.length - 1], to);
    else out.push(from, to);
  }
  return out;
}

/** Whether the outline passes from one side to the other between `from` and `to`: `below` and `above` both meet it at one place. */
function crossed(below: number[], above: number[], from: number, to: number, tolerance: number): boolean {
  let i = firstAbove(below, from), k = firstAbove(above, from);
  while (i < below.length && k < above.length && below[i] < to && above[k] < to) {
    if (Math.abs(below[i] - above[k]) < tolerance) return true;
    if (below[i] < above[k]) i++;
    else k++;
  }
  return false;
}

/** The first index of a sorted list whose value is above `value`. */
function firstAbove(sorted: number[], value: number): number {
  let low = 0, high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** How much of `from`..`to` is covered by `stretches`, pairs of start and end in order. */
function coveredLength(stretches: number[], from: number, to: number): number {
  let covered = 0;
  for (let i = firstAbove(stretches, from) & ~1; i + 1 < stretches.length && stretches[i] < to; i += 2) {
    covered += Math.max(0, Math.min(to, stretches[i + 1]) - Math.max(from, stretches[i]));
  }
  return covered;
}

/** The open chains of every layer. */
function layerChains(segments: readonly CutSegment[], tolerance: number): Point2D[][] {
  const layers = new Map<string, Segment2D[]>();
  for (const segment of segments) {
    const key = layerKey(segment), layer = layers.get(key) ?? [];
    layer.push({ start: segment.p0_2d, end: segment.p1_2d, used: false });
    layers.set(key, layer);
  }
  return [...layers.values()].flatMap((layer) => assembleSegmentChains(layer, tolerance, true).filter((c) => !c.closed).map((c) => c.points));
}

/** Walk the bands over their joined ends into loops. `null` when one has no area. */
function walk(bands: Point2D[][], pair: Int32Array, tolerance: number): PolygonLoop[] | null {
  const loops: PolygonLoop[] = [];
  const used = new Uint8Array(bands.length);
  for (let start = 0; start < bands.length; start++) {
    if (used[start]) continue;
    const ring: Point2D[] = [];
    let enter = start * 2;
    do {
      const band = bands[enter >> 1], n = band.length;
      used[enter >> 1] = 1;
      for (let k = 0; k < n; k++) {
        const q = band[(enter & 1) === 0 ? k : n - 1 - k];
        if (ring.length === 0 || point2DDistance(ring[ring.length - 1], q) > tolerance) ring.push(q);
      }
      enter = pair[enter ^ 1];
    } while (enter !== start * 2);
    const area = ring.length < 3 ? 0 : polygonSignedArea(ring);
    if (Math.abs(area) <= 1e-9) return null;
    loops.push({ points: ring, area });
  }
  return loops;
}

/** The directions the cut has most edge length in, longest first. */
function edgeDirections(segments: readonly CutSegment[], tolerance: number): Point2D[] {
  const total = new Float64Array(DIRECTION_BINS), longest = new Float64Array(DIRECTION_BINS);
  const dirs: Point2D[] = [];
  const bins: number[] = [];
  for (const { p0_2d: a, p1_2d: b } of segments) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < tolerance) continue;
    const halfTurns = Math.atan(dy / dx) / Math.PI + 0.5; // opposite directions share a bin
    const bin = Math.round(halfTurns * DIRECTION_BINS) % DIRECTION_BINS;
    if (total[bin] === 0) bins.push(bin);
    total[bin] += length;
    if (length > longest[bin]) { longest[bin] = length; dirs[bin] = { x: dx / length, y: dy / length }; }
  }
  return bins.sort((a, b) => total[b] - total[a]).slice(0, EDGE_DIRECTIONS).map((bin) => dirs[bin]);
}

/** The directions from the first open end to every other, farthest first: the far ones are the exact ones. */
function endDirections(bands: Point2D[][], tolerance: number): Point2D[] {
  const from = bands[0][0];
  return bands
    .flatMap((band, i) => (i === 0 ? [band[band.length - 1]] : [band[0], band[band.length - 1]]))
    .map((to) => ({ x: to.x - from.x, y: to.y - from.y, length: point2DDistance(from, to) }))
    .filter((d) => d.length >= tolerance)
    .sort((a, b) => b.length - a.length)
    .map((d) => ({ x: d.x / d.length, y: d.y / d.length }));
}
