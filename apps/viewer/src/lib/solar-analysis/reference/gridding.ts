/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import type { Face, Source, Vec3 } from '../types.js';

import { PLANE_TOLERANCE, PLANE_ALIGNMENT } from './receiver-plane.js';
import { clip, polygonArea, unionArea, type UV } from './polygon-union.js';
type Edge = { key: string; start: string; direction: Vec3; triangle: number };
type Triangle = { points: [Vec3, Vec3, Vec3]; normal: Vec3; edges: Edge[] };

const UP: Vec3 = [0, 1, 0];
const WELD = 0.0001;
const MAX_CELLS = 1_000_000;
const MAX_TRIANGLES = 500_000;
const MAX_WORK = 10_000_000;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3, length: number): Vec3 => [a[0] / length, a[1] / length, a[2] / length];

// A shared vertex permits Float32 direction rounding, not a divergent wedge.
function parallelWithinRounding(a: Vec3, b: Vec3): boolean {
  return Math.hypot(...cross(a, b)) <= 2 ** -22 * Math.hypot(...a) * Math.hypot(...b);
}

function overlapsFromVertex(a: Vec3, b: Vec3): boolean {
  if (dot(a, b) <= 0) return false;
  const span = Math.max(Math.hypot(...a), Math.hypot(...b));
  const offset = Math.hypot(...cross(a, b));
  return offset === 0 || (Math.min(Math.hypot(...a), Math.hypot(...b)) > WELD
    && parallelWithinRounding(a, b) && offset <= WELD * span);
}

function* edgeGroups(data: Float32Array, spend: (count: number) => void): Generator<Triangle[]> {
  const triangles: Triangle[] = [];
  const byVertex = new Map<string, Edge[]>();
  const unique = new Set<string>();
  for (let i = 0; i + 8 < data.length; i += 9) {
    const a: Vec3 = [data[i], data[i + 1], data[i + 2]];
    const b: Vec3 = [data[i + 3], data[i + 4], data[i + 5]];
    const c: Vec3 = [data[i + 6], data[i + 7], data[i + 8]];
    const n = cross(sub(b, a), sub(c, a));
    const length = Math.hypot(...n);
    if (!Number.isFinite(length) || !(length > 0) || n[1] / length <= 1e-6) continue;
    const points: Triangle['points'] = [a, b, c];
    const keys = points.map(point => point.join(','));
    const key = [...keys].sort().join('/');
    if (unique.has(key)) continue;
    unique.add(key);
    const edges: Edge[] = [];
    for (let start = 0; start < 3; start++) {
      for (const end of [(start + 1) % 3, (start + 2) % 3]) {
        if (keys[start] === keys[end]) continue;
        const edge = {
          key: keys[start] + '/' + keys[end], start: keys[start],
          direction: sub(points[end], points[start]), triangle: triangles.length,
        };
        edges.push(edge);
        const members = byVertex.get(edge.start);
        if (members) members.push(edge);
        else byVertex.set(edge.start, [edge]);
      }
    }
    triangles.push({ points, normal: unit(n, length), edges });
  }

  const used = new Uint8Array(triangles.length);
  for (let i = 0; i < triangles.length; i++) {
    if (used[i]) continue;
    const seed = triangles[i];
    const connected = [seed];
    used[i] = 1;
    const visitedEdges = new Set<string>();
    for (let j = 0; j < connected.length; j++) {
      for (const edge of connected[j].edges) {
        if (visitedEdges.has(edge.key)) continue;
        visitedEdges.add(edge.key);
        const members = byVertex.get(edge.start)!;
        spend(members.length);
        for (const member of members) {
          const index = member.triangle;
          if (used[index]) continue;
          // At a T-junction one side uses a shorter edge from the same vertex.
          // Parallel edges pointing away from each other only touch at a point.
          if (member.key !== edge.key && !overlapsFromVertex(edge.direction, member.direction)) continue;
          const candidate = triangles[index];
          if (dot(candidate.normal, seed.normal) < PLANE_ALIGNMENT
            || candidate.points.some(p => Math.abs(dot(sub(p, seed.points[0]), seed.normal)) > PLANE_TOLERANCE)) continue;
          used[index] = 1;
          connected.push(candidate);
        }
      }
    }
    yield connected;
  }
}

