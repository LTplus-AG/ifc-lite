/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The openings of a model, and whether the engine cut them out (#16107). The
 * simplified element replaces its openings, so after a failed cut it would
 * lose the hole for good. Doubt counts as not cut.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { EntityExtractor, scanIfcEntities, type EntityRef } from '@ifc-lite/parser';

export interface SourceIndex {
  byId: Map<number, EntityRef>;
  byType: Map<string, number[]>;
}

/** The bytes as a buffer of their own; shared memory is copied. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export async function indexSource(source: Uint8Array): Promise<SourceIndex> {
  const { entityRefs } = await scanIfcEntities(toArrayBuffer(source));
  const index: SourceIndex = { byId: new Map(), byType: new Map() };
  for (const ref of entityRefs) {
    index.byId.set(ref.expressId, ref);
    const type = String(ref.type || '').toUpperCase();
    const list = index.byType.get(type);
    if (list) list.push(ref.expressId);
    else index.byType.set(type, [ref.expressId]);
  }
  return index;
}

/**
 * Every host of an opening -> its openings that have a shape. One without a shape cuts nothing, so the list may be
 * empty. The host still counts: an export that simplified it left the opening so, and the hole is in its own shape.
 */
export function openingsByHost(source: Uint8Array, { byId, byType }: SourceIndex): Map<number, number[]> {
  const extractor = new EntityExtractor(source);
  const openings = new Map<number, number[]>();
  for (const id of byType.get('IFCRELVOIDSELEMENT') ?? []) {
    const ref = byId.get(id)!;
    const host = extractor.extractAttribute(ref, 4);
    const opening = extractor.extractAttribute(ref, 5);
    if (typeof host !== 'number') continue;
    const known = openings.get(host) ?? [];
    openings.set(host, known);
    const openingRef = typeof opening === 'number' ? byId.get(opening) : undefined;
    if (openingRef && typeof extractor.extractAttribute(openingRef, 6) === 'number') known.push(openingRef.expressId);
  }
  return openings;
}

type Vec = [number, number, number];
/** Triangle corners, nine numbers each. */
type Triangles = Float64Array;

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
const corner = (t: Triangles, i: number): Vec => [t[i], t[i + 1], t[i + 2]];

/** `mesh` about `centre`, as f64 triangles, turned into `axes` when given. */
function trianglesOf({ positions: p, indices, origin: o = [0, 0, 0] }: MeshData, centre: Vec, axes?: readonly Vec[]): Triangles {
  const all = new Float64Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const at = indices[i] * 3;
    const v: Vec = [p[at] + o[0] - centre[0], p[at + 1] + o[1] - centre[1], p[at + 2] + o[2] - centre[2]];
    all.set(axes ? axes.map((axis) => dot(axis, v)) : v, i * 3);
  }
  return all;
}

/** The axes of an opening's largest face, so that a box opening fills its bounds however it is turned. */
function axesOf(t: Triangles): Vec[] | null {
  let best = 0;
  let axes: Vec[] | null = null;
  for (let i = 0; i < t.length; i += 9) {
    const [a, b, c] = [corner(t, i), corner(t, i + 3), corner(t, i + 6)];
    const normal = cross(sub(b, a), sub(c, a));
    const area = Math.hypot(...normal);
    if (!(area > best * (1 + 1e-9))) continue;
    const edge = [sub(b, a), sub(c, b), sub(a, c)].sort((m, n) => dot(m, m) - dot(n, n))[0];
    best = area;
    const n = scaled(normal, 1 / area);
    const u = scaled(edge, 1 / Math.hypot(...edge));
    axes = [u, n, cross(n, u)];
  }
  return axes;
}

function boundsOf(t: Triangles): { min: Vec; max: Vec } {
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < t.length; i++) {
    min[i % 3] = Math.min(min[i % 3], t[i]);
    max[i % 3] = Math.max(max[i % 3], t[i]);
  }
  return { min, max };
}

/** The triangles of `t` whose bounds meet `box` along `along`. */
function near(t: Triangles, box: { min: Vec; max: Vec }, along: readonly number[]): Triangles {
  const kept: number[] = [];
  for (let i = 0; i < t.length; i += 9) {
    if (along.every((k) => Math.max(t[i + k], t[i + 3 + k], t[i + 6 + k]) >= box.min[k]
      && Math.min(t[i + k], t[i + 3 + k], t[i + 6 + k]) <= box.max[k])) kept.push(...t.subarray(i, i + 9));
  }
  return Float64Array.from(kept);
}

