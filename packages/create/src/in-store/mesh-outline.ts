/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The outlines in plan of a body stored as a mesh (#15254), read from its faces:
 * the edges that only one of the upward-facing faces uses. The points alone do not
 * tell a rectangular wall with a point in the middle of its top from an L-shaped one.
 *
 * Only a closed mesh of level and upright faces has outlines. Any other one, or one
 * with a shaft through it, has none, and then only its bounds are known. Over a closed
 * mesh each plan point lies under as many upward faces as rings run around it, so the
 * rings together cover the body exactly, also where one face lies above another.
 *
 * Closed means that each edge has one face on either side. That its directions balance
 * is not enough: they also do where every face of an open mesh is there twice, once each
 * way round. Bodies that run through each other, and level sheets without thickness, are
 * left to mesh-columns.ts. An upright sheet has no level face and leaves no ring.
 */

import { num, refId, type GeometryEntityReader, type Vec3 } from './host-geometry-frame.js';
import { isOneBody, leftOf, MAX_LEVEL_SIDES, type LevelSide } from './mesh-columns.js';
import type { PlanOutlines, Point2 } from './plan-outline.js';
import { MAX_POINTS } from './wall-profile.js';

/** A face as positions in the point list of its mesh: the loop around it, then those around its holes. */
export type MeshFace = readonly (readonly number[])[];

/** A wall whose meshes have more faces or points than this together is left to its bounds. A mesh that is there several times counts each time. */
const MAX_FACES = 20_000;
/** Points this close are one, as a part of the size of the mesh. */
const NEAR = 1e-7;

/** The faces of an IfcTriangulatedFaceSet or IfcPolygonalFaceSet with `count` points, or null when one cannot be read. */
export function faceSetFaces(reader: GeometryEntityReader, attrs: readonly unknown[], polygonal: boolean, count: number): MeshFace[] | null {
  const listed = attrs[polygonal ? 2 : 3], remap = attrs[polygonal ? 3 : 4];
  if (!Array.isArray(listed) || listed.length > MAX_FACES || count > MAX_FACES) return null;
  // The first release of IFC4 had a list of lists here, NormalIndex, which does not renumber the points.
  const pnIndex = Array.isArray(remap) && !remap.some(Array.isArray) ? remap : null;
  const position = (value: unknown): number => {
    const index = num(value), point = pnIndex && index !== null ? num(pnIndex[index - 1]) : index;
    return point !== null && Number.isInteger(point) && point >= 1 && point <= count ? point - 1 : -1;
  };
  const faces: MeshFace[] = [];
  let corners = 0;
  for (const entry of listed) {
    let loops: unknown[] = [entry];
    if (polygonal) {
      const id = refId(entry), face = id === null ? null : reader.entity(id);
      const holes = face?.type.toUpperCase() === 'IFCINDEXEDPOLYGONALFACEWITHVOIDS' ? face.attributes[1] : [];
      if (!face || !Array.isArray(holes)) return null;
      loops = [face.attributes[0], ...holes];
    }
    const read: number[][] = [];
    for (const loop of loops) {
      if (!Array.isArray(loop) || loop.length < 3 || (corners += loop.length) > 4 * MAX_FACES) return null;
      const own = loop.map(position);
      if (own.includes(-1)) return null;
      read.push(own);
    }
    faces.push(read);
  }
  return faces;
}

/** For each point the first one that is at the same place in plan. */
function placesOf(points: readonly Vec3[], near: number): number[] {
  const cells = new Map<string, number[]>(), size = 4 * near;
  const cellsAt = (v: number): number[] => [...new Set([Math.floor((v - near) / size), Math.floor((v + near) / size)])];
  return points.map(([x, y], i) => {
    for (const cx of cellsAt(x)) for (const cy of cellsAt(y)) {
      const known = cells.get(`${cx},${cy}`)?.find((j) => Math.hypot(points[j][0] - x, points[j][1] - y) <= near);
      if (known !== undefined) return known;
    }
    const home = `${Math.floor(x / size)},${Math.floor(y / size)}`, own = cells.get(home);
    if (own) own.push(i); else cells.set(home, [i]);
    return i;
  });
}

/** For each point the lowest one that is at the same height. */
function levelsOf(points: readonly Vec3[], near: number): number[] {
  const levels = new Array<number>(points.length);
  let base = -1;
  for (const i of points.map((_, k) => k).sort((a, b) => points[a][2] - points[b][2])) {
    if (base < 0 || points[i][2] - points[base][2] > near) base = i;
    levels[i] = base;
  }
  return levels;
}

/** Edges met in one direction more often than in the other, as `from * count + to`, and how much more often. */
type OpenEdges = Map<number, number>;

function addLoop(edges: OpenEdges, loop: readonly number[], count: number): void {
  for (const [i, a] of loop.entries()) {
    const b = loop[(i + 1) % loop.length];
    if (a === b) continue;
    const back = b * count + a, open = edges.get(back);
    if (open === undefined) edges.set(a * count + b, (edges.get(a * count + b) ?? 0) + 1);
    else if (open === 1) edges.delete(back);
    else edges.set(back, open - 1);
  }
}

/** Twice the area a loop encloses, along each axis; measured from its first point, so that far coordinates lose no digits. */
function normalOf(points: readonly Vec3[], loop: readonly number[]): Vec3 {
  const o = points[loop[0]], sum: Vec3 = [0, 0, 0];
  for (const [i, a] of loop.entries()) {
    const [ax, ay, az] = points[a].map((v, k) => v - o[k]), [bx, by, bz] = points[loop[(i + 1) % loop.length]].map((v, k) => v - o[k]);
    sum[0] += ay * bz - az * by;
    sum[1] += az * bx - ax * bz;
    sum[2] += ax * by - ay * bx;
  }
  return sum;
}

/**
 * Whether each edge of the faces, already as corners, is used once in each direction, and each piece that hangs together
 * by its edges has one of the `level` faces. A face may run along an edge and back again, to a hole in it.
 */
function isClosed(faces: readonly MeshFace[], level: ReadonlySet<number>, count: number): boolean {
  const used = new Map<number, number>(); // the face on the left of each edge
  for (const [face, loops] of faces.entries()) {
    const own: OpenEdges = new Map();
    for (const loop of loops) addLoop(own, loop, count);
    for (const [edge, times] of own) {
      if (times > 1 || used.has(edge)) return false;
      used.set(edge, face);
    }
  }
  const joined = faces.map((_, face) => face);
  const pieceOf = (face: number): number => {
    while (joined[face] !== face) face = joined[face] = joined[joined[face]];
    return face;
  };
  for (const [edge, face] of used) {
    const other = used.get((edge % count) * count + Math.floor(edge / count));
    if (other === undefined) return false;
    joined[pieceOf(face)] = pieceOf(other);
  }
  const solid = new Set([...level].map(pieceOf));
  return used.size > 0 && [...used.values()].every((face) => solid.has(pieceOf(face)));
}

/** The open edges as rings that pass no point twice, or null if they do not close. */
function ringsOf(edges: OpenEdges, count: number): number[][] | null {
  const next = new Map<number, number[]>();
  for (const [edge, times] of edges) {
    const from = Math.floor(edge / count), to = next.get(from) ?? [];
    for (let i = 0; i < times; i++) to.push(edge % count);
    next.set(from, to);
  }
  const rings: number[][] = [];
  for (const [start, left] of next) while (left.length > 0) {
    const path = [start], at = new Map([[start, 0]]);
    while (path.length > 0) {
      const to = next.get(path[path.length - 1])?.pop();
      if (to === undefined) return null;
      const seen = at.get(to);
      if (seen !== undefined) {
        const ring = path.splice(seen);
        for (const p of ring) at.delete(p);
        rings.push(ring);
        if (path.length === 0) break;
      }
      at.set(to, path.length);
      path.push(to);
    }
  }
  return rings;
}

type Side = readonly [Point2, Point2];
const sides = (ring: readonly Point2[]): Side[] => ring.map((a, i) => [a, ring[(i + 1) % ring.length]] as const);

/** Areas below this are rounding, for an outline that long. */
const noArea = (ring: readonly Point2[], near: number): number => 4 * near * sides(ring).reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

/** The outlines without those inside a convex other one: a window's sill lies under the top of the wall, and is no layer of it. */
function outermost(rings: readonly Point2[][], near: number): Point2[][] {
  const holds = (outer: readonly Point2[], points: readonly Point2[]): boolean =>
    sides(outer).every(([a, b]) => points.every((p) => leftOf(a, b, p) >= -near));
  const convex = rings.map((ring) => holds(ring, ring));
  const kept = [...rings.entries()];
  for (let i = kept.length - 1; i >= 0; i--) {
    if (kept.some(([k, outer]) => k !== kept[i][0] && convex[k] && holds(outer, kept[i][1]))) kept.splice(i, 1);
  }
  return kept.map(([, ring]) => ring);
}

/** Whether the rings reach as far as the faces. Where they do not, a sheet without thickness stands out from the body. */
function reachAll(rings: readonly Point2[][], points: readonly Vec3[], faces: readonly MeshFace[], near: number): boolean {
  const ends = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of rings.flat()) for (const [i, v] of [x, y, x, y].entries()) ends[i] = i < 2 ? Math.min(ends[i], v) : Math.max(ends[i], v);
  const [x0, y0, x1, y1] = ends, far = 8 * near;
  return faces.every((loops) => loops.every((loop) => loop.every((i) => {
    const [x, y] = points[i];
    return x >= x0 - far && x <= x1 + far && y >= y0 - far && y <= y1 + far;
  })));
}

