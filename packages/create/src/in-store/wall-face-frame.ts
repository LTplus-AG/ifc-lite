/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toNativeLength, type HostAnchor } from './anchor.js';
import { clip, FLUSH, MAX_POINTS, NOISE, profileOf, type PlanRing } from './wall-profile.js';
import { crossesReveal, sliceAt } from './wall-slice.js';

type XY = readonly [number, number];
type Rings = readonly PlanRing[];
/** Host-local metres at the pointer, before snapping. The face normal is
 * optional in plan, where there is no ray intersection. */
export interface WallFace {
  point: XY;
  normal?: XY;
}
export interface FaceRequest {
  WallFace?: WallFace;
  Offset?: number;
  Width: number;
  Height: number;
  Sill?: number;
}
export interface WallFrame {
  /** Unit tangent and centre of the vertical cutting plane, in host units. */
  axis: XY;
  centre: XY;
  thickness: number;
  offset: number;
}
export const outsideWall = "It doesn't fit in this wall: change its offset or sill";
const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const minus = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const unit = ([x, y]: XY): XY => {
  const length = Math.hypot(x, y);
  return [x / length, y / length];
};
export const across = ([x, y]: XY): XY => [-y, x];
export const along = (p: XY, u: XY, distance: number): XY => [p[0] + u[0] * distance, p[1] + u[1] * distance];

/** At an arc vertex average the two facet tangents. Interpolate between
 * vertices, leaving real corners and planar faces sharp. */
function tangent(ring: PlanRing, i: number, t: number): XY {
  const n = ring.length;
  const edge = (j: number) => unit(minus(ring[(j + 1) % n], ring[j % n]));
  const u = edge(i), before = edge(i + n - 1), after = edge(i + 1);
  const smooth = (v: XY) => dot(u, v) > 0.94 ? v : u;
  return unit(along(along(u, smooth(before), 1 - t), smooth(after), t));
}

function direction(rings: Rings, point: XY | undefined, normal: XY | undefined, tiny: number): XY | null {
  let best = Infinity, axis: XY | undefined, longestX = 0;
  const aim = normal && Math.hypot(...normal) > 1e-7 ? unit(normal) : null;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], d = minus(ring[(i + 1) % ring.length], a), length = Math.hypot(...d);
    if (length <= tiny) continue;
    const u = unit(d);
    if (Math.abs(d[1]) <= tiny) longestX = Math.max(length, longestX);
    const t = point ? Math.max(0, Math.min(1, dot(minus(point, a), u) / length)) : 0;
    const distance = point ? Math.hypot(...minus(point, along(a, d, t))) : -length;
    // A ray hitting the short face of a square or the return at a corner
    // disambiguates coincident edges. Never use a snapped neighbour's normal.
    const score = distance + (aim ? Math.abs(dot(u, aim)) * tiny * 100 : 0);
    if (score >= best) continue;
    best = score;
    axis = point && !aim ? tangent(ring, i, t) : u;
  }
  if (!axis) return null;
  if (!point && rings.length > 2) return null;
  if (!point && longestX && (longestX >= -best / 2 || rings.some(r => r.length > 4))) return null;
  // Use the same sense from either face. With only a scalar offset, follow
  // the wall away from its placement origin.
  const flip = point ? axis[0] < -1e-10 || (Math.abs(axis[0]) <= 1e-10 && axis[1] < 0)
    : rings[0].reduce((sum, p) => sum + dot(p, axis!), 0) < 0;
  return flip ? [-axis[0], -axis[1]] : axis;
}

/** In tangent coordinates, each linear stretch attains its extreme depth
 * at an endpoint. Follow only the piece under the cursor, so a distant
 * return of a U or the far side of a circle cannot set the cut depth. */
function section(rings: Rings, origin: XY, u: XY, half: number, metre: number): XY | null {
  const v = across(u), tiny = NOISE * metre;
  const rotated = rings.map(r => r.map((p): XY => {
    const d = minus(p, origin);
    return [dot(d, u), dot(d, v)];
  }));
  const profile = profileOf(rotated, metre);
  if (!profile) return null;
  let lo = Infinity, hi = -Infinity, end = -half;
  let previous: XY | undefined;
  const distance = ([a, b]: XY) => Math.max(0, a, -b);
  for (const stretch of profile.stretches) {
    const part = clip(stretch, -half, half, tiny);
    if (!part) continue;
    if (part.x[0] - end > tiny) return null; // overhang or existing hole
    const { at: [a, b] } = part.parts.reduce((p, q) => distance(p.at[0]) <= distance(q.at[0]) ? p : q);
    if (previous && Math.max(Math.abs(previous[0] - a[0]), Math.abs(previous[1] - a[1])) > FLUSH * metre) return null;
    lo = Math.min(lo, a[0], b[0]);
    hi = Math.max(hi, a[1], b[1]);
    previous = b;
    end = part.x[1];
  }
  return end >= half - tiny && hi > lo ? [lo, hi] : null;
}