// Upward faces have a nondegenerate XZ projection. The separating-axis
// test requires positive overlap so corner contact does not join roofs.
function overlaps(a: Triangle, b: Triangle) {
  // One edge may end entirely inside a longer neighbouring edge.
  for (let i = 0; i < 3; i++) {
    const start = a.points[i];
    const edge = sub(a.points[(i+1)%3], start);
    const length = Math.hypot(...edge);
    if (length <= WELD) continue;
    for (let j = 0; j < 3; j++) {
      const end = a.points[(i+1)%3], from = b.points[j], to = b.points[(j+1)%3];
      const other = sub(to, from), size = Math.hypot(...other);
      if (size <= WELD) continue;
      const shared = [start, end].some(p => [from, to].some(q => p.every((v, k) => v === q[k])));
      if (shared && !parallelWithinRounding(edge, other)) continue;
      const axis = length >= size ? unit(edge, length) : unit(other, size);
      const c = length >= size ? sub(from, start) : sub(start, from);
      const d = length >= size ? sub(to, start) : sub(end, from);
      if (Math.hypot(...cross(c, axis)) > WELD || Math.hypot(...cross(d, axis)) > WELD) continue;
      const x = dot(c, axis), y = dot(d, axis);
      if (Math.min(Math.max(length, size), Math.max(x,y)) - Math.max(0, Math.min(x,y)) > WELD) return true;
    }
  }
  for (const triangle of [a, b]) {
    for (let i = 0; i < 3; i++) {
      const p = triangle.points[i], q = triangle.points[(i + 1) % 3];
      const project = (v: Vec3) => (v[0] - p[0]) * (q[2] - p[2]) - (v[2] - p[2]) * (q[0] - p[0]);
      const one = a.points.map(project), two = b.points.map(project);
      if (Math.max(...one) <= Math.min(...two) || Math.max(...two) <= Math.min(...one)) return false;
    }
  }
  return true;
}

function* connectedFaces(data: Float32Array, spend: (count: number) => void): Generator<Triangle[]> {
  const groups = Array.from(edgeGroups(data, spend), triangles => {
    let min = Infinity, max = -Infinity;
    for (const t of triangles) for (const p of t.points) {
      min = Math.min(min, p[0]);
      max = Math.max(max, p[0]);
    }
    return { triangles, min, max };
  });
  // Sweep component bounds, charging even rejected pairs to the work budget.
  const ordered = [...groups].sort((a, b) => a.min - b.min);
  const neighbours = new Map<typeof groups[number], typeof groups>();
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i];
    for (let j = i + 1; j < ordered.length && ordered[j].min <= a.max + WELD; j++) {
      spend(1);
      const b = ordered[j];
      const seed = a.triangles[0];
      if (dot(seed.normal, b.triangles[0].normal) < PLANE_ALIGNMENT) continue;
      if (!a.triangles.some(t => b.triangles.some(u => {
        spend(1);
        return overlaps(t, u);
      }))) continue;
      for (const [from, to] of [[a, b], [b, a]]) {
        const links = neighbours.get(from) ?? [];
        links.push(to);
        neighbours.set(from, links);
      }
    }
  }
  const seen = new Set<typeof groups[number]>();
  for (const group of groups) {
    if (seen.has(group)) continue;
    const seed = group.triangles[0];
    const queue = [group];
    seen.add(group);
    for (const current of queue) for (const next of neighbours.get(current) ?? []) {
      if (seen.has(next)) continue;
      spend(next.triangles.length);
      if (next.triangles.some(t => dot(t.normal, seed.normal) < PLANE_ALIGNMENT ||
        t.points.some(p => Math.abs(dot(sub(p, seed.points[0]), seed.normal)) > PLANE_TOLERANCE))) continue;
      seen.add(next);
      queue.push(next);
    }
    yield queue.flatMap(g => g.triangles);
  }
}

