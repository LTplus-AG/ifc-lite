/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the openings of an element are really cut out of its meshes (#16107).
 * The simplified element replaces its openings, so a mesh that still fills one
 * (loaded with `skipVoids`, or after a failed cut) would lose the hole for
 * good. Doubt counts as not cut.
 */

import type { GeometryProcessor, MeshData, Vec3 } from '@ifc-lite/geometry';
import { ifcToViewerAxes, totalYupOffset } from '@ifc-lite/geometry/world-frame';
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

/** Host -> its openings that have a shape. One without a shape cuts nothing. */
export function openingsByHost(source: Uint8Array, { byId, byType }: SourceIndex): Map<number, number[]> {
  const extractor = new EntityExtractor(source);
  const openings = new Map<number, number[]>();
  for (const id of byType.get('IFCRELVOIDSELEMENT') ?? []) {
    const ref = byId.get(id)!;
    const host = extractor.extractAttribute(ref, 4);
    const opening = extractor.extractAttribute(ref, 5);
    const openingRef = typeof opening === 'number' ? byId.get(opening) : undefined;
    if (typeof host !== 'number' || typeof opening !== 'number' || !openingRef) continue;
    if (typeof extractor.extractAttribute(openingRef, 6) !== 'number') continue;
    openings.set(host, [...openings.get(host) ?? [], opening]);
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

/** Where the line through `at` along `axis` meets the surface, in order. */
function crossings(t: Triangles, axis: number, at: Vec): number[] {
  const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
  const hits: number[] = [];
  for (let i = 0; i < t.length; i += 9) {
    let inside = false;
    for (let m = 0, n = 6; m < 9; n = m, m += 3) {
      const [ma, mb, na, nb] = [t[i + m + a], t[i + m + b], t[i + n + a], t[i + n + b]];
      if ((mb > at[b]) !== (nb > at[b]) && at[a] < (na - ma) * (at[b] - mb) / (nb - mb) + ma) inside = !inside;
    }
    if (!inside) continue;
    const p = corner(t, i);
    const normal = cross(sub(corner(t, i + 3), p), sub(corner(t, i + 6), p));
    hits.push(p[axis] - ((at[a] - p[a]) * normal[a] + (at[b] - p[b]) * normal[b]) / normal[axis]);
  }
  return hits.sort((m, n) => m - n);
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

/**
 * Whether `host` leaves the space of `opening` empty. Lines through the
 * opening in three directions, and the host faces that reach into it, look for
 * material inside. False when they find some, or when the opening is no closed body.
 */
function isCut(host: readonly MeshData[], opening: readonly MeshData[]): boolean {
  const first = opening.find((m) => m.indices.length > 0);
  if (!first) return false;
  const [x, y, z] = first.positions.subarray(first.indices[0] * 3);
  const o = first.origin ?? [0, 0, 0];
  const centre: Vec = [x + o[0], y + o[1], z + o[2]];
  const axes = axesOf(trianglesOf(first, centre));
  if (!axes) return false;
  const hole = Float64Array.from(opening.flatMap((m) => [...trianglesOf(m, centre, axes)]));
  const box = boundsOf(hole);
  const size = sub(box.max, box.min);
  const deep = Math.min(INSIDE_M, Math.min(...size) / 10);
  const parts = host.map((m) => trianglesOf(m, centre, axes));
  const within = (p: Vec): boolean => distance(hole, p) > deep;

  let probed = false;
  for (let axis = 0; axis < 3; axis++) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
    const reached = parts.map((t) => near(t, box, [a, b]));
    for (const s of ACROSS) for (const r of UP) {
      const at: Vec = [0, 0, 0];
      at[a] = box.min[a] + size[a] * s;
      at[b] = box.min[b] + size[b] * r;
      const empty = crossings(hole, axis, at);
      if (empty.length === 0 || empty.length % 2) continue;
      probed = true;
      const inside = (along: number): boolean => { const p: Vec = [...at]; p[axis] = along; return within(p); };
      for (const t of reached) {
        const hits = crossings(t, axis, at);
        for (let i = 0; i < empty.length; i += 2) {
          if (hits.some((h) => h > empty[i] && h < empty[i + 1] && inside(h))) return false;
          for (let k = 0; hits.length % 2 === 0 && k < hits.length; k += 2) {
            const [from, to] = [Math.max(empty[i], hits[k]), Math.min(empty[i + 1], hits[k + 1])];
            if (to > from && inside((from + to) / 2)) return false;
          }
        }
      }
    }
  }
  for (const t of parts.map((part) => near(part, box, [0, 1, 2]))) {
    for (let i = 0; i < t.length; i += 9) {
      const p = clippedCentre([corner(t, i), corner(t, i + 3), corner(t, i + 6)], box);
      if (!p || !within(p)) continue;
      const line = crossings(hole, 0, p);
      if (line.length % 2 === 0 && line.filter((h) => h < p[0]).length % 2) return false;
    }
  }
  return probed;
}

/** The meshes of `ids` from a load of the source, moved into the frame of meshes that were moved by `offset` (Z-up). */
async function loadMeshes(
  gp: GeometryProcessor, source: Uint8Array, ids: ReadonlySet<number>, offset: Readonly<Vec3>,
): Promise<MeshData[]> {
  const { meshes, coordinateInfo } = await gp.process(source);
  const from = totalYupOffset(coordinateInfo);
  const to = ifcToViewerAxes(offset);
  return meshes.filter((m) => ids.has(m.expressId)).map((m) => {
    const o = m.origin ?? [0, 0, 0];
    return { ...m, origin: [o[0] + from.x - to.x, o[1] + from.y - to.y, o[2] + from.z - to.z] as Vec };
  });
}

/**
 * Take the elements whose openings are not cut out of their mesh from `levels`.
 * A bounding box (level 5) has no holes anyway. `cut` keeps the answers of a
 * session. Openings the caller left out of `meshes` come from a load of the source.
 */
export async function refuseUncut(
  gp: GeometryProcessor, source: Uint8Array, meshes: readonly MeshData[], offset: Readonly<Vec3>,
  levels: Map<number, number>, openings: ReadonlyMap<number, number[]>, cut: Map<number, boolean>,
): Promise<Array<{ expressId: number; reason: string }>> {
  const hosts = [...levels].filter(([id, level]) => level < 5 && openings.has(id)).map(([id]) => id);
  const unknown = hosts.filter((id) => !cut.has(id));
  const records = new Map<number, MeshData[]>(unknown.flatMap((id) => [id, ...openings.get(id)!]).map((id) => [id, []]));
  for (const mesh of meshes) records.get(mesh.expressId)?.push(mesh);
  const shown = unknown.filter((id) => records.get(id)!.length > 0);
  const missing = new Set(shown.flatMap((id) => openings.get(id)!).filter((id) => records.get(id)!.length === 0));
  if (missing.size) for (const mesh of await loadMeshes(gp, source, missing, offset)) records.get(mesh.expressId)!.push(mesh);
  for (const id of shown) cut.set(id, openings.get(id)!.every((opening) => isCut(records.get(id)!, records.get(opening)!)));

  const uncut = hosts.filter((id) => cut.get(id) === false);
  for (const id of uncut) levels.delete(id);
  if (uncut.length) {
    console.warn(`DemeshSession: left ${uncut.length} element(s) as they are, because their meshes do not show that their `
      + `openings are cut out: ${uncut.slice(0, 20).map((id) => `#${id}`).join(', ')}${uncut.length > 20 ? ', ...' : ''}`);
  }
  return uncut.map((expressId) => ({ expressId, reason: 'invalid-geometry' }));
}
