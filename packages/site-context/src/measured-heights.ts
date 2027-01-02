/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Building heights read off a surface model, for outlines whose source states none: the median of
 * the surface inside the outline, less the ground the building is set on, so that the roof lands at
 * its measured elevation.
 *
 * Median, because it held up best on 1,540 outlines in Westminster, Clapham and Canary Wharf
 * (2026-12-23): against 173 heights that OpenStreetMap states it had no bias and a typical
 * difference of 2.2 m, where the mean, the 75th and the 90th percentile had more of both.
 */

import type { SiteContextAttribution } from './attribution.js';
import type { Polygon2D } from './footprint-rings.js';
import type { ContextSnapshot, ContextSnapshotSource } from './snapshot-types.js';
import type { TerrainGrid } from './terrain-mesh.js';
import type { SiteContextIssue } from './types.js';

/** `height_provenance` of a measured building. It is neither stated by the source nor an estimate. */
export const MEASURED_HEIGHT = 'measured-surface-model';

/** A surface model with buildings, in the plan system of the outlines and the height system of the ground. */
export interface MeasuredSurface {
  /** Whose surface it is, for the panel. */
  name: string;
  grid: TerrainGrid;
  source: ContextSnapshotSource;
  attribution: SiteContextAttribution[];
  /** What is missing from the requested area. */
  gaps: string[];
}

export type NotMeasured = 'too-few-samples' | 'implausible-height' | 'work-limit';
export type HeightMeasurement = { heightMetres: number; samples: number } | { reason: NotMeasured };

/** Samples closer to the outline are left out: outlines are up to about a metre off, and the edge mixes roof and street. */
const INSET_METRES = 1;
/** Four are enough: outlines with 4 to 8 samples were off by 0.5 m, against 4.5 m for their estimate. */
const MIN_SAMPLES = 4;
/** At the edge of the surface. A tenth of a roof was 1.5 m off its whole, where the estimate was 8.6 m off. */
const MIN_SEEN = 0.1;
/** Lower means that no building stood there when the area was surveyed, or that the outline is not one. */
const MIN_HEIGHT_METRES = 2.5;
/** The tallest building in Europe outside Russia, the Shard in London, has 310 m. */
const MAX_HEIGHT_METRES = 350;
/** For all outlines of one load. A square kilometre at 1 m has a million samples. */
const MAX_VISITS = 32_000_000;

/** Where the row at `y` is closer than the inset to the edge from a to b. That shape is convex, so it is one stretch. */
function nearEdge([ax, ay]: readonly [number, number], [bx, by]: readonly [number, number], y: number): [number, number] | null {
  let from = Infinity, to = -Infinity;
  const add = (x: number) => { from = Math.min(from, x); to = Math.max(to, x); };
  for (const [x, cy] of [[ax, ay], [bx, by]]) {
    const reach = INSET_METRES ** 2 - (y - cy) ** 2;
    if (reach > 0) { add(x - Math.sqrt(reach)); add(x + Math.sqrt(reach)); }
  }
  const length = Math.hypot(bx - ax, by - ay);
  if (length > 0) {
    const nx = -(by - ay) / length * INSET_METRES, ny = (bx - ax) / length * INSET_METRES;
    const corners = [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]];
    corners.forEach(([x0, y0], index) => {
      const [x1, y1] = corners[(index + 1) % 4];
      if ((y0 > y) !== (y1 > y)) add(x0 + (x1 - x0) * (y - y0) / (y1 - y0));
    });
  }
  return from < to ? [from, to] : null;
}