function projectFace(group: Triangle[]) {
  const normal = group[0].normal;
  const anchor = group[0].points[0];
  const contour = cross(UP, normal);
  const length = Math.hypot(...contour);
  const u: Vec3 = length > 1e-10 ? unit(contour, length) : [1, 0, 0];
  const v = cross(normal, u);
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  const uv = group.map(({ points }) => points.map(point => {
    const relative = sub(point, anchor);
    const x = dot(relative, u), y = dot(relative, v);
    minU = Math.min(minU, x);
    minV = Math.min(minV, y);
    maxU = Math.max(maxU, x);
    maxV = Math.max(maxV, y);
    return [x, y] satisfies UV;
  }));
  const origin: Vec3 = [
    anchor[0] + u[0] * minU + v[0] * minV,
    anchor[1] + u[1] * minU + v[1] * minV,
    anchor[2] + u[2] * minU + v[2] * minV,
  ];
  return { origin, u, v, normal, width: maxU - minU, height: maxV - minV,
    polygons: uv.map(poly => poly.map(([x, y]): UV => [x - minU, y - minV])) };
}

/** Grid each edge-connected upward plane in its own metre-based UV frame. */
export function gridFaces(sources: Source[], step: number): Face[] {
  if (!(step > 0) || !Number.isFinite(step)) throw new RangeError('Solar grid spacing must be finite and positive.');
  const faces: Face[] = [];
  let cells = 0, work = 0, triangles = 0;
  const spend = (count: number) => {
    work += count;
    if (work > MAX_WORK) throw new RangeError('Solar grid has too many triangle and cell intersections.');
  };
  const products = new Map<string, Source[]>();
  for (const source of sources) {
    if (!source.receiver) continue;
    if (source.triangles.length % 9) throw new RangeError('Incomplete receiver triangle.');
    triangles += source.triangles.length / 9;
    if (triangles > MAX_TRIANGLES) throw new RangeError('Solar grid has too many receiver triangles.');
    const identity = JSON.stringify([source.model, source.id]);
    const fragments = products.get(identity);
    if (fragments) fragments.push(source);
    else products.set(identity, [source]);
  }
  for (const fragments of products.values()) {
    const source = fragments[0];
    let data = source.triangles;
    if (fragments.length > 1) {
      data = new Float32Array(fragments.reduce((sum, item) => sum + item.triangles.length, 0));
      let offset = 0;
      for (const fragment of fragments) {
        data.set(fragment.triangles, offset);
        offset += fragment.triangles.length;
      }
    }
    let index = 0;
    for (const group of connectedFaces(data, spend)) {
      const { origin, u, v, normal, width, height, polygons } = projectFace(group);
      const nx = Math.ceil(width / step), ny = Math.ceil(height / step);
      cells += nx * ny;
      if (!Number.isSafeInteger(cells) || cells > MAX_CELLS) throw new RangeError('Solar grid has too many cells. Increase grid spacing.');
      const areas = new Array<number>(nx * ny).fill(0);
      const coverage = new Map<number, number[]>();
      const localTriangles: number[] = [];
      for (const [index, poly] of polygons.entries()) {
        const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
        for (const [x, y] of poly) localTriangles.push(x, y);
        const x0 = Math.floor(Math.min(...xs) / step), x1 = Math.min(nx, Math.ceil(Math.max(...xs) / step));
        const y0 = Math.floor(Math.min(...ys) / step), y1 = Math.min(ny, Math.ceil(Math.max(...ys) / step));
        spend((x1 - x0) * (y1 - y0));
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const cell = y * nx + x;
            const members = coverage.get(cell);
            if (members) members.push(index);
            else coverage.set(cell, [index]);
          }
        }
      }
      for (const [cell, members] of coverage) {
        const x = cell % nx, y = Math.floor(cell / nx);
        const pieces: UV[][] = [];
        for (const index of members) {
          const row = clip(clip(polygons[index], 1, y * step, 1), 1, (y + 1) * step, -1);
          const piece = clip(clip(row, 0, x * step, 1), 0, (x + 1) * step, -1);
          if (polygonArea(piece) > 0) pieces.push(piece);
        }
        areas[cell] = unionArea(pieces, spend);
      }
      const { id, model, guid, name } = source;
      faces.push({ key: JSON.stringify([model, id, index++]), id, model, guid, name,
        origin, u, v, normal, width, height, nx, ny, cellSize: step, areas, triangles: localTriangles });
    }
  }
  return faces;
}
