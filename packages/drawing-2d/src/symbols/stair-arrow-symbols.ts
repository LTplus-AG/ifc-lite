/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The walking-line UP arrow of a stair flight in a plan (#12694).
 *
 * The direction is read from the flight's own vertices: the least-squares
 * gradient of height over plan position, which rises along the run whatever
 * the placement axes are. The arrow runs up the flight's centre line over the
 * treads the plan draws, stopping at the cut.
 * A flight whose treads all lie above the cut gets none, and so does a mesh
 * whose height does not follow one run (landings only, a U or winding stair in
 * one mesh). A landing in the flight's mesh up to about half the run long is
 * trimmed off; a longer one leaves the flight without an arrow. Not handled: an
 * L flight in one mesh whose height rises evenly along the diagonal reads as one
 * run. Only a plan looking down gets arrows.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds2D, Line2D, Point2D, SectionPlaneConfig } from '../types.js';
import { boundsCenter, boundsEmpty, projectTo2D, vec3 } from '../math.js';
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

// Plan position of a world point, as `projectTo2D` gives it for an unflipped y cut.
const EX = projectTo2D(vec3(1, 0, 0), 'y', false);
const EZ = projectTo2D(vec3(0, 0, 1), 'y', false);

interface Cell { x: number; y: number; h: number }

/** A drawn stair element: its plan box and height range, and its arrow when it has one. */
interface DrawnStair { isFlight: boolean; box: Bounds2D; minH: number; maxH: number; arrow: PlanSymbol | null }

/** A stair body covers a flight when the flight's plan box centre lies inside it and their heights overlap. */
function covers(stair: DrawnStair, flight: DrawnStair): boolean {
  const c = boundsCenter(flight.box);
  return c.x >= stair.box.min.x && c.x <= stair.box.max.x && c.y >= stair.box.min.y && c.y <= stair.box.max.y
    && flight.minH < stair.maxH && stair.minH < flight.maxH;
}

/** Whether a plane gets stair arrows: a cardinal plan cut looking down. */
export function isStairArrowPlane(plane: SectionPlaneConfig): boolean {
  return plane.axis === 'y' && !plane.customPlane && !plane.flipped && Number.isFinite(plane.position);
}

/** Plan box of an element's drawn linework, `undefined` when the plan does not draw it. */
export type DrawnBox = (modelIndex: number, entityId: number) => Bounds2D | undefined;

/**
 * Plan UP arrows for the `IfcStairFlight` and `IfcStair` meshes at a cardinal cut looking
 * down, each spanning only the treads inside its body's `drawnBox`. An `IfcStair` that
 * covers a drawn flight adds no arrow of its own, whether or not the flight has one.
 */
export function buildStairArrowSymbols(meshes: readonly MeshData[], plane: SectionPlaneConfig, drawnBox: DrawnBox): PlanSymbol[] {
  if (!isStairArrowPlane(plane)) return [];
  const groups = groupByEntity(meshes, (mesh) => STAIR_TYPES.has((mesh.ifcType ?? '').toLowerCase()));
  const stairs: DrawnStair[] = [];
  for (const group of groups.values()) {
    const stair = drawnStair(group, plane, drawnBox);
    if (stair) stairs.push(stair);
  }
  const flights = stairs.filter((a) => a.isFlight);
  const symbols: PlanSymbol[] = [];
  for (const a of stairs) if (a.arrow && (a.isFlight || !flights.some((f) => covers(a, f)))) symbols.push(a.arrow);
  return symbols;
}