/** Shared by the ghost, the opening writer and hosted edits. Null selects
 * the original host-X builder for an ordinary axis wall or an unknown body.
 * 'outside' means the chosen face stops inside the proposed cut. */
export function wallFaceFrame(host: HostAnchor, request: FaceRequest, retainedAxis?: XY): WallFrame | 'outside' | null {
  const mesh = host.wallMesh;
  // IfcIndexedPolyCurve can close the outline by repeating its first point.
  // Do not count that point as another corner or use its zero-length edge.
  if (!mesh && (!host.hostOutlines || host.hostOutlines.length > 2)) return null;
  const base = mesh?.rings ?? (host.hostOutlines ?? []).map(ring => {
    const last = ring.at(-1);
    return last && last[0] === ring[0][0] && last[1] === ring[0][1] ? ring.slice(0, -1) : ring;
  });
  if (!mesh && base.some(ring => ring.length !== 4)) return null;
  const native = (v: number) => toNativeLength(host, v);
  const metre = native(1), tiny = NOISE * metre;
  const sill = native(request.Sill ?? 0), height = native(request.Height), half = native(request.Width) / 2;
  const pick = request.WallFace;
  if (pick && (!pick.point.every(Number.isFinite) || (pick.normal && !pick.normal.every(Number.isFinite)))) {
    throw new Error('Wall face point and normal must be finite');
  }
  const point: XY | undefined = pick && [native(pick.point[0]), native(pick.point[1])];
  const levels: Rings[] = [];
  if (mesh?.meshes.length) {
    const inset = Math.min(tiny / 100, height / 4);
    for (const z of [sill + height / 2, sill + inset, sill + height - inset]) {
      const rings = [...base];
      for (const shell of mesh.meshes) {
        const slice = sliceAt(shell, z, tiny);
        if (!slice) return 'outside';
        rings.push(...slice);
      }
      if (!rings.length) return 'outside';
      levels.push(rings);
    }
  } else levels.push(base);
  if (levels.some(rings => rings.reduce((n, r) => n + r.length, 0) > MAX_POINTS)) return null;
  // Without a side-face hit, a rectangular wall's end cap is not a new
  // direction. Keep the conventional clamp on plain host-X walls.
  if (!mesh?.meshes.length && !pick?.normal && base.length === 1 && base[0].length === 4) {
    const lengths = base[0].map((p, i) => minus(base[0][(i + 1) % 4], p));
    const longest = lengths.reduce((a, b) => Math.hypot(...a) >= Math.hypot(...b) ? a : b);
    if (Math.abs(longest[1]) <= tiny && Math.hypot(...longest) > 2 * Math.min(...lengths.map(d => Math.hypot(...d)))) return null;
  }
  // A resize has no new pick. The cut centre on a curve is between the
  // faces, where the nearest facet may differ from the originally picked one.
  const u = retainedAxis ?? direction(levels[0], point, pick?.normal, tiny);
  if (!u) return null;
  if (!mesh?.meshes.length && Math.abs(u[1]) < 1e-12) {
    if (!point || !mesh || base.every(r => r.length === 4)) return null;
    // Keep the existing section and its diagnostics where host X is unambiguous.
    if (!pick?.normal && profileOf(base, metre)?.stretches.every(s => s.parts.length === 1)) return null;
  }
  if (!point && request.Offset === undefined) return null;
  const offset = request.Offset === undefined ? dot(point!, u) : native(request.Offset);
  const origin = point ? along(point, u, offset - dot(point, u)) : along([0, 0], u, offset);
  let low = Infinity, high = -Infinity;
  for (const rings of levels) {
    const band = section(rings, origin, u, half, metre);
    if (!band) return 'outside';
    low = Math.min(low, band[0]);
    high = Math.max(high, band[1]);
  }
  if (mesh?.meshes.some(shell => crossesReveal(shell, origin, u, half, low, high, sill, sill + height, tiny))) return 'outside';
  return { axis: u, offset, centre: along(origin, across(u), (low + high) / 2), thickness: high - low };
}