/** Measures one building after the other on the same surface, within one limit on the work for all of them. */
export function createHeightMeasurer({ origin, resolution, width, height, values }: TerrainGrid, maxVisits = MAX_VISITS) {
  let visits = maxVisits;

  /** Surface less ground for every sample inside the outline and its courtyards, and how many samples had no surface. */
  function collect(rings: Polygon2D, ground: number, heights: number[]): number | null {
    let south = Infinity, north = -Infinity;
    for (const [, y] of rings[0]) { south = Math.min(south, y); north = Math.max(north, y); }
    const edges = rings.flatMap(ring => ring.slice(1).map((end, index) => [ring[index], end] as const));
    let missing = 0;
    const first = Math.ceil((origin.y - north) / resolution), last = Math.floor((origin.y - south) / resolution);
    for (let row = first; row <= last; row++) {
      visits -= edges.length;
      if (visits < 0) return null;
      const y = origin.y - row * resolution;
      const crossings: number[] = [], blocked: Array<[number, number]> = [];
      for (const [a, b] of edges) {
        if (Math.min(a[1], b[1]) > y + INSET_METRES || Math.max(a[1], b[1]) < y - INSET_METRES) continue;
        if ((a[1] > y) !== (b[1] > y)) crossings.push(a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]));
        const near = nearEdge(a, b, y);
        if (near) blocked.push(near);
      }
      crossings.sort((a, b) => a - b);
      blocked.sort((a, b) => a[0] - b[0]);
      let next = 0, blockedTo = -Infinity;
      for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
        const start = Math.ceil((crossings[pair] - origin.x) / resolution), end = Math.floor((crossings[pair + 1] - origin.x) / resolution);
        visits -= Math.max(0, end - start + 1);
        if (visits < 0) return null;
        for (let column = start; column <= end; column++) {
          const x = origin.x + column * resolution;
          while (next < blocked.length && blocked[next][0] < x) blockedTo = Math.max(blockedTo, blocked[next++][1]);
          if (x < blockedTo) continue;
          const surface = row < 0 || column < 0 || row >= height || column >= width ? NaN : values[row * width + column];
          if (Number.isFinite(surface)) heights.push(surface - ground);
          else missing++;
        }
      }
    }
    return missing;
  }

  /** One height for all outlines of a building, each above its own ground. `aboveMetres` is where the source says it begins. */
  return function measure(outlines: ReadonlyArray<{ rings: Polygon2D; ground: number }>, aboveMetres = 0): HeightMeasurement {
    const heights: number[] = [];
    let missing = 0;
    for (const { rings, ground } of outlines) {
      const without = collect(rings, ground, heights);
      if (without === null) return { reason: 'work-limit' };
      missing += without;
    }
    if (heights.length < MIN_SAMPLES || heights.length < MIN_SEEN * (heights.length + missing)) return { reason: 'too-few-samples' };
    heights.sort((a, b) => a - b);
    const middle = (heights.length - 1) / 2;
    const median = Math.round((heights[Math.floor(middle)] + heights[Math.ceil(middle)]) * 50) / 100;
    if (median < MIN_HEIGHT_METRES || median > MAX_HEIGHT_METRES || median <= aboveMetres) return { reason: 'implausible-height' };
    return { heightMetres: median, samples: heights.length };
  };
}

/**
 * Says in the snapshot how many heights were measured, and whose surface that took. The outlines keep
 * their own source and its undeclared rights, so a measured height allows no use that they do not.
 */
export function creditMeasuredHeights(snapshot: ContextSnapshot, surface: MeasuredSurface, measured: number, estimated: number): void {
  const issues: SiteContextIssue[] = [{ code: 'building-heights-measured', severity: 'info', count: measured,
    message: `Building heights measured by lidar (${surface.name}): ${measured}. Estimated, for lack of a usable measurement: ${estimated}.` }];
  if (surface.gaps.length) issues.push({ code: 'building-heights-surface-gaps', severity: 'warning',
    message: `The lidar surface has gaps here, so more building heights are estimated: ${surface.gaps.join('; ')}` });
  for (const layer of snapshot.layers) {
    layer.issues.push(...issues);
    if (measured) layer.attribution.push(...surface.attribution);
  }
  if (!measured) return;
  snapshot.sources.push(surface.source);
  // The buildings stand on ground in the height system of the surface.
  snapshot.frame.verticalCrs = surface.source.frame.verticalCrs;
}
