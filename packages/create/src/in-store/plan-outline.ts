/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A body's outline in plan, one ring per extruded solid (#15251). A profile's
 * bounds can do with its points in any order; an outline needs the order in which
 * the curve runs through them, and must know of every hole. Where that is not
 * certain there is no outline, and only the bounds are known. The outlines of a
 * mesh are read in mesh-outline.ts.
 */

import { num, refId, type GeometryEntityReader, type Vec3 } from './host-geometry-frame.js';

export type Point2 = [number, number];

/** The outlines met while reading a body; not `complete` once a part of it has none. */
export interface PlanOutlines {
  rings: Point2[][];
  complete: boolean;
  /** How much of its meshes was read, each counted as often as the body has it. */
  meshPoints: number;
  meshFaces: number;
  levelSides: number;
}

/** The most an arc turns between two points of its outline, and leaves their chord, as a part of its size. */
const ARC_STEP = Math.PI / 36, ARC_SAG = 1e-4;
/** An arc that needs more points than this is not one a building has. */
const MAX_ARC_POINTS = 2000;
/** No outline is read further than this, however often its segments name a point. */
const MAX_RING_POINTS = 50_000;

/**
 * Points after `a` up to `c` along the circle through `a`, `b` and `c`, or null for a circle beyond reason. They run on
 * its chords, or on its tangents where it bulges out of a ring that turns `turn` (1 to the left, -1 to the right): so
 * the ring holds all of the wall, and a cut as deep as the ring leaves nothing of it. Where the arc turns back along x
 * or y the line touches it, so the ring's bounds are those of the arc itself.
 */
function arcPoints(a: Point2, b: Point2, c: Point2, turn: number): Point2[] | null {
  const [bx, by, cx, cy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]];
  const d = 2 * (bx * cy - by * cx), bb = bx * bx + by * by, cc = cx * cx + cy * cy;
  if (Math.abs(d) <= 1e-9 * Math.max(bb, cc)) return [b, c]; // the three lie on a line
  const o: Point2 = [a[0] + (cy * bb - by * cc) / d, a[1] + (bx * cc - cx * bb) / d];
  const radius = Math.hypot(a[0] - o[0], a[1] - o[1]);
  const angle = (p: Point2) => Math.atan2(p[1] - o[1], p[0] - o[0]);
  const full = 2 * Math.PI, start = angle(a), sense = d > 0 ? 1 : -1;
  const sweep = ((sense * (angle(c) - start)) % full + full) % full;
  const sag = ARC_SAG * Math.sqrt(Math.max(bb, cc));
  const steps = Math.max(2, Math.ceil(sweep / Math.min(ARC_STEP, 2 * Math.acos(Math.max(0, 1 - sag / radius)))));
  if (!(steps <= MAX_ARC_POINTS)) return null;
  // How far along the arc the points lie: evenly, and where the circle turns back.
  const quarter = Math.PI / 2, first = sense * start;
  const along = Array.from({ length: steps - 1 }, (_, i) => (sweep * (i + 1)) / steps);
  for (let q = Math.ceil(first / quarter); q * quarter < first + sweep; q++) along.push(q * quarter - first);
  const stops = [0, ...along.sort((p, q) => p - q), sweep];
  const on = (t: number, r: number): Point2 => [o[0] + r * Math.cos(start + sense * t), o[1] + r * Math.sin(start + sense * t)];
  const line = sense === turn
    ? stops.slice(1).map((t, i) => on((stops[i] + t) / 2, radius / Math.cos((t - stops[i]) / 2)))
    : stops.slice(1, -1).map((t) => on(t, radius));
  return [...line, c];
}

/** Which way a ring turns: 1 to the left, -1 to the right. */
const turnOf = (ring: readonly Point2[]): number => Math.sign(ring.reduce((sum, [x, y], i) => {
  const [nx, ny] = ring[(i + 1) % ring.length];
  return sum + (x - ring[0][0]) * (ny - ring[0][1]) - (nx - ring[0][0]) * (y - ring[0][1]);
}, 0));

/** The points of an IfcIndexedPolyCurve in the order of its Segments, arcs as short lines; see {@link arcPoints} for `turn`. */
function alongSegments(points: readonly Point2[], segments: readonly unknown[], turn = 0): Point2[] | null {
  const ring: Point2[] = [];
  for (const segment of segments) {
    // Read from a file as [type, indices], written in this session as { typed: { type, value } }.
    const typed = (segment as { typed?: { type?: unknown; value?: unknown } } | null)?.typed;
    const [name, indices] = Array.isArray(segment) ? segment : [typed?.type, typed?.value];
    if (typeof name !== 'string' || !Array.isArray(indices) || ring.length + indices.length > MAX_RING_POINTS) return null;
    const type = name.toUpperCase();
    const at = indices.map((index) => { const i = num(index); return i === null ? undefined : points[i - 1]; });
    if (at.length < 2 || at.some((p) => p === undefined)) return null;
    const own = at as Point2[];
    const last = ring.at(-1);
    if (!last) ring.push(own[0]);
    else if (last[0] !== own[0][0] || last[1] !== own[0][1]) return null; // not one curve
    if (type === 'IFCLINEINDEX') for (let i = 1; i < own.length; i++) ring.push(own[i]);
    else if (type === 'IFCARCINDEX' && own.length === 3) {
      const arc = arcPoints(own[0], own[1], own[2], turn);
      if (!arc) return null;
      for (const p of arc) ring.push(p);
    } else return null;
  }
  return ring.length >= 3 ? ring : null;
}

/** The outline of a profile whose `points` are known, or null when it has holes or its order cannot be read. */
export function profileRing(reader: GeometryEntityReader, profileId: number, points: Point2[]): Point2[] | null {
  const profile = reader.entity(profileId);
  const type = profile?.type.toUpperCase();
  if (!profile || type === 'IFCRECTANGLEHOLLOWPROFILEDEF' || type === 'IFCCIRCLEPROFILEDEF' || type === 'IFCCIRCLEHOLLOWPROFILEDEF') return null;
  if (type === 'IFCARBITRARYPROFILEDEFWITHVOIDS' && !(Array.isArray(profile.attributes[3]) && profile.attributes[3].length === 0)) return null;
  if (type !== 'IFCARBITRARYCLOSEDPROFILEDEF' && type !== 'IFCARBITRARYPROFILEDEFWITHVOIDS') return points;
  const curveId = refId(profile.attributes[2]), curve = curveId === null ? null : reader.entity(curveId);
  if (curve?.type.toUpperCase() !== 'IFCINDEXEDPOLYCURVE') return points;
  const segments = curve.attributes[1];
  if (segments === null || segments === undefined) return points;
  const chords = Array.isArray(segments) ? alongSegments(points, segments) : null;
  return chords && alongSegments(points, segments as unknown[], turnOf(chords));
}

/** Add the outline of one solid whose `points` hold each outline point at the bottom, then at the top. */
export function addOutline(outlines: PlanOutlines, points: readonly Vec3[]): void {
  const upright = points.length > 0 && points.every((p, i) => {
    const q = points[i ^ 1];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) <= 1e-6 * Math.abs(p[2] - q[2]);
  }) && points.every((p, i) => Math.abs(p[2] - points[i % 2][2]) <= 1e-6 * Math.abs(points[0][2] - points[1][2]));
  if (upright) outlines.rings.push(points.filter((_, i) => i % 2 === 0).map(([x, y]) => [x, y]));
  else outlines.complete = false;
}
