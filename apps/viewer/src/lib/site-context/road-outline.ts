/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lines to draw for road areas. Sources cut a road into lanes, kerbs, parking bays and footways
 * that share their borders; drawn one by one they hatch the ground. A border with road on both
 * sides is left out, so that what remains is the outline of the road.
 *
 * Borders are compared edge by edge, in linear time. An edge meeting several shorter ones on its
 * other side (a T-junction) is not recognised; in the Dutch BGT that is 2 m in 7.7 km of shared
 * borders around the Amsterdam test site.
 */

import type { PlanPoint, StreetscapeBounds, StreetscapeFeature } from './streetscape-plan';

/** Corners this close are one, in metres. Neighbours in one source share theirs to the millimetre. */
const SAME_CORNER = 0.01;
const METRES_PER_DEGREE = 111_320;
/** More corners than any plan has, so that two of their numbers fit into one key. */
const MAX_CORNERS = 2 ** 26;
const PAUSE_EVERY = 512;

/** Road on the left of an edge, seen from its corner with the lower number, or on its right. */
const LEFT = 1, RIGHT = 2;

interface Edge {
  ends: [PlanPoint, PlanPoint];
  sides: number;
  /** On the border of an area, and not only where its source cut it off. */
  border: boolean;
  /** Part of a road that is a line. */
  line: boolean;
}

/** Twice the area of a ring, positive if it runs anticlockwise. */
function signedArea(ring: readonly PlanPoint[]): number {
  let sum = 0;
  const [x, y] = ring[0] ?? [0, 0];
  for (let i = 1; i < ring.length; i++) {
    sum += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
  }
  return sum;
}

/** Numbers the corners; one within `SAME_CORNER` of an earlier one gets its number. */
class Corners {
  private readonly cells = new Map<string, number[]>();
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  private readonly eastScale: number;

  constructor(private readonly bounds: StreetscapeBounds) {
    this.eastScale = METRES_PER_DEGREE * Math.cos((bounds[1] + bounds[3]) / 2 * Math.PI / 180);
  }

  number([lon, lat]: PlanPoint): number {
    const x = (lon - this.bounds[0]) * this.eastScale, y = (lat - this.bounds[1]) * METRES_PER_DEGREE;
    // Cells twice as wide as the distance, so that it reaches into the nearer neighbours only.
    const size = 2 * SAME_CORNER, column = Math.floor(x / size), row = Math.floor(y / size);
    const besideX = x / size - column < 0.5 ? column - 1 : column + 1, besideY = y / size - row < 0.5 ? row - 1 : row + 1;
    for (const i of [column, besideX]) for (const j of [row, besideY]) {
      for (const corner of this.cells.get(`${i} ${j}`) ?? []) {
        if (Math.hypot(this.x[corner] - x, this.y[corner] - y) <= SAME_CORNER) return corner;
      }
    }
    const corner = this.x.push(x) - 1;
    this.y.push(y);
    const cell = this.cells.get(`${column} ${row}`);
    if (cell) cell.push(corner);
    else this.cells.set(`${column} ${row}`, [corner]);
    return corner;
  }
}

/** The outline of the road areas together, and every road that is a line; each edge once. */
export async function roadOutline(features: readonly StreetscapeFeature[], bounds: StreetscapeBounds,
  pause: () => Promise<void> | void): Promise<[PlanPoint, PlanPoint][]> {
  const corners = new Corners(bounds), edges = new Map<number, Edge>();
  let count = 0;
  /** Every edge of a line, and whether the line runs from its corner with the lower number. */
  const walk = async (line: readonly PlanPoint[], visit: (edge: Edge, forward: boolean) => void) => {
    let from = line.length ? corners.number(line[0]) : 0;
    for (let i = 1; i < line.length; i++) {
      if (++count % PAUSE_EVERY === 0) await pause();
      const to = corners.number(line[i]);
      if (to === from) continue;
      const key = Math.min(from, to) * MAX_CORNERS + Math.max(from, to);
      let edge = edges.get(key);
      if (!edge) edges.set(key, edge = { ends: [line[i - 1], line[i]], sides: 0, border: false, line: false });
      visit(edge, from < to);
      from = to;
    }
  };
  for (const { geometry, outline } of features) {
    if (geometry.type === 'LineString' || geometry.type === 'MultiLineString') {
      for (const line of geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates) {
        await walk(line, edge => { edge.line = true; });
      }
    } else if (geometry.type !== 'Point') {
      for (const rings of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) {
        for (const [i, ring] of rings.entries()) {
          // The road is inside the first ring and outside the holes, whichever way the source lists them.
          const onLeft = signedArea(ring) > 0 === (i === 0);
          await walk(ring, (edge, forward) => {
            edge.sides |= forward === onLeft ? LEFT : RIGHT;
            edge.border ||= !outline;
          });
        }
      }
      // An area its source has cut off names the part of its border that is real.
      for (const line of outline ?? []) await walk(line, edge => { edge.border = true; });
    }
  }
  return [...edges.values()].filter(edge => edge.line || (edge.border && edge.sides !== (LEFT | RIGHT))).map(edge => edge.ends);
}