function drawnStair(group: readonly MeshData[], plane: SectionPlaneConfig, drawnBox: DrawnBox): DrawnStair | null {
  const first = group[0];
  const drawn = drawnBox(first.modelIndex ?? 0, first.expressId);
  if (!drawn) return null;
  // Walking surface: the highest vertex in each 10 cm plan cell, so soffits and
  // stringer undersides do not pull the fit down.
  const cells = new Map<number, Cell>();
  for (const mesh of group) {
    const o = mesh.origin ?? [0, 0, 0];
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const wx = p[i] + o[0], h = p[i + 1] + o[1], wz = p[i + 2] + o[2];
      if (!Number.isFinite(wx + h + wz)) continue;
      const x = wx * EX.x + wz * EZ.x, y = wx * EX.y + wz * EZ.y;
      const key = Math.round(x / CELL) * 2 ** 26 + Math.round(y / CELL);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { x, y, h });
      else if (h > cell.h) { cell.x = x; cell.y = y; cell.h = h; }
    }
  }
  const points = [...cells.values()];
  if (points.length === 0) return null;
  let minH = Infinity, maxH = -Infinity;
  const box = boundsEmpty();
  for (const q of points) {
    minH = Math.min(minH, q.h); maxH = Math.max(maxH, q.h);
    box.min.x = Math.min(box.min.x, q.x); box.min.y = Math.min(box.min.y, q.y);
    box.max.x = Math.max(box.max.x, q.x); box.max.y = Math.max(box.max.y, q.y);
  }
  const ifcType = first.ifcType ?? 'IfcStairFlight';
  const arrow = minH < plane.position ? walkingArrow(points, plane.position, drawn) : null; // none when every tread is above the cut
  return {
    isFlight: ifcType.toLowerCase() === 'ifcstairflight',
    box,
    minH,
    maxH,
    arrow: arrow && {
      kind: 'stair-arrow',
      entityId: first.expressId,
      ifcType,
      modelIndex: first.modelIndex ?? 0,
      lines: arrow.lines,
      symbol: { ...generateStairArrow(arrow.lines[0].start, 'up', arrow.length, arrow.angle), entityId: first.expressId },
    },
  };
}

/** The arrow up the run of a walking surface, over the drawn treads below the cut, or `null`. */
function walkingArrow(points: readonly Cell[], cut: number, drawn: Bounds2D): { lines: Line2D[]; length: number; angle: number } | null {
  const n = points.length;
  if (n < 4) return null;
  let cx = 0, cy = 0, hm = 0;
  for (const q of points) { cx += q.x; cy += q.y; hm += q.h; }
  cx /= n; cy /= n; hm /= n;
  let sxx = 0, sxy = 0, syy = 0, sxh = 0, syh = 0, shh = 0;
  for (const q of points) {
    const x = q.x - cx, y = q.y - cy, h = q.h - hm;
    sxx += x * x; sxy += x * y; syy += y * y; sxh += x * h; syh += y * h; shh += h * h;
  }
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
    if (Math.abs(q.h - hm - slope * s) > ON_RUN) continue; // a landing, not a tread
    const t = (q.x - cx) * side.x + (q.y - cy) * side.y;
    if (s < s0) s0 = s;
    if (s > s1) s1 = s;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  // The drawn linework's extent along the run: its box centre, plus or minus the box's reach along dir.
  const dc = boundsCenter(drawn);
  const dMid = (dc.x - cx) * dir.x + (dc.y - cy) * dir.y;
  const reach = (Math.abs(dir.x) * (drawn.max.x - drawn.min.x) + Math.abs(dir.y) * (drawn.max.y - drawn.min.y)) / 2;
  // Height along the run is hm + slope * s; the arrow spans the drawn treads up to the cut.
  const sStart = Math.max(s0, dMid - reach);
  const sEnd = Math.min(s1, dMid + reach, (cut - hm) / slope);
  const length = sEnd - sStart;
  if (!(length >= MIN_LENGTH)) return null;
  const tm = (t0 + t1) / 2;
  const at = (s: number): Point2D => ({ x: cx + s * dir.x + tm * side.x, y: cy + s * dir.y + tm * side.y });
  const tip = at(sEnd);
  const head = Math.min(0.3, Math.max(0.1, length * 0.15));
  const back = at(sEnd - head);
  const wing = (sign: number): Line2D => ({
    start: tip,
    end: { x: back.x + sign * side.x * head * 0.5, y: back.y + sign * side.y * head * 0.5 },
  });
  return { lines: [{ start: at(sStart), end: tip }, wing(1), wing(-1)], length, angle: Math.atan2(dir.y, dir.x) };
}