/** Where the line through `at` along `axis` meets the surface, in order, and whether it goes in (1) or out (-1). */
function crossings(t: Triangles, axis: number, at: Vec): Array<[number, number]> {
  const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
  const hits: Array<[number, number]> = [];
  for (let i = 0; i < t.length; i += 9) {
    let inside = false;
    for (let m = 0, n = 6; m < 9; n = m, m += 3) {
      const [ma, mb, na, nb] = [t[i + m + a], t[i + m + b], t[i + n + a], t[i + n + b]];
      if ((mb > at[b]) !== (nb > at[b]) && at[a] < (na - ma) * (at[b] - mb) / (nb - mb) + ma) inside = !inside;
    }
    if (!inside) continue;
    const p = corner(t, i);
    const normal = cross(sub(corner(t, i + 3), p), sub(corner(t, i + 6), p));
    hits.push([p[axis] - ((at[a] - p[a]) * normal[a] + (at[b] - p[b]) * normal[b]) / normal[axis], -Math.sign(normal[axis])]);
  }
  return hits.sort((m, n) => m[0] - n[0]);
}

/** The stretches between `hits` that are inside. Bodies that overlap count once. Null when the surface is open there. */
function stretches(hits: ReadonlyArray<[number, number]>): Array<[number, number]> | null {
  const inside: Array<[number, number]> = [];
  let depth = 0;
  let from = 0;
  for (const [at, step] of hits) {
    if (depth === 0) from = at;
    depth += step;
    if (depth === 0) inside.push([from, at]);
  }
  return depth === 0 ? inside : null;
}

/** Distance from `p` to the surface. */
function distance(t: Triangles, p: Vec): number {
  let best = Infinity;
  for (let i = 0; i < t.length; i += 9) {
    const c = [corner(t, i), corner(t, i + 3), corner(t, i + 6)];
    const normal = cross(sub(c[1], c[0]), sub(c[2], c[0]));
    const length = Math.hypot(...normal);
    let over = length > 0;
    c.forEach((from, k) => {
      const edge = sub(c[(k + 1) % 3], from);
      const to = sub(p, from);
      if (dot(cross(edge, to), normal) < 0) over = false;
      const s = Math.min(1, Math.max(0, dot(to, edge) / (dot(edge, edge) || 1)));
      best = Math.min(best, Math.hypot(...sub(to, scaled(edge, s))));
    });
    if (over) best = Math.min(best, Math.abs(dot(sub(p, c[0]), normal)) / length);
  }
  return best;
}

/** Centre of the part of a triangle inside `box`, or null. */
function clippedCentre(triangle: readonly Vec[], box: { min: Vec; max: Vec }): Vec | null {
  let polygon = [...triangle];
  for (let k = 0; k < 6 && polygon.length; k++) {
    const axis = k % 3;
    const inside = (p: Vec) => (k < 3 ? p[axis] - box.min[axis] : box.max[axis] - p[axis]);
    polygon = polygon.flatMap((p, i) => {
      const q = polygon[(i + 1) % polygon.length];
      const [dp, dq] = [inside(p), inside(q)];
      const cut = (dp < 0) !== (dq < 0) ? [sub(p, scaled(sub(p, q), dp / (dp - dq)))] : [];
      return dp < 0 ? cut : [p, ...cut];
    });
  }
  return polygon.length ? scaled(polygon.reduce<Vec>((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]), 1 / polygon.length) : null;
}

/** Material this far inside an opening is no rounding of its cut, in metres. */
const INSIDE_M = 0.005;
// Uneven, so that no line runs along an edge or a diagonal.
const ACROSS = [0.07, 0.29, 0.53, 0.74, 0.94];
const UP = [0.06, 0.27, 0.51, 0.72, 0.95];
// Bound the extra work even on a finely tessellated or compound opening.
const MAX_LINES = 4096;

/** A narrow step can fit between every pair of fixed probes. In the local
 * frame of a box, sample the interior of each interval between face planes. */
function gapCentres(t: Triangles, axis: number, deep: number): number[] {
  const planes = new Set<number>();
  for (let i = axis; i < t.length; i += 3) planes.add(t[i]);
  const sorted = [...planes].sort((a, b) => a - b);
  const centres: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 2 * deep) centres.push(sorted[i - 1] + gap / 2);
  }
  return centres;
}

/**
 * A single opening can contain several solids, even in a single mesh. Join
 * faces by geometric edges because the mesh can repeat vertices per face.
 * Sharing just a corner does not make two solids one sampling region.
 */