/** The outlines of a mesh in plan, each running to the left, or null when its faces do not surely give them, or the wall has too many with those already `read`. */
function meshRings(points: readonly Vec3[], faces: readonly MeshFace[], read: PlanOutlines): Point2[][] | null {
  const count = points.length;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i], p[i]);
    max[i] = Math.max(max[i], p[i]);
  }
  const near = NEAR * Math.max(...max.map((v, i) => v - min[i]));
  if (!(near > 0)) return null;
  const place = placesOf(points, near), level = levelsOf(points, near);
  const corners = new Map<number, number>(); // place and level to a number below `count`
  const corner = points.map((_, i) => {
    const key = place[i] * count + level[i], known = corners.get(key);
    if (known === undefined) corners.set(key, i);
    return known ?? i;
  });

  const outline: OpenEdges = new Map(), byLevel = new Map<number, { up: OpenEdges; down: OpenEdges }>(), surface: MeshFace[] = [], solid = new Set<number>();
  for (const [face, [outer, ...holes]] of faces.entries()) {
    const normal = normalOf(points, outer);
    // The file does not have to say which way round a hole runs; it is against the face around it.
    const loops = [outer, ...holes.map((hole) => {
      const own = normalOf(points, hole);
      return own[0] * normal[0] + own[1] * normal[1] + own[2] * normal[2] > 0 ? [...hole].reverse() : hole;
    })];
    surface.push(loops.map((loop) => loop.map((i) => corner[i])));
    const height = level[outer[0]], inPlan = loops.map((loop) => loop.map((i) => place[i]));
    const isLevel = loops.every((loop) => loop.every((i) => level[i] === height));
    const isFlat = Math.abs(normal[2]) <= noArea(outer.map((i): Point2 => [points[i][0], points[i][1]]), near);
    if (!isLevel && !isFlat) return null; // slanted
    if (!isLevel) continue;
    if (normal[2] > 0) for (const loop of inPlan) addLoop(outline, loop, count);
    if (!isFlat) solid.add(face);
    // A sliver counts too: without it the faces around it would leave a gap.
    if (normal[2] === 0) continue;
    const there = byLevel.get(height) ?? { up: new Map<number, number>(), down: new Map<number, number>() };
    for (const loop of inPlan) addLoop(normal[2] > 0 ? there.up : there.down, normal[2] > 0 ? loop : [...loop].reverse(), count);
    byLevel.set(height, there);
  }
  // Too much for one wall is known before anything is compared with everything else.
  const levels = [...byLevel].sort(([p], [q]) => points[p][2] - points[q][2]).map(([, there]) => there);
  read.levelSides += levels.reduce((sum, { up, down }) => sum + up.size + down.size, 0);
  // Each ring over an edge has its own points there.
  const known = [...outline.values()].reduce((sum, times) => sum + times, read.rings.reduce((sum, ring) => sum + ring.length, 0));
  if (outline.size === 0 || known > MAX_POINTS || read.levelSides > MAX_LEVEL_SIDES || !isClosed(surface, solid, count)) return null;
  const at = (i: number): Point2 => [points[i][0], points[i][1]];
  const all: LevelSide[] = [];
  for (const [level, there] of levels.entries()) for (const up of [true, false]) for (const [edge, times] of up ? there.up : there.down) {
    if (times > 1) return null;
    all.push({ from: at(Math.floor(edge / count)), to: at(edge % count), level, up });
  }
  if (!isOneBody(all, near)) return null;

  const rings: Point2[][] = [];
  for (const loop of ringsOf(outline, count) ?? []) {
    const ring = loop.map(at);
    const area = normalOf(points, loop)[2];
    if (Math.abs(area) <= noArea(ring, near)) continue; // between the points of two faces along one line
    if (area < 0) return null;
    rings.push(ring);
  }
  return rings.length > 0 && reachAll(rings, points, surface, near) ? outermost(rings, near) : null;
}

/** Add the outlines of a mesh whose `points` are in the frame of the body. What it costs counts for the whole wall. */
export function addMeshOutline(outlines: PlanOutlines, points: readonly Vec3[], faces: readonly MeshFace[]): void {
  outlines.meshPoints += points.length;
  outlines.meshFaces += faces.length;
  const rings = Math.max(outlines.meshPoints, outlines.meshFaces) > MAX_FACES ? null : meshRings(points, faces, outlines);
  if (rings) outlines.rings.push(...rings);
  else outlines.complete = false;
}
