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
 * cut height, a flight whose treads all lie above the cut, or below the
 * projection depth, gets none. A mesh whose height does not follow one run
 * (landings only, a U or winding stair in one mesh) gets no arrow. A landing in
 * the same mesh as the flight is trimmed off the arrow. Not handled: an L flight
 * in one mesh whose height rises evenly along the diagonal reads as one run.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds2D, Line2D, Point2D, SectionPlaneConfig } from '../types.js';
import { boundsCenter, projectTo2D, vec3 } from '../math.js';
import { generateStairArrow } from './symbol-utils.js';
import type { PlanSymbol } from './opening-symbols.js';
import { groupByEntity } from './entity-groups.js';

const STAIR_TYPES = new Set(['ifcstairflight', 'ifcstair']);

/** Flatter than this (rise over run, about 6 degrees) is a landing, not a flight. */
const MIN_SLOPE = 0.1;
/** Share of the height variance the single run direction must explain. */
const MIN_FIT = 0.8;
/** Shortest arrow drawn, in metres. */
const MIN_LENGTH = 0.3;
/** Plan cell, in metres, of the walking-surface sampling. */
const CELL = 0.1;
/** A cell further than this from the fitted rise, in metres, is off the run (a landing). */
const ON_RUN = 0.25;

interface StairArrow { symbol: PlanSymbol; isFlight: boolean; box: Bounds2D }

/** A stair body counts as covering a flight when the flight's plan box centre lies inside it. */
function covers(stair: Bounds2D, flight: Bounds2D): boolean {
  const c = boundsCenter(flight);
  return c.x >= stair.min.x && c.x <= stair.max.x && c.y >= stair.min.y && c.y <= stair.max.y;
}

/**
 * Plan UP arrows for the `IfcStairFlight` and `IfcStair` meshes at a cardinal cut, for
 * flights reaching within `belowDepth` of it. An `IfcStair` whose plan box covers a flight's
 * centre adds no second arrow.
 */
export function buildStairArrowSymbols(meshes: readonly MeshData[], plane: SectionPlaneConfig, belowDepth: number): PlanSymbol[] {
  if (plane.axis !== 'y' || plane.customPlane || !Number.isFinite(plane.position)) return [];
  const groups = groupByEntity(meshes, (mesh) => STAIR_TYPES.has((mesh.ifcType ?? '').toLowerCase()));
  const arrows: StairArrow[] = [];
  for (const group of groups.values()) {
    const arrow = stairArrow(group, plane, belowDepth);
    if (arrow) arrows.push(arrow);
  }
  const flights = arrows.filter((a) => a.isFlight);
  return arrows.filter((a) => a.isFlight || !flights.some((f) => covers(a.box, f.box))).map((a) => a.symbol);
}

function stairArrow(group: readonly MeshData[], plane: SectionPlaneConfig, belowDepth: number): StairArrow | null {
  // Walking surface: the highest vertex in each 10 cm plan cell, so soffits and
  // stringer undersides do not pull the fit down.
  // Plan position of a world point, as `projectTo2D` gives it for a cardinal y cut.
  const ex = projectTo2D(vec3(1, 0, 0), 'y', plane.flipped);
  const ez = projectTo2D(vec3(0, 0, 1), 'y', plane.flipped);
  const cells = new Map<number, { x: number; y: number; h: number }>();
  for (const mesh of group) {
    const o = mesh.origin ?? [0, 0, 0];
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const wx = p[i] + o[0], h = p[i + 1] + o[1], wz = p[i + 2] + o[2];
      if (!Number.isFinite(wx + h + wz)) continue;
      const x = wx * ex.x + wz * ez.x, y = wx * ex.y + wz * ez.y;
      const key = Math.round(x / CELL) * 2 ** 26 + Math.round(y / CELL);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { x, y, h });
      else if (h > cell.h) { cell.x = x; cell.y = y; cell.h = h; }
    }
  }
  const points = [...cells.values()];
  const n = points.length;
  if (n < 4) return null;
  let cx = 0, cy = 0, hm = 0;
  for (const q of points) { cx += q.x; cy += q.y; hm += q.h; }
  cx /= n; cy /= n; hm /= n;
  let sxx = 0, sxy = 0, syy = 0, sxh = 0, syh = 0, shh = 0, minH = Infinity, maxH = -Infinity;
  for (const q of points) {
    const x = q.x - cx, y = q.y - cy, h = q.h - hm;
    sxx += x * x; sxy += x * y; syy += y * y; sxh += x * h; syh += y * h; shh += h * h;
    if (q.h < minH) minH = q.h;
    if (q.h > maxH) maxH = q.h;
  }
  // Every tread above the cut, or the whole flight below the projected depth.
  if (minH >= plane.position || maxH < plane.position - belowDepth) return null;
  const det = sxx * syy - sxy * sxy;
  if (!(det > 1e-12) || !(shh > 0)) return null;
  const gx = (sxh * syy - syh * sxy) / det;
  const gy = (syh * sxx - sxh * sxy) / det;
  const slope = Math.hypot(gx, gy);
  if (slope < MIN_SLOPE || (gx * sxh + gy * syh) / shh < MIN_FIT) return null;

  const dir = { x: gx / slope, y: gy / slope };
  const side = { x: -dir.y, y: dir.x };
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of points) {
    x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
    const s = (q.x - cx) * dir.x + (q.y - cy) * dir.y;
    if (Math.abs(q.h - hm - slope * s) > ON_RUN) continue; // a landing, not a tread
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
  const ifcType = first.ifcType ?? 'IfcStairFlight';
  return {
    isFlight: ifcType.toLowerCase() === 'ifcstairflight',
    box: { min: { x: x0, y: y0 }, max: { x: x1, y: y1 } },
    symbol: {
      kind: 'stair-arrow',
      entityId: first.expressId,
      ifcType,
      modelIndex: first.modelIndex ?? 0,
      lines: [{ start, end: tip }, wing(1), wing(-1)],
      symbol: { ...generateStairArrow(start, 'up', length, Math.atan2(dir.y, dir.x)), entityId: first.expressId },
    },
  };
}