function shells(t: Triangles): Triangles[] {
  const parent = Int32Array.from({ length: t.length / 9 }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const edges = new Map<string, number>();
  for (let i = 0; i < parent.length; i++) {
    const points = [0, 3, 6].map((j) => corner(t, 9 * i + j).join(','));
    for (let j = 0; j < 3; j++) {
      const a = points[j], b = points[(j + 1) % 3];
      const edge = a < b ? a + '/' + b : b + '/' + a;
      const other = edges.get(edge);
      if (other === undefined) edges.set(edge, i);
      else parent[root(i)] = root(other);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < parent.length; i++) {
    const id = root(i);
    const group = groups.get(id);
    if (group) group.push(i);
    else groups.set(id, [i]);
  }
  if (groups.size === 1) return [t];
  return Array.from(groups.values(), (faces) => {
    const body = new Float64Array(faces.length * 9);
    faces.forEach((face, i) => body.set(t.subarray(9 * face, 9 * face + 9), 9 * i));
    return body;
  });
}

/**
 * Whether `host` leaves the space of `opening` empty. Lines through the
 * opening in three directions, and the host faces that reach into it, look for
 * material inside. False when they find some, or when the opening is no closed body.
 */
export function isCut(host: readonly MeshData[], opening: readonly MeshData[]): boolean {
  const first = opening.find((m) => m.indices.length > 0);
  if (!first || opening.some((m) => m.indices.length % 3 !== 0)) return false;
  const [x, y, z] = first.positions.subarray(first.indices[0] * 3);
  const o = first.origin ?? [0, 0, 0];
  const centre: Vec = [x + o[0], y + o[1], z + o[2]];
  const axes = axesOf(trianglesOf(first, centre));
  if (!axes) return false;
  const hole = Float64Array.from(opening.flatMap((m) => [...trianglesOf(m, centre, axes)]));
  if (!hole.every(Number.isFinite)) return false;
  const parts = host.map((m) => trianglesOf(m, centre, axes));
  const budget = { left: MAX_LINES };
  return shells(hole).every((body) => bodyIsCut(parts, body, budget));
}

/** Give each disconnected shell its own bounds, depth tolerance and evidence of a cut. */
function bodyIsCut(parts: readonly Triangles[], hole: Triangles, budget: { left: number }): boolean {
  const box = boundsOf(hole);
  const size = sub(box.max, box.min);
  const deep = Math.min(INSIDE_M, Math.min(...size) / 10);
  if (!(deep > 0)) return false;
  const within = (p: Vec): boolean => distance(hole, p) > deep;

  const gaps = [0, 1, 2].map((axis) => gapCentres(hole, axis, deep));
  let probed = false;
  for (let axis = 0; axis < 3; axis++) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
    budget.left -= ACROSS.length * UP.length + gaps[a].length * gaps[b].length;
    if (budget.left < 0) return false;
    const reached = parts.map((t) => near(t, box, [a, b]));
    const fixedA = ACROSS.map((s) => box.min[a] + size[a] * s);
    const fixedB = UP.map((s) => box.min[b] + size[b] * s);
    for (const [xs, ys] of [[fixedA, fixedB], [gaps[a], gaps[b]]]) for (const x of xs) for (const y of ys) {
      const at: Vec = [0, 0, 0];
      at[a] = x;
      at[b] = y;
      const empty = stretches(crossings(hole, axis, at));
      if (!empty?.some(([start, end]) => end > start)) continue;
      probed = true;
      const inside = (along: number): boolean => { const p: Vec = [...at]; p[axis] = along; return within(p); };
      for (const t of reached) {
        const hits = crossings(t, axis, at);
        const filled = stretches(hits) ?? [];
        for (const [start, end] of empty) {
          if (hits.some(([h]) => h > start && h < end && inside(h))) return false;
          for (const stretch of filled) {
            const [from, to] = [Math.max(start, stretch[0]), Math.min(end, stretch[1])];
            // Three points, as one may lie on a face inside the opening where two of its bodies overlap.
            if (to > from && [0.3, 0.5, 0.8].some((s) => inside(from + (to - from) * s))) return false;
          }
        }
      }
    }
  }
  for (const t of parts.map((part) => near(part, box, [0, 1, 2]))) {
    for (let i = 0; i < t.length; i += 9) {
      const p = clippedCentre([corner(t, i), corner(t, i + 3), corner(t, i + 6)], box);
      if (!p || !within(p)) continue;
      if (stretches(crossings(hole, 0, p))?.some(([start, end]) => start < p[0] && p[0] < end)) return false;
    }
  }
  return probed;
}
