/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D footprints in EPSG:2056: a building's footprint from its base vertices,
 * whether it touches the site square, and how much it overlaps the model's
 * own footprint (to find the subject building).
 */

import type { ContextSnapshotFeature } from './snapshot-types.js';
import type { MapPoint, SiteContextFeature } from './types.js';

/**
 * Least overlap for a footprint match: the intersection must cover at least
 * this share of the smaller of the two areas (model footprint, building
 * footprint). The smaller area lets a model of only part of a building still
 * find it.
 */
export const SUBJECT_MIN_OVERLAP = 0.5;

/** The same for `matchContextSubject`, which divides by the larger of the two areas. */
const CONTEXT_SUBJECT_MIN_OVERLAP = 0.8;

/**
 * Base vertices: those in the lowest quarter of the building's height. Walls
 * are vertical, so their base outline is the footprint; roof overhangs, which
 * stick out above, are left out.
 */
const BASE_BAND = 0.25;

/** Andrew's monotone chain; counter-clockwise, no repeated closing point. */
function convexHull(points: MapPoint[]): MapPoint[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const turn = (o: MapPoint, a: MapPoint, b: MapPoint) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: MapPoint[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: MapPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Signed shoelace area (counter-clockwise positive); a closing repeat of the first point is harmless. */
function ringArea(ring: MapPoint[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * The footprint of a building from its vertices in EPSG:2056 (f64, `xyz`
 * triplets): the convex hull of the base vertices (see `BASE_BAND`). A
 * courtyard or notch is filled; that only makes a footprint match more
 * forgiving.
 */
export function baseFootprint(xyz: Float64Array): MapPoint[] {
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 2; i < xyz.length; i += 3) {
    zmin = Math.min(zmin, xyz[i]);
    zmax = Math.max(zmax, xyz[i]);
  }
  const limit = zmin + BASE_BAND * (zmax - zmin);
  const base: MapPoint[] = [];
  for (let i = 0; i < xyz.length; i += 3) if (xyz[i + 2] <= limit) base.push({ x: xyz[i], y: xyz[i + 1] });
  return convexHull(base);
}

/** Sutherland–Hodgman: `subject` (any simple ring) clipped by `clip` (convex, counter-clockwise). */
function clipToConvex(subject: MapPoint[], clip: MapPoint[]): MapPoint[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length > 0; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    const side = (p: MapPoint) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j], q = input[(j + 1) % input.length];
      const sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      }
    }
  }
  return out;
}

/** Area of `ring` inside the convex counter-clockwise `hull`. */
function overlapArea(ring: MapPoint[], hull: MapPoint[]): number {
  if (hull.length < 3 || ring.length < 3) return 0;
  const ccw = ringArea(ring) < 0 ? [...ring].reverse() : ring;
  return Math.abs(ringArea(clipToConvex(ccw, hull)));
}

/** Whether a convex counter-clockwise hull touches the axis-aligned square (separating axes). */
export function hullTouchesBox(hull: MapPoint[], box: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  if (hull.length === 0) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of hull) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  if (maxX < box.minX || minX > box.maxX || maxY < box.minY || minY > box.maxY) return false;
  if (hull.length < 3) return true;
  const corners = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    // Every box corner strictly outside this hull edge: separated.
    if (corners.every((c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0)) return false;
  }
  return true;
}

export function hullCentre(hull: MapPoint[]): MapPoint {
  const n = Math.max(1, hull.length);
  return { x: hull.reduce((s, p) => s + p.x, 0) / n, y: hull.reduce((s, p) => s + p.y, 0) / n };
}

export interface FootprintCandidate {
  index: number;
  hull: MapPoint[];
}

export interface FootprintMatch {
  index: number;
  /** Intersection over the smaller of the two areas. */
  overlap: number;
  /** Other candidates also at or above the threshold. */
  alsoAbove: number;
}

/** The candidate whose footprint overlaps `rings` (outer ring first) the most, if any reaches `SUBJECT_MIN_OVERLAP`. */
export function matchFootprint(rings: MapPoint[][], candidates: FootprintCandidate[]): { best: FootprintMatch | null; bestOverlap: number } {
  const outer = rings[0] ?? [];
  const subjectArea = Math.abs(ringArea(outer));
  let best: FootprintMatch | null = null;
  let bestOverlap = 0;
  let above = 0;
  if (subjectArea <= 0) return { best: null, bestOverlap: 0 };
  for (const c of candidates) {
    const area = Math.abs(ringArea(c.hull));
    if (area <= 0) continue;
    const overlap = overlapArea(outer, c.hull) / Math.min(area, subjectArea);
    if (overlap >= SUBJECT_MIN_OVERLAP) above++;
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      if (overlap >= SUBJECT_MIN_OVERLAP) best = { index: c.index, overlap, alsoAbove: 0 };
    }
  }
  if (best) best.alsoAbove = above - 1;
  return { best, bestOverlap };
}

type HierarchyFeature = SiteContextFeature & Partial<Pick<ContextSnapshotFeature, 'sourceId' | 'sourceObjectId' | 'parentSourceObjectIds'>>;

