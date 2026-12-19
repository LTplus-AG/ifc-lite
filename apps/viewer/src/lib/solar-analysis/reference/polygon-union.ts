/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type UV = [number, number];

export function clip(poly: UV[], axis: 0 | 1, limit: number, sign: number): UV[] {
  const result: UV[] = [];
  if (!poly.length) return result;
  let prev = poly[poly.length - 1];
  let from = sign * (prev[axis] - limit);
  for (const point of poly) {
    const to = sign * (point[axis] - limit);
    if ((from < 0) !== (to < 0)) {
      const fraction = from / (from - to);
      const other = axis === 0 ? 1 : 0;
      const crossing: UV = [limit, limit];
      crossing[other] = prev[other] + (point[other] - prev[other]) * fraction;
      result.push(crossing);
    }
    if (to >= 0) result.push(point);
    prev = point;
    from = to;
  }
  return result;
}

/**
 * The part of a polygon inside one grid cell. Gridding and sampling share it, so that
 * rounding cannot give a cell an area in one and no geometry in the other.
 */
export function clipCell(poly: UV[], col: number, row: number, step: number): UV[] {
  const band = clip(clip(poly, 1, row * step, 1), 1, (row + 1) * step, -1);
  return clip(clip(band, 0, col * step, 1), 0, (col + 1) * step, -1);
}

export function polygonArea(poly: UV[]): number {
  let sum = 0;
  for (let i = 2; i < poly.length; i++) {
    const [x, y] = poly[0];
    const a = poly[i - 1];
    const b = poly[i];
    sum += (a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x);
  }
  return Math.abs(sum) / 2;
}

type Spend = (count: number) => void;

function side(a: UV, b: UV, point: UV): number {
  return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
}

/** Subtract a convex polygon, returning disjoint convex pieces. */
function subtract(polygon: UV[], cover: UV[], spend: Spend): UV[][] {
  const a = cover[0];
  // Winding is passed through from the input triangles, including after clipping.
  const winding = cover.reduce((sum, point, i) => (
    i < 2 ? sum : sum + side(a, cover[i - 1], point)
  ), 0) >= 0 ? 1 : -1;
  let inside = polygon;
  const outside: UV[][] = [];
  for (let i = 0; i < cover.length; i++) {
    const from = cover[i];
    const to = cover[(i + 1) % cover.length];
    if (from[0] === to[0] && from[1] === to[1]) continue;
    spend(inside.length);
    const inner: UV[] = [];
    const outer: UV[] = [];
    let previous = inside[inside.length - 1];
    let distance = winding * side(from, to, previous);
    for (const point of inside) {
      const next = winding * side(from, to, point);
      if ((distance > 0 && next < 0) || (distance < 0 && next > 0)) {
        const t = distance / (distance - next);
        const crossing: UV = [
          previous[0] + t * (point[0] - previous[0]),
          previous[1] + t * (point[1] - previous[1]),
        ];
        inner.push(crossing);
        outer.push(crossing);
      }
      if (next >= 0) inner.push(point);
      if (next <= 0) outer.push(point);
      previous = point;
      distance = next;
    }
    if (polygonArea(inner) === 0) return [polygon];
    if (polygonArea(outer) > 0) outside.push(outer);
    inside = inner;
  }
  return outside;
}

/** Integrate the union of clipped convex polygons under the caller's work budget. */
export function unionArea(polygons: UV[][], spend: Spend): number {
  let area = 0;
  for (let i = 0; i < polygons.length; i++) {
    let uncovered = [polygons[i]];
    // Exclude earlier input polygons. Comparing against the original polygons
    // keeps the number of clipping edges independent of previous fragmentation.
    for (let j = 0; j < i && uncovered.length > 0; j++) {
      const remaining: UV[][] = [];
      for (const piece of uncovered) {
        spend(polygons[j].length);
        for (const remainder of subtract(piece, polygons[j], spend)) remaining.push(remainder);
      }
      uncovered = remaining;
    }
    for (const piece of uncovered) area += polygonArea(piece);
  }
  return area;
}
