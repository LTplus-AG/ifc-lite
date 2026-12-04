/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The walking-line UP arrow of a stair flight in a plan (#12694).
 *
 * The direction is read from the flight's own vertices: the least-squares
 * gradient of height over plan position, which rises along the run whatever
 * the placement axes are. The arrow starts at the lowest tread on the flight's
 * centre line and points up the run; a flight that crosses the cut stops at the
 * cut height, a flight whose treads all lie above the cut gets none. A mesh
 * that does not rise along one run (landings only, a U or winding stair in one
 * mesh) gets no arrow rather than a wrong one.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Line2D, Point2D, SectionPlaneConfig } from '../types.js';
import { projectTo2D, vec3 } from '../math.js';
import { generateStairArrow } from './symbol-utils.js';
import type { PlanSymbol } from './opening-symbols.js';

const STAIR_TYPES = new Set(['ifcstairflight', 'ifcstair']);

/** Flatter than this (rise over run, about 6 degrees) is a landing, not a flight. */
const MIN_SLOPE = 0.1;
/** Share of the height variance the single run direction must explain. */
const MIN_FIT = 0.8;
/** Shortest arrow drawn, in metres. */
const MIN_LENGTH = 0.3;
/** Plan cell, in metres, of the walking-surface sampling. */
const CELL = 0.1;

/** Plan UP arrows for the `IfcStairFlight` and `IfcStair` meshes at a cardinal cut. */
export function buildStairArrowSymbols(meshes: readonly MeshData[], plane: SectionPlaneConfig): PlanSymbol[] {
  if (plane.axis !== 'y' || plane.customPlane || !Number.isFinite(plane.position)) return [];
  const groups = new Map<string, MeshData[]>();
  for (const mesh of meshes) {
    if (!STAIR_TYPES.has((mesh.ifcType ?? '').toLowerCase())) continue;
    const key = `${mesh.modelIndex ?? 0}:${mesh.expressId}`;
    const group = groups.get(key);
    if (group) group.push(mesh);
    else groups.set(key, [mesh]);
  }
  const symbols: PlanSymbol[] = [];
  for (const group of groups.values()) {
    const symbol = stairArrow(group, plane);
    if (symbol) symbols.push(symbol);
  }
  return symbols;
}

function stairArrow(group: readonly MeshData[], plane: SectionPlaneConfig): PlanSymbol | null {
  // Walking surface: the highest vertex in each 10 cm plan cell, so soffits and
  // stringer undersides do not pull the fit down.
  const cells = new Map<string, { x: number; y: number; h: number }>();
  for (const mesh of group) {
    const o = mesh.origin ?? [0, 0, 0];
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const world = vec3(p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]);
      if (!Number.isFinite(world.x + world.y + world.z)) continue;
      const q = projectTo2D(world, plane.axis, plane.flipped);
      const key = `${Math.round(q.x / CELL)}:${Math.round(q.y / CELL)}`;
      const cell = cells.get(key);
      if (!cell) cells.set(key, { x: q.x, y: q.y, h: world.y });
      else if (world.y > cell.h) { cell.x = q.x; cell.y = q.y; cell.h = world.y; }
    }
  }
  const points: Point2D[] = [];
  const heights: number[] = [];
  for (const { x, y, h } of cells.values()) { points.push({ x, y }); heights.push(h); }
  const n = points.length;
  if (n < 4) return null;
  let cx = 0, cy = 0, hm = 0;
  for (let i = 0; i < n; i++) { cx += points[i].x; cy += points[i].y; hm += heights[i]; }
  cx /= n; cy /= n; hm /= n;
  let sxx = 0, sxy = 0, syy = 0, sxh = 0, syh = 0, shh = 0, minH = Infinity;
  for (let i = 0; i < n; i++) {
    const x = points[i].x - cx, y = points[i].y - cy, h = heights[i] - hm;
    sxx += x * x; sxy += x * y; syy += y * y; sxh += x * h; syh += y * h; shh += h * h;
    if (heights[i] < minH) minH = heights[i];
  }
  if (minH >= plane.position) return null; // every tread is above the cut
  const det = sxx * syy - sxy * sxy;
  if (!(det > 1e-12) || !(shh > 0)) return null;
  const gx = (sxh * syy - syh * sxy) / det;
  const gy = (syh * sxx - sxh * sxy) / det;
  const slope = Math.hypot(gx, gy);
  if (slope < MIN_SLOPE || (gx * sxh + gy * syh) / shh < MIN_FIT) return null;

  const dir = { x: gx / slope, y: gy / slope };
  const side = { x: -dir.y, y: dir.x };
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  for (const q of points) {
    const s = (q.x - cx) * dir.x + (q.y - cy) * dir.y;
    const t = (q.x - cx) * side.x + (q.y - cy) * side.y;
    if (s < s0) s0 = s;
    if (s > s1) s1 = s;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  // Height along the run is hm + slope * s; the arrow stops where it reaches the cut.
  const sCut = (plane.position - hm) / slope;
  const sEnd = Math.min(s1, sCut);
  const length = sEnd - s0;
  if (!(length >= MIN_LENGTH)) return null;
  const tm = (t0 + t1) / 2;
  const at = (s: number): Point2D => ({ x: cx + s * dir.x + tm * side.x, y: cy + s * dir.y + tm * side.y });
  const start = at(s0);
  const tip = at(sEnd);
  const head = Math.min(0.3, Math.max(0.1, length * 0.15));
  const back = at(sEnd - head);
  const wing = (sign: number): Line2D => ({
    start: tip,
    end: { x: back.x + sign * side.x * head * 0.5, y: back.y + sign * side.y * head * 0.5 },
  });
  const first = group[0];
  return {
    kind: 'stair-arrow',
    entityId: first.expressId,
    ifcType: first.ifcType ?? 'IfcStairFlight',
    modelIndex: first.modelIndex ?? 0,
    lines: [{ start, end: tip }, wing(1), wing(-1)],
    symbol: { ...generateStairArrow(start, 'up', length, Math.atan2(dir.y, dir.x)), entityId: first.expressId },
  };
}