/** Per feature, the features the source calls its parts; and the features that are part of nothing here. In source order. */
function partHierarchy(features: readonly HierarchyFeature[]): { parts: number[][]; roots: number[] } {
  const key = (feature: HierarchyFeature, id: string) => JSON.stringify([feature.sourceId, id]);
  const byId = new Map<string, number>();
  features.forEach((feature, index) => { if (feature.sourceObjectId !== undefined) byId.set(key(feature, feature.sourceObjectId), index); });
  const parts: number[][] = features.map(() => []);
  const roots: number[] = [];
  features.forEach((feature, index) => {
    const parents = (feature.parentSourceObjectIds ?? []).flatMap(id => byId.get(key(feature, id)) ?? []);
    for (const parent of parents) parts[parent].push(index);
    if (parents.length === 0) roots.push(index);
  });
  return { parts, roots };
}

export interface ContextSubjectMatch {
  /** The first of `indices`. */
  index: number;
  /** The features that stand where the project stands: a building, or a part of one, with all its own parts. */
  indices: number[];
  /** Intersection over the larger of the two areas. */
  overlap: number;
}

/**
 * The context buildings that stand on the same ground as the project, whose outline is `ring`
 * (any ring; notches are filled in, as in the buildings' own outlines). Each of the two outlines
 * must cover most of the other, so a wall or a small annex cannot hide a whole building. A
 * building matches by its own outline or by the one of all its parts, since a source can draw the
 * parts instead of the whole, and then counts with all of them. If it does not match, its parts
 * are tried: the project can be one house of a terrace. Once a part matches, the building's other
 * parts that stand inside the project count too.
 */
export function matchContextSubject(ring: readonly MapPoint[], features: readonly HierarchyFeature[]): ContextSubjectMatch[] {
  const origin = ring[0];
  if (ring.length < 3 || !origin) return [];
  const local = convexHull(ring.map(point => ({ x: point.x - origin.x, y: point.y - origin.y })));
  const area = Math.abs(ringArea(local));
  if (!Number.isFinite(area) || area <= 0) return [];
  const bounds = {
    minX: Math.min(...local.map(point => point.x)), maxX: Math.max(...local.map(point => point.x)),
    minY: Math.min(...local.map(point => point.y)), maxY: Math.max(...local.map(point => point.y)),
  };
  /**
   * How the project and the outline of these features together cover each other; `null` when they
   * stand elsewhere. `overlap`: share of the larger one. `inside`: share of the features' own outline.
   */
  const compare = (indices: readonly number[]): { overlap: number; inside: number } | null => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const drawn = indices.flatMap(index => {
      const { mesh, origin: at } = features[index];
      return mesh?.indices.length ? [{ positions: mesh.positions, dx: at[0] - origin.x, dy: at[1] - origin.y }] : [];
    });
    for (const { positions, dx, dy } of drawn) {
      for (let i = 0; i < positions.length; i += 3) {
        minX = Math.min(minX, positions[i] + dx);
        maxX = Math.max(maxX, positions[i] + dx);
        minY = Math.min(minY, positions[i + 1] + dy);
        maxY = Math.max(maxY, positions[i + 1] + dy);
      }
    }
    if (!(maxX >= bounds.minX && minX <= bounds.maxX && maxY >= bounds.minY && minY <= bounds.maxY)) return null;
    // Only nearby buildings are copied.
    const points: MapPoint[] = [], base: MapPoint[] = [];
    for (const { positions, dx, dy } of drawn) {
      const vertices = Float64Array.from(positions, (value, i) => value + [dx, dy, 0][i % 3]);
      for (let i = 0; i < vertices.length; i += 3) points.push({ x: vertices[i], y: vertices[i + 1] });
      // Each feature's own base: on a slope the lowest house alone would be the base of a whole terrace.
      base.push(...baseFootprint(vertices));
    }
    // The project's outline is taken over its whole height, so the building's is too. The base
    // alone is tried as well: the project may be modelled without the roof that sticks out.
    const [whole, ground] = [convexHull(points), convexHull(base)].map(hull => {
      const shared = overlapArea(local, hull), own = Math.abs(ringArea(hull));
      return { overlap: shared / Math.max(area, own), inside: own > 0 ? shared / own : 0 };
    });
    return { overlap: Math.max(whole.overlap, ground.overlap), inside: whole.inside };
  };
  const { parts, roots } = partHierarchy(features);
  const withParts = (index: number): number[] => {
    const all = new Set([index]);
    for (const at of all) for (const part of parts[at]) all.add(part);
    return [...all];
  };
  const matches: ContextSubjectMatch[] = [];
  for (const root of roots) {
    // The topmost matches in this building. Two parts on top of each other can both match: one building all the same.
    const found = new Set<number>();
    let best = 0;
    const tried = new Set([root]);
    const inside: number[] = [];
    for (const index of tried) {
      const all = withParts(index);
      const together = compare(all);
      if (together === null) continue; // Nothing of it stands near the project.
      const overlap = all.length > 1 ? Math.max(together.overlap, compare([index])?.overlap ?? 0) : together.overlap;
      if (overlap < CONTEXT_SUBJECT_MIN_OVERLAP) {
        if (together.inside >= CONTEXT_SUBJECT_MIN_OVERLAP) inside.push(...all);
        for (const part of parts[index]) tried.add(part);
        continue;
      }
      best = Math.max(best, overlap);
      for (const at of all) found.add(at);
    }
    if (found.size > 0) {
      const indices = [...new Set([...found, ...inside])];
      matches.push({ index: indices[0], indices, overlap: best });
    }
  }
  // Two buildings can share a part. If only that part matches, it was found under both: one match.
  return matches.filter((match, at) => !matches.some((other, i) => i !== at
    && match.indices.every(index => other.indices.includes(index))
    && (other.indices.length > match.indices.length || i < at)));
}
