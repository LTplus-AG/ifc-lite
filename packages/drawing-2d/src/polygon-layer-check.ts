/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the fills of a layered part can be right, for {@link PolygonBuilder}. It knows nothing of
 * how they were closed, so no way of closing them has to be trusted.
 */

import type { CutSegment, DrawingPolygon, Point2D } from './types.js';
import { polygonSignedArea } from './math.js';

/**
 * How far the fills' area may be off, as a share of the weld tolerance, over the whole length of the cut.
 * Measured, not derived. On 16,724 cuts of test models and made-up walls whose fills are right it is off by
 * 0.048 mm at most and by 0.023 mm in all but one of a thousand; where a fill is wrong, by 41 mm in the middle.
 * A fifth of the usual 0.1 mm is 0.02 mm, or 8 cm² on a part with 40 m of cut lines.
 */
const AREA_SHARE = 0.2;
/** Two lines of one layer shorter than this many weld tolerances may lie on each other, as at a crack. */
const SHORT = 20;

interface Edge { a: Point2D; b: Point2D; left: number; right: number; low: number; high: number }

/** One cut of a layered part. `layers` below: the fills of every layer. */
export class LayerCheck {
  /** Area the cut lines enclose: NaN when a segment does not say on which side of it the part is. */
  private readonly area: number;
  private readonly areaTolerance: number;

  constructor(private readonly segments: readonly CutSegment[], private readonly tolerance: number) {
    // Each line with the same point of the part makes a triangle; their signed areas add up to the part's,
    // whatever the order of the lines. Lines between layers are not in the cut and do not count.
    const o = segments[0].p0_2d;
    let length = 0, twice = 0;
    for (const { p0_2d: p, p1_2d: q, reversed } of segments) {
      const px = p.x - o.x, py = p.y - o.y, qx = q.x - o.x, qy = q.y - o.y;
      length += Math.sqrt((qx - px) ** 2 + (qy - py) ** 2);
      twice += reversed === undefined ? NaN : (px * qy - qx * py) * (reversed ? -1 : 1);
    }
    this.area = Math.abs(twice) / 2;
    this.areaTolerance = length * tolerance * AREA_SHARE;
  }

  /** Whether the cut says how large the part is. Without that nothing can be checked. */
  get possible(): boolean {
    return !Number.isNaN(this.area);
  }

  /** The layers together are as large as the part, and every line they draw divides two things. */
  passes(layers: readonly DrawingPolygon[][]): boolean {
    let sum = 0;
    for (const fills of layers) for (const fill of fills) sum += netArea(fill);
    return Math.abs(sum - this.area) <= this.areaTolerance && !layers.some((fills) => this.drawsThereAndBack(fills));
  }

  /** Whether a fill is thinner than the weld tolerance. A layer that another one covers can end like that, and the sum stays right. */
  hasThinFill(layers: readonly DrawingPolygon[][]): boolean {
    return layers.some((fills) => fills.some((fill) => netArea(fill) * 2 < outlineLength(fill) * this.tolerance));
  }

  /**
   * Whether a layer draws one line in both directions where the cut has none. Such a line has the same thing
   * on both sides, as across a door that is a hole in the layer but reaches its edge.
   */
  private drawsThereAndBack(fills: readonly DrawingPolygon[]): boolean {
    const t = this.tolerance, short = t * SHORT;
    const edges: Edge[] = [];
    for (const { polygon } of fills) {
      for (const ring of [polygon.outer, ...polygon.holes]) {
        for (let i = 0, a = ring[ring.length - 1]; i < ring.length; a = ring[i++]) {
          const b = ring[i];
          if (Math.abs(b.x - a.x) <= short && Math.abs(b.y - a.y) <= short) continue;
          edges.push({
            a, b, left: Math.min(a.x, b.x) - t, right: Math.max(a.x, b.x) + t, low: Math.min(a.y, b.y) - t, high: Math.max(a.y, b.y) + t,
          });
        }
      }
    }
    edges.sort((p, q) => p.left - q.left);
    for (let i = 0; i < edges.length; i++) {
      const { a, b, right, low, high } = edges[i];
      const length = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2), u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
      for (let k = i + 1; k < edges.length && edges[k].left <= right; k++) {
        if (edges[k].low > high || edges[k].high < low) continue;
        const both = stretch(a, u, edges[k].a, edges[k].b, t, 0, length);
        if (both && both[1] - both[0] > short && both[1] - both[0] - this.cutAlong(a, u, both[0], both[1]) > short) return true;
      }
    }
    return false;
  }

  /** How much of the line through `o` along `u`, `from`..`to`, the cut has lines on. */
  private cutAlong(o: Point2D, u: Point2D, from: number, to: number): number {
    const on = this.segments
      .map((s) => stretch(o, u, s.p0_2d, s.p1_2d, this.tolerance * 2, from, to))
      .filter((s) => s !== null)
      .sort((p, q) => p[0] - q[0]);
    let covered = 0, at = from;
    for (const [start, end] of on) {
      covered += Math.max(0, end - Math.max(at, start));
      at = Math.max(at, end);
    }
    return covered;
  }
}

/** The stretch of `from`..`to` on the line through `o` along `u` that `p`-`q` covers, or `null` when it does not lie on that line. */
function stretch(o: Point2D, u: Point2D, p: Point2D, q: Point2D, tolerance: number, from: number, to: number): [number, number] | null {
  const px = p.x - o.x, py = p.y - o.y, qx = q.x - o.x, qy = q.y - o.y;
  if (Math.abs(py * u.x - px * u.y) > tolerance || Math.abs(qy * u.x - qx * u.y) > tolerance) return null;
  const s = px * u.x + py * u.y, t = qx * u.x + qy * u.y;
  const start = Math.max(from, Math.min(s, t)), end = Math.min(to, Math.max(s, t));
  return end > start ? [start, end] : null;
}

/** A fill's area without its holes. */
function netArea({ polygon }: DrawingPolygon): number {
  return polygon.holes.reduce((area, hole) => area - Math.abs(polygonSignedArea(hole)), Math.abs(polygonSignedArea(polygon.outer)));
}

function outlineLength({ polygon }: DrawingPolygon): number {
  let length = 0;
  for (const ring of [polygon.outer, ...polygon.holes]) {
    for (let i = 0, a = ring[ring.length - 1]; i < ring.length; a = ring[i++]) length += Math.sqrt((ring[i].x - a.x) ** 2 + (ring[i].y - a.y) ** 2);
  }
  return length;
}
